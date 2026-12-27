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
      const who = must(await sb.schema('crm_api').rpc('whoami')) as { owner: boolean; needs_second_step: boolean };
      if (who.owner) return { state: 'in' };
      if (who.needs_second_step) return { state: 'second-step' };
      await sb.auth.signOut({ scope: 'local' });
      throw new Error('This account cannot use the CRM.');
    },
    async rpc(fn, args) { return must(await sb.schema('crm_api').rpc(fn, args)); },
    async signIn(email, password) { const { error } = await sb.auth.signInWithPassword({ email, password }); if (error) throw new Error(error.message); },
    async secondStep() {
      const { all, totp } = must(await sb.auth.mfa.listFactors());
      if (totp.length) return { factorId: totp[0].id };
      // an enrolment that was never finished blocks a new one
      for (const f of all.filter((x) => x.status === 'unverified')) await sb.auth.mfa.unenroll({ factorId: f.id });
      const f = must(await sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Authenticator app', issuer: 'Quorumplane CRM' }));
      return { factorId: f.id, qr: f.totp.qr_code, secret: f.totp.secret };
    },
    async verify(factorId, code) { must(await sb.auth.mfa.challengeAndVerify({ factorId, code })); },
    async signOut() { await sb.auth.signOut({ scope: 'local' }); },
  };
}
