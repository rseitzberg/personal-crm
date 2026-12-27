import { useEffect, useState } from 'react';
import { api, explain } from '../api';
import { Problem } from '../ui';

export function SignIn({ step, error, done }: { step: 'out' | 'second-step'; error: string; done: () => Promise<unknown> }) {
  const [email, setEmail] = useState(''), [pw, setPw] = useState(''), [code, setCode] = useState(''), [bad, setBad] = useState(''), [busy, setBusy] = useState(false);
  const [f, setF] = useState<{ factorId: string; qr?: string; secret?: string }>();
  useEffect(() => { if (step === 'second-step') { let live = true; api().secondStep!().then((x) => live && setF(x), (e) => setBad(explain(e))); return () => { live = false; }; } }, [step]);
  const go = (p: () => Promise<unknown>) => async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setBad('');
    try { await p(); await done(); } catch (x) { setBad(explain(x)); }
    setBusy(false);
  };
  return (
    <div className="signin">
      <h1>Quorumplane CRM</h1>
      <Problem text={bad || error} />
      {step === 'out' ? (
        <form onSubmit={go(() => api().signIn!(email, pw))}>
          <label htmlFor="em">Email</label><input id="em" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <label htmlFor="pw">Password</label><input id="pw" type="password" autoComplete="current-password" required value={pw} onChange={(e) => setPw(e.target.value)} />
          <button className="main" disabled={busy}>Sign in</button>
        </form>
      ) : f && (
        <form onSubmit={go(() => api().verify!(f.factorId, code.replace(/\s/g, '')))}>
          {f.qr && <><p>Scan this with an authenticator app, then type the code it shows.</p><img src={f.qr} alt="Code to scan with an authenticator app" width={200} height={200} /><p>Or type this into the app: <code>{f.secret}</code></p></>}
          <label htmlFor="cd">Code from your authenticator app</label><input id="cd" inputMode="numeric" autoComplete="one-time-code" required autoFocus value={code} onChange={(e) => setCode(e.target.value)} />
          <button className="main" disabled={busy}>Continue</button>
          <button type="button" onClick={async () => { await api().signOut!(); await done(); }}>Use another account</button>
        </form>
      )}
    </div>
  );
}
