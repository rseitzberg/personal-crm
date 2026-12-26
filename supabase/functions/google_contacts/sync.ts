import {
  type ContactGroup,
  getAccessToken,
  type GoogleConfig,
  listGroups,
  listPeople,
  type Person,
  ReconnectError,
  SyncTokenExpiredError,
} from "./google.ts";

/** The database steps of a copy (see the google_contacts_copy migration). */
export type SyncStore = {
  getRefreshToken(accountId: number): Promise<string | null>;
  begin(
    accountId: number,
    forceFull: boolean,
  ): Promise<{ runId: number; syncToken: string | null } | null>;
  savePeople(runId: number, people: Person[]): Promise<void>;
  saveGroups(runId: number, groups: ContactGroup[]): Promise<void>;
  finish(runId: number, syncToken: string): Promise<SyncResult>;
  fail(
    runId: number,
    error: string,
    reason: "expired" | "reconnect" | null,
  ): Promise<void>;
};

export type SyncResult = {
  full: boolean;
  created: number;
  updated: number;
  unchanged: number;
  deleted_in_google: number;
};

/** Copies what changed in Google into the CRM. Null: a copy is already running. */
export async function syncContacts(
  config: GoogleConfig,
  store: SyncStore,
  accountId: number,
  {
    full = false,
    wait,
  }: { full?: boolean; wait?: (ms: number) => Promise<void> } = {},
): Promise<SyncResult | null> {
  const run = await store.begin(accountId, full);
  if (!run) return null;

  try {
    const refreshToken = await store.getRefreshToken(accountId);
    if (!refreshToken) throw new ReconnectError("Google is not connected");
    const accessToken = await getAccessToken(config, refreshToken);
    await store.saveGroups(
      run.runId,
      await listGroups(config, accessToken, wait),
    );
    const nextSyncToken = await listPeople(
      config,
      accessToken,
      run.syncToken,
      (people) => store.savePeople(run.runId, people),
      wait,
    );
    return await store.finish(run.runId, nextSyncToken);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof SyncTokenExpiredError && run.syncToken) {
      await store.fail(run.runId, message, "expired");
      return await syncContacts(config, store, accountId, { full: true, wait });
    }
    await store.fail(
      run.runId,
      message,
      error instanceof ReconnectError ? "reconnect" : null,
    );
    throw error;
  }
}
