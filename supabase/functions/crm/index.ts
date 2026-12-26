import { type Db, handle } from './handler.ts';

const URL_ = Deno.env.get('SUPABASE_URL')!;
// The public key: everything this function may do, crm_api.bot decides from the bot's own key.
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;

const db: Db = async (key, action, args) => {
  const r = await fetch(`${URL_}/rest/v1/rpc/bot`, {
    method: 'POST',
    headers: { apikey: ANON, authorization: `Bearer ${ANON}`, 'content-type': 'application/json', 'content-profile': 'crm_api' },
    body: JSON.stringify({ key, action, args }),
  });
  const body = await r.json().catch(() => null);
  if (r.ok) return body?.error ? { error: String(body.error) } : { data: body };
  // our own messages start with a short code; anything else stays in the log
  const m = String(body?.message ?? '');
  if (/^(step \d+: )?[a-z_]+(:|$)/.test(m)) return { error: m };
  console.error('crm', action, r.status, body?.code, m);
  return { error: 'internal: something went wrong' };
};

Deno.serve((req) => handle(req, db));
