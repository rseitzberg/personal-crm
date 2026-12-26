import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { AuthMiddleware, UserMiddleware } from "../_shared/authentication.ts";
import { corsHeaders, OptionsMiddleware } from "../_shared/cors.ts";
import { getUserSale } from "../_shared/getUserSale.ts";
import { supabaseAdmin } from "../_shared/supabaseAdmin.ts";
import { createErrorResponse } from "../_shared/utils.ts";
import {
  buildConsentUrl,
  exchangeCode,
  type GoogleConfig,
  randomToken,
  ReconnectError,
} from "./google.ts";
import { syncContacts, type SyncStore } from "./sync.ts";

// POST {action: "connect" | "sync" | "disconnect"}: the signed-in owner.
// GET ?code&state: Google sends the owner back here after the consent page.

const getConfig = (): GoogleConfig | null => {
  const clientId = Deno.env.get("GOOGLE_CLIENT_ID");
  const clientSecret = Deno.env.get("GOOGLE_CLIENT_SECRET");
  const redirectUri = Deno.env.get("GOOGLE_REDIRECT_URI");
  if (!clientId || !clientSecret || !redirectUri) return null;
  return {
    clientId,
    clientSecret,
    redirectUri,
    authUrl: Deno.env.get("GOOGLE_AUTH_URL"),
    tokenUrl: Deno.env.get("GOOGLE_TOKEN_URL"),
    apiUrl: Deno.env.get("GOOGLE_API_URL"),
  };
};

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json", ...corsHeaders },
  });

async function rpc<T>(name: string, params: Record<string, unknown>) {
  const { data, error } = await supabaseAdmin.rpc(name, params);
  if (error) throw new Error(`${name}: ${error.message}`);
  return data as T;
}

const store: SyncStore = {
  getRefreshToken: (accountId) =>
    rpc("google_refresh_token", { p_account_id: accountId }),
  begin: async (accountId, forceFull) => {
    const rows = await rpc<{ run_id: number; sync_token: string | null }[]>(
      "google_sync_begin",
      { p_account_id: accountId, p_force_full: forceFull },
    );
    return rows[0]
      ? { runId: rows[0].run_id, syncToken: rows[0].sync_token }
      : null;
  },
  savePeople: (runId, people) =>
    rpc("google_sync_people", { p_run_id: runId, p_people: people }),
  saveGroups: (runId, groups) =>
    rpc("google_sync_groups", { p_run_id: runId, p_groups: groups }),
  finish: (runId, syncToken) =>
    rpc("google_sync_finish", { p_run_id: runId, p_sync_token: syncToken }),
  fail: (runId, error, reason) =>
    rpc("google_sync_fail", {
      p_run_id: runId,
      p_error: error,
      p_reason: reason,
    }),
};

const backToApp = (result: string) => {
  const appUrl = Deno.env.get("APP_URL");
  if (!appUrl) return new Response(`Google Contacts: ${result}`);
  return new Response(null, {
    status: 302,
    headers: {
      Location: `${appUrl.replace(/\/$/, "")}/#/profile?google=${result}`,
    },
  });
};

async function handleCallback(req: Request) {
  const config = getConfig();
  const params = new URL(req.url).searchParams;
  const state = params.get("state");
  if (!config || !state) return backToApp("failed");
  try {
    const rows = await rpc<{ sales_id: number; code_verifier: string }[]>(
      "google_oauth_consume",
      { p_state: state },
    );
    const code = params.get("code");
    if (!rows[0] || !code) return backToApp("failed");
    const refreshToken = await exchangeCode(
      config,
      code,
      rows[0].code_verifier,
    );
    await rpc("google_save_connection", {
      p_sales_id: rows[0].sales_id,
      p_refresh_token: refreshToken,
    });
    return backToApp("connected");
  } catch (error) {
    console.error("Google connection failed:", (error as Error).message);
    return backToApp("failed");
  }
}

async function handleAction(req: Request, saleId: number) {
  const { action, full } = await req.json().catch(() => ({}));

  const { data: account } = await supabaseAdmin
    .from("google_accounts")
    .select("id, status")
    .order("id")
    .limit(1)
    .maybeSingle();

  if (action === "disconnect") {
    if (account) await rpc("google_disconnect", { p_account_id: account.id });
    return json({ ok: true });
  }

  const config = getConfig();
  if (!config) {
    return createErrorResponse(503, "Google is not set up yet", {
      code: "google_not_configured",
    });
  }

  if (action === "connect") {
    const state = randomToken();
    const codeVerifier = randomToken();
    await rpc("google_oauth_begin", {
      p_sales_id: saleId,
      p_state: state,
      p_code_verifier: codeVerifier,
    });
    return json({ url: await buildConsentUrl(config, state, codeVerifier) });
  }

  if (action === "sync") {
    if (!account || account.status === "disconnected") {
      return createErrorResponse(409, "Google is not connected", {
        code: "google_not_connected",
      });
    }
    try {
      const result = await syncContacts(config, store, account.id, {
        full: full === true,
      });
      if (!result) {
        return createErrorResponse(409, "A copy is already running", {
          code: "google_sync_running",
        });
      }
      return json(result);
    } catch (error) {
      console.error("Google copy failed:", (error as Error).message);
      return error instanceof ReconnectError
        ? createErrorResponse(409, error.message, { code: "google_reconnect" })
        : createErrorResponse(502, "The copy from Google failed", {
            code: "google_sync_failed",
          });
    }
  }

  return createErrorResponse(400, "Unknown action");
}

Deno.serve((req: Request) =>
  OptionsMiddleware(req, async (req) => {
    if (req.method === "GET") return await handleCallback(req);
    return await AuthMiddleware(req, (req) =>
      UserMiddleware(req, async (req, user) => {
        const sale = await getUserSale(user!);
        if (!sale?.administrator) {
          return createErrorResponse(401, "Not Authorized");
        }
        if (req.method !== "POST") {
          return createErrorResponse(405, "Method Not Allowed");
        }
        try {
          return await handleAction(req, sale.id);
        } catch (error) {
          console.error("google_contacts:", (error as Error).message);
          return createErrorResponse(500, "Internal Server Error");
        }
      }),
    );
  }),
);
