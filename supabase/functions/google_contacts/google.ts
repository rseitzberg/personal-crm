// Talks to Google. Read-only: the only scope asked for is contacts.readonly,
// and the only People API calls are the two list calls below.

export const SCOPE = "https://www.googleapis.com/auth/contacts.readonly";

// Every field people.connections.list can return.
// https://developers.google.com/people/api/rest/v1/people.connections/list
export const PERSON_FIELDS = [
  "addresses",
  "ageRanges",
  "biographies",
  "birthdays",
  "calendarUrls",
  "clientData",
  "coverPhotos",
  "emailAddresses",
  "events",
  "externalIds",
  "genders",
  "imClients",
  "interests",
  "locales",
  "locations",
  "memberships",
  "metadata",
  "miscKeywords",
  "names",
  "nicknames",
  "occupations",
  "organizations",
  "phoneNumbers",
  "photos",
  "relations",
  "sipAddresses",
  "skills",
  "urls",
  "userDefined",
].join(",");

export type Person = { resourceName: string; etag?: string } & Record<
  string,
  unknown
>;
export type ContactGroup = { resourceName: string } & Record<string, unknown>;

export type GoogleConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  // Changed only by tests, to point at a made-up Google.
  authUrl?: string;
  tokenUrl?: string;
  apiUrl?: string;
};

/** The sync token is too old: a full copy is needed. */
export class SyncTokenExpiredError extends Error {}
/** The saved sign-in no longer works: the owner has to connect again. */
export class ReconnectError extends Error {}

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

export const randomToken = () =>
  base64Url(crypto.getRandomValues(new Uint8Array(32)));

export async function buildConsentUrl(
  config: GoogleConfig,
  state: string,
  codeVerifier: string,
) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(codeVerifier),
  );
  const url = new URL(
    config.authUrl ?? "https://accounts.google.com/o/oauth2/v2/auth",
  );
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: SCOPE,
    access_type: "offline",
    // Google only sends a refresh token again when consent is asked again.
    prompt: "consent",
    state,
    code_challenge: base64Url(new Uint8Array(digest)),
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

async function requestToken(
  config: GoogleConfig,
  params: Record<string, string>,
) {
  const response = await fetch(
    config.tokenUrl ?? "https://oauth2.googleapis.com/token",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        ...params,
      }),
    },
  );
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (body.error === "invalid_grant") {
      throw new ReconnectError("Google no longer accepts the saved sign-in");
    }
    throw new Error(
      `Google sign-in failed (${response.status} ${body.error ?? "unknown"})`,
    );
  }
  return body as {
    access_token: string;
    refresh_token?: string;
    scope?: string;
  };
}

export async function exchangeCode(
  config: GoogleConfig,
  code: string,
  codeVerifier: string,
) {
  const token = await requestToken(config, {
    grant_type: "authorization_code",
    code,
    code_verifier: codeVerifier,
    redirect_uri: config.redirectUri,
  });
  // The person can untick the permission on Google's page.
  if (!token.scope?.split(" ").includes(SCOPE)) {
    throw new Error("Permission to see contacts was not given");
  }
  if (!token.refresh_token) {
    throw new Error("Google did not send a lasting sign-in");
  }
  return token.refresh_token;
}

export async function getAccessToken(
  config: GoogleConfig,
  refreshToken: string,
) {
  const token = await requestToken(config, {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
  return token.access_token;
}

const MAX_ATTEMPTS = 5;

async function getJson(
  url: URL,
  accessToken: string,
  wait: (ms: number) => Promise<void>,
) {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (response.ok) return await response.json();

    const body = await response.json().catch(() => ({}));
    const reasons = (body?.error?.details ?? []).map((d: any) => d?.reason);
    if (reasons.includes("EXPIRED_SYNC_TOKEN")) {
      throw new SyncTokenExpiredError("The sync token expired");
    }
    const canRetry = response.status === 429 || response.status >= 500;
    if (!canRetry || attempt === MAX_ATTEMPTS) {
      throw new Error(
        `Google answered ${response.status} ${body?.error?.status ?? ""}`.trim(),
      );
    }
    await wait(1000 * 2 ** (attempt - 1));
  }
}

const defaultWait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function listPeople(
  config: GoogleConfig,
  accessToken: string,
  syncToken: string | null,
  onPage: (people: Person[]) => Promise<void>,
  wait = defaultWait,
): Promise<string> {
  let pageToken: string | undefined;
  for (;;) {
    const url = new URL(
      `${config.apiUrl ?? "https://people.googleapis.com"}/v1/people/me/connections`,
    );
    url.searchParams.set("personFields", PERSON_FIELDS);
    url.searchParams.set("pageSize", "500");
    url.searchParams.set("requestSyncToken", "true");
    if (syncToken) url.searchParams.set("syncToken", syncToken);
    if (pageToken) url.searchParams.set("pageToken", pageToken);

    const body = await getJson(url, accessToken, wait);
    if (body.connections?.length) await onPage(body.connections);
    if (body.nextPageToken) {
      pageToken = body.nextPageToken;
      continue;
    }
    if (!body.nextSyncToken) throw new Error("Google sent no sync token");
    return body.nextSyncToken;
  }
}

export async function listGroups(
  config: GoogleConfig,
  accessToken: string,
  wait = defaultWait,
): Promise<ContactGroup[]> {
  const groups: ContactGroup[] = [];
  let pageToken: string | undefined;
  do {
    const url = new URL(
      `${config.apiUrl ?? "https://people.googleapis.com"}/v1/contactGroups`,
    );
    url.searchParams.set("pageSize", "1000");
    url.searchParams.set(
      "groupFields",
      "clientData,groupType,memberCount,metadata,name",
    );
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const body = await getJson(url, accessToken, wait);
    groups.push(...(body.contactGroups ?? []));
    pageToken = body.nextPageToken;
  } while (pageToken);
  return groups;
}
