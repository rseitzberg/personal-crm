import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildConsentUrl,
  exchangeCode,
  type GoogleConfig,
  PERSON_FIELDS,
  ReconnectError,
  SCOPE,
} from "./google.ts";
import { type SyncStore, syncContacts } from "./sync.ts";

const config: GoogleConfig = {
  clientId: "client",
  clientSecret: "secret",
  redirectUri: "https://crm.example/functions/v1/google_contacts",
};
const wait = vi.fn(async () => {});

const createStore = (syncToken: string | null) => {
  let runId = 0;
  return {
    getRefreshToken: vi.fn(async () => "refresh"),
    begin: vi.fn(async (_id: number, full: boolean) => ({
      runId: ++runId,
      syncToken: full ? null : syncToken,
    })),
    savePeople: vi.fn(async () => {}),
    saveGroups: vi.fn(async () => {}),
    finish: vi.fn(async () => ({
      full: true,
      created: 1,
      updated: 0,
      unchanged: 0,
      deleted_in_google: 0,
    })),
    fail: vi.fn(async () => {}),
  } satisfies SyncStore;
};

type Answer = { status?: number; body: unknown };
let connections: Answer[];
let token: Answer;
const requests: { url: URL; init?: RequestInit }[] = [];

beforeEach(() => {
  requests.length = 0;
  wait.mockClear();
  token = { body: { access_token: "access" } };
  connections = [];
  vi.stubGlobal("fetch", async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    requests.push({ url, init });
    const answer = url.pathname.endsWith("/token")
      ? token
      : url.pathname.endsWith("/contactGroups")
        ? { body: { contactGroups: [{ resourceName: "contactGroups/a" }] } }
        : connections.shift()!;
    return new Response(JSON.stringify(answer.body), {
      status: answer.status ?? 200,
    });
  });
});
afterEach(() => vi.unstubAllGlobals());

const listCalls = () =>
  requests.filter(({ url }) => url.pathname.endsWith("/connections"));
const expired: Answer = {
  status: 400,
  body: { error: { details: [{ reason: "EXPIRED_SYNC_TOKEN" }] } },
};

describe("syncContacts", () => {
  it("copies every page with every field and saves the sync token", async () => {
    const store = createStore(null);
    connections = [
      {
        body: {
          connections: [{ resourceName: "people/1" }],
          nextPageToken: "p2",
        },
      },
      {
        body: {
          connections: [{ resourceName: "people/2" }],
          nextSyncToken: "s1",
        },
      },
    ];
    await syncContacts(config, store, 1, { wait });

    expect(store.savePeople.mock.calls).toEqual([
      [1, [{ resourceName: "people/1" }]],
      [1, [{ resourceName: "people/2" }]],
    ]);
    expect(store.finish).toHaveBeenCalledWith(1, "s1");
    const [first, second] = listCalls().map(({ url }) => url.searchParams);
    expect(first.get("personFields")).toBe(PERSON_FIELDS);
    expect(PERSON_FIELDS.split(",")).toHaveLength(29);
    expect(first.has("syncToken")).toBe(false);
    expect(second.get("pageToken")).toBe("p2");
  });

  it("asks only for changes when it has a sync token", async () => {
    connections = [{ body: { nextSyncToken: "s2" } }];
    const store = createStore("s1");
    await syncContacts(config, store, 1, { wait });
    expect(listCalls()[0].url.searchParams.get("syncToken")).toBe("s1");
    expect(store.savePeople).not.toHaveBeenCalled();
  });

  it("makes a full copy when the sync token expired", async () => {
    connections = [expired, { body: { nextSyncToken: "s2" } }];
    const store = createStore("old");
    await syncContacts(config, store, 1, { wait });
    expect(store.fail).toHaveBeenCalledWith(1, expect.any(String), "expired");
    expect(store.begin).toHaveBeenLastCalledWith(1, true);
    expect(listCalls()[1].url.searchParams.has("syncToken")).toBe(false);
    expect(store.finish).toHaveBeenCalledWith(2, "s2");
  });

  it("does not loop when a full copy also reports an expired token", async () => {
    connections = [expired];
    const store = createStore(null);
    await expect(syncContacts(config, store, 1, { wait })).rejects.toThrow();
    expect(store.begin).toHaveBeenCalledTimes(1);
  });

  it("waits and retries when Google is busy, then gives up", async () => {
    connections = [
      { status: 429, body: {} },
      { status: 503, body: {} },
      { body: { nextSyncToken: "s1" } },
    ];
    await syncContacts(config, createStore(null), 1, { wait });
    expect(wait.mock.calls).toEqual([[1000], [2000]]);

    connections = Array(5).fill({ status: 503, body: {} });
    const store = createStore(null);
    await expect(syncContacts(config, store, 1, { wait })).rejects.toThrow(
      "Google answered 503",
    );
    expect(store.fail).toHaveBeenCalledWith(1, "Google answered 503", null);
    expect(store.finish).not.toHaveBeenCalled();
  });

  it("asks to reconnect when the saved sign-in was revoked", async () => {
    token = { status: 400, body: { error: "invalid_grant" } };
    const store = createStore("s1");
    await expect(
      syncContacts(config, store, 1, { wait }),
    ).rejects.toBeInstanceOf(ReconnectError);
    expect(store.fail).toHaveBeenCalledWith(1, expect.any(String), "reconnect");
  });

  it("does nothing while another copy runs", async () => {
    const store = { ...createStore(null), begin: vi.fn(async () => null) };
    expect(await syncContacts(config, store, 1, { wait })).toBeNull();
    expect(requests).toHaveLength(0);
  });

  it("only ever reads from Google", async () => {
    connections = [{ body: { nextSyncToken: "s1" } }];
    await syncContacts(config, createStore(null), 1, { wait });
    const calls = requests.filter(
      ({ url }) => url.host === "people.googleapis.com",
    );
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every(({ init }) => !init?.method)).toBe(true);
  });
});

describe("connecting", () => {
  it("asks for read-only access to contacts and nothing else", async () => {
    const url = new URL(await buildConsentUrl(config, "state", "verifier"));
    expect(url.searchParams.get("scope")).toBe(SCOPE);
    expect(SCOPE).toMatch(/\/contacts\.readonly$/);
    expect(url.searchParams.get("state")).toBe("state");
    expect(url.searchParams.get("code_challenge")).toBe(
      "iMnq5o6zALKXGivsnlom_0F5_WYda32GHkxlV7mq7hQ",
    );
  });

  it("refuses a sign-in without the contacts permission", async () => {
    token = {
      body: { access_token: "a", refresh_token: "r", scope: "openid" },
    };
    await expect(exchangeCode(config, "code", "verifier")).rejects.toThrow(
      "Permission to see contacts was not given",
    );
    token = { body: { access_token: "a", refresh_token: "r", scope: SCOPE } };
    expect(await exchangeCode(config, "code", "verifier")).toBe("r");
  });
});
