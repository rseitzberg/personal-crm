import { createClient } from '@supabase/supabase-js';
import type { Backend } from './api';

export function supabaseBackend(): Backend {
  const url = import.meta.env.VITE_SUPABASE_URL, key = import.meta.env.VITE_SUPABASE_KEY;
  if (!url || !key) throw new Error('This copy has no database yet. Set VITE_SUPABASE_URL and VITE_SUPABASE_KEY.');
  // its own name in the browser's storage: another app at the same address may use the same Supabase project
  const sb = createClient(url, key, { auth: { storageKey: 'crm.auth' } });
  const must = <T>({ data, error }: { data: T; error: { message: string } | null }) => { if (error) throw new Error(error.message); return data as NonNullable<T>; };
  return {
    demo: false,
    async session() {
      if (!(await sb.auth.getSession()).data.session) return { state: 'out' };
      const who = must(await sb.schema('crm_api').rpc('whoami')) as { owner: boolean; needs_second_step: boolean; setup: boolean };
      if (who.owner) return { state: 'in' };
      if (who.needs_second_step) return { state: who.setup ? 'setup' : 'key' };
      await sb.auth.signOut({ scope: 'local' });
      throw new Error('This account cannot use the CRM.');
    },
    async rpc(fn, args) { return must(await sb.schema('crm_api').rpc(fn, args)); },
    async signIn(email, password) { const { error } = await sb.auth.signInWithPassword({ email, password }); if (error) throw new Error(error.message); },
    async keys(action, args = {}) { return must(await sb.schema('crm_api').rpc('keys', { action, args })); },
    async keyCall(route, body) {
      const token = (await sb.auth.getSession()).data.session?.access_token;
      const r = await fetch(`${url}/functions/v1/crm-key/${route}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => null);
      if (!r.ok) throw new Error(j?.error ?? 'The key check did not answer. Try again, or use the emergency key.');
      return j;
    },
    async signOut() {
      // the access token lives a little longer than the sign-out; this ends what it could still open
      await sb.schema('crm_api').rpc('keys', { action: 'forget' });
      await sb.auth.signOut({ scope: 'local' });
    },
  };
}
