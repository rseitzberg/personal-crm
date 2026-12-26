// A made-up Google for local use and tests: the consent page, the token
// endpoint and the two People API lists the CRM reads. Everyone in it is
// invented. It refuses every request that would change something.
//
//   node scripts/fake-google.mjs
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import faker from "faker/locale/en_US.js";

const SCOPE = "https://www.googleapis.com/auth/contacts.readonly";
const GROUPS = ["Family", "Friends", "Neighbors", "Trades"].map((name) => ({
  resourceName: `contactGroups/${name.toLowerCase()}`,
  groupType: "USER_CONTACT_GROUP",
  name,
  formattedName: name,
  memberCount: 5,
}));

const maybe = (likelihood, value) =>
  faker.datatype.number(99) < likelihood ? value() : undefined;

function createPerson(index, companies) {
  const givenName = faker.name.firstName();
  const familyName = faker.name.lastName();
  const digits = String(100 + index).padStart(4, "0");
  return {
    resourceName: `people/c${1000 + index}`,
    etag: `e${index}-1`,
    metadata: { sources: [{ type: "CONTACT", id: String(index) }] },
    names: [
      { givenName, familyName, displayName: `${givenName} ${familyName}` },
    ],
    emailAddresses: maybe(85, () => [
      {
        value: `${givenName}.${familyName}@example.com`.replace(/[' ]/g, ""),
        type: "home",
      },
    ]),
    // 555-01xx numbers are reserved for fiction.
    phoneNumbers: [
      {
        value: `(312) 555-${digits}`,
        canonicalForm: `+1312555${digits}`,
        type: "mobile",
      },
    ],
    organizations: maybe(60, () => [
      {
        name: faker.random.arrayElement(companies),
        title: faker.name.jobTitle(),
      },
    ]),
    addresses: maybe(50, () => [
      {
        type: "home",
        formattedValue: `${faker.address.streetAddress()}\n${faker.address.city()}, ${faker.address.stateAbbr()}`,
      },
    ]),
    birthdays: maybe(50, () => [
      {
        date: {
          month: faker.datatype.number({ min: 1, max: 12 }),
          day: faker.datatype.number({ min: 1, max: 28 }),
        },
      },
    ]),
    relations: maybe(20, () => [
      { type: "partner", person: faker.name.firstName() },
    ]),
    biographies: maybe(40, () => [
      {
        value: faker.random.arrayElement([
          "Met at a neighborhood cleanup.",
          "Prefers texts over calls.",
          "Introduced by a mutual friend.",
          "Good person to ask about old houses.",
        ]),
      },
    ]),
    userDefined: maybe(15, () => [{ key: "Dog's name", value: "Biscuit" }]),
    memberships: [
      {
        contactGroupMembership: {
          contactGroupResourceName: "contactGroups/myContacts",
        },
      },
      {
        contactGroupMembership: {
          contactGroupResourceName:
            faker.random.arrayElement(GROUPS).resourceName,
        },
      },
    ],
  };
}

export function createFakeGoogle({ count = 60 } = {}) {
  faker.seed(20261226);
  const companies = Array.from({ length: 12 }, () =>
    faker.company.companyName(),
  );
  const people = Array.from({ length: count }, (_, i) =>
    createPerson(i, companies),
  );
  const state = {
    people,
    changed: [],
    expireSyncTokens: false,
    revoked: false,
    writes: 0,
    requestedScopes: [],
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };

    if (url.pathname === "/auth") {
      state.requestedScopes.push(url.searchParams.get("scope"));
      const back = new URL(url.searchParams.get("redirect_uri"));
      back.searchParams.set("code", "made-up-code");
      back.searchParams.set("state", url.searchParams.get("state"));
      res.writeHead(302, { Location: back.toString() });
      return res.end();
    }

    if (url.pathname === "/token" && req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      if (state.revoked) return send(400, { error: "invalid_grant" });
      const isFirst =
        new URLSearchParams(body).get("grant_type") === "authorization_code";
      return send(200, {
        access_token: "made-up-access",
        scope: SCOPE,
        ...(isFirst && { refresh_token: "made-up-refresh" }),
      });
    }

    if (req.method !== "GET") {
      state.writes++;
      return send(403, { error: { status: "PERMISSION_DENIED" } });
    }
    if (req.headers.authorization !== "Bearer made-up-access") {
      return send(401, { error: { status: "UNAUTHENTICATED" } });
    }

    if (url.pathname === "/v1/contactGroups") {
      return send(200, { contactGroups: GROUPS });
    }

    if (url.pathname === "/v1/people/me/connections") {
      const isUpdate = url.searchParams.has("syncToken");
      if (isUpdate && state.expireSyncTokens) {
        state.expireSyncTokens = false;
        return send(400, {
          error: {
            status: "FAILED_PRECONDITION",
            details: [{ reason: "EXPIRED_SYNC_TOKEN" }],
          },
        });
      }
      // Small pages, so that paging is always exercised.
      const all = isUpdate ? state.changed : state.people;
      const start = Number(url.searchParams.get("pageToken") ?? 0);
      const end = start + 25;
      if (end < all.length) {
        return send(200, {
          connections: all.slice(start, end),
          nextPageToken: String(end),
        });
      }
      const connections = all.slice(start);
      if (isUpdate) state.changed = [];
      return send(200, {
        ...(connections.length && { connections }),
        nextSyncToken: "made-up-sync-token",
      });
    }
    return send(404, { error: { status: "NOT_FOUND" } });
  });
  return { server, state };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  createFakeGoogle().server.listen(4010, "0.0.0.0", () =>
    console.log("Made-up Google on http://127.0.0.1:4010"),
  );
}
