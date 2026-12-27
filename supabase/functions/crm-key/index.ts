// Checks the owner's security key after the password. The app asks for a one-time challenge for its own session, the key signs it,
// and SimpleWebAuthn checks the signature here. The database (crm_api.key_check) keeps the keys and marks the session.
//
// POST with the signed-in person's token:  /options {kind: 'add' | 'use'}  and  /check {kind, id, response, name?}
// The approach comes from Quorumplane's own key check (public domain).
// @ts-ignore a bundled library without types (vendor/README.md)
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from './vendor/simplewebauthn-server-14.2.1.js';

const URL_ = Deno.env.get('SUPABASE_URL')!, SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
type Json = Record<string, any>;
class Refused extends Error {}

const encode = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const decode = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/** Supabase checks the token, and that its session was not signed out. */
async function caller(req: Request) {
  const token = req.headers.get('authorization')?.match(/^Bearer (.+)$/i)?.[1];
  const r = token && await fetch(`${URL_}/auth/v1/user`, { headers: { apikey: SERVICE, authorization: `Bearer ${token}` } });
  if (!r || !r.ok) throw new Refused('not_owner');
  const user = await r.json() as Json, claims = JSON.parse(new TextDecoder().decode(decode(token.split('.')[1]))) as Json;
  // a bot signed in through OAuth carries the owner's id; it is still a bot
  if (!user.id || claims.sub !== user.id || !claims.session_id || claims.client_id) throw new Refused('not_owner');
  return { id: user.id as string, email: String(user.email ?? 'owner'), session: claims.session_id as string };
}

Deno.serve(async (req) => {
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, apikey, content-type', 'access-control-allow-methods': 'POST', 'cache-control': 'no-store' };
  const answer = (body: Json, status = 200) => Response.json(body, { status, headers });
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (req.method !== 'POST') return answer({ error: 'POST only' }, 405);
  try {
    const who = await caller(req), text = await req.text();
    if (text.length > 20_000) throw new Refused('too_big: that is too much text');
    const body = JSON.parse(text) as Json, kind = body.kind === 'add' ? 'add' : 'use';
    const db = async (action: string, args: Json) => {
      const r = await fetch(`${URL_}/rest/v1/rpc/key_check`, { method: 'POST', body: JSON.stringify({ action, p_user: who.id, p_session: who.session, args }),
        headers: { apikey: SERVICE, authorization: `Bearer ${SERVICE}`, 'content-type': 'application/json', 'content-profile': 'crm_api' } });
      const j = await r.json() as Json;
      if (r.ok) return j;
      if (/^[a-z_]+(:|$)/.test(j?.message ?? '')) throw new Refused(j.message);
      throw new Error(`${action}: ${r.status} ${j?.code} ${j?.message}`);
    };

    if (req.url.endsWith('/options')) {
      const b = await db('begin', { kind }), keys = b.keys.map((id: string) => ({ id })), challenge = decode(b.challenge), rpID = b.site.domain;
      return answer({ id: b.id, options: kind === 'add'
        ? await generateRegistrationOptions({ rpName: 'Quorumplane CRM', rpID, userName: who.email, userDisplayName: who.email, userID: new TextEncoder().encode(who.id), challenge, excludeCredentials: keys,
            attestationType: 'none', supportedAlgorithmIDs: [-7, -257], authenticatorSelection: { residentKey: 'discouraged', userVerification: 'required' }, timeout: 120_000 })
        : await generateAuthenticationOptions({ rpID, challenge, allowCredentials: keys, userVerification: 'required', timeout: 120_000 }) });
    }
    if (req.url.endsWith('/check')) {
      const response = body.response, t = await db('take', { id: body.id, kind, credential_id: response?.id });
      const expected = { response, expectedChallenge: t.challenge, expectedOrigin: t.site.address, expectedRPID: t.site.domain, requireUserVerification: true };
      if (kind === 'add') {
        const v = await verifyRegistrationResponse(expected).catch(() => null), c = v?.verified && v.registrationInfo?.credential;
        if (!c) throw new Refused('not_accepted: that key was not accepted. Check that you typed its PIN and are at the right address.');
        return answer(await db('add', { credential_id: c.id, public_key: encode(c.publicKey), counter: c.counter, name: String(body.name ?? '') }));
      }
      if (!t.key) throw new Refused('unknown_key: that is not one of your keys');
      const v = await verifyAuthenticationResponse({ ...expected, credential: { id: response.id, publicKey: decode(t.key.public_key), counter: t.key.counter } }).catch((e: Error) => {
        if (/counter/i.test(e.message)) throw new Refused('copied_key: that key looks like a copy, so it was refused');
        return null;
      });
      if (!v?.verified) throw new Refused('not_accepted: that key was not accepted. Check that you typed its PIN and are at the right address.');
      return answer(await db('shown', { key_id: t.key.id, counter: v.authenticationInfo.newCounter }));
    }
    return answer({ error: 'not_found: there is no such address' }, 404);
  } catch (e) {
    if (e instanceof Refused) return answer({ error: e.message }, e.message === 'not_owner' ? 401 : 403);
    console.error('crm-key', e instanceof Error ? e.message : e);
    return answer({ error: 'internal: something went wrong' }, 500);
  }
});
