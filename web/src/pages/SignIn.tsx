import { useState } from 'react';
import { type Session, api, explain } from '../api';
import { Problem } from '../ui';
import { KeyStep, Security } from './Security';

export function SignIn({ step, error, done }: { step: Exclude<Session['state'], 'in'>; error: string; done: () => Promise<unknown> }) {
  const [email, setEmail] = useState(''), [pw, setPw] = useState(''), [bad, setBad] = useState(''), [busy, setBusy] = useState(false);
  return (
    <div className={step === 'setup' ? 'signin setup' : 'signin'}>
      <h1>{step === 'setup' ? 'Set up your sign-in' : 'Quorumplane CRM'}</h1>
      <Problem text={bad || error} />
      {step === 'out' ? (
        <form onSubmit={async (e) => {
          e.preventDefault(); setBusy(true); setBad('');
          try { await api().signIn!(email, pw); setPw(''); await done(); } catch (x) { setBad(explain(x)); }
          setBusy(false);
        }}>
          <label htmlFor="em">Email</label><input id="em" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <label htmlFor="pw">Password</label><input id="pw" type="password" autoComplete="current-password" required value={pw} onChange={(e) => setPw(e.target.value)} />
          <button className="main" disabled={busy}>Sign in</button>
        </form>
      ) : step === 'key' ? <KeyStep done={done} /> : <Security finished={done} />}
      {step !== 'out' && <p><button onClick={async () => { await api().signOut!(); await done(); }}>Use another account</button></p>}
    </div>
  );
}
