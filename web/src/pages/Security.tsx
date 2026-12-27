import { useCallback, useEffect, useRef, useState } from 'react';
import { type Json, api, explain } from '../api';
import { day, when } from '../lib';
import { FieldRow, Problem } from '../ui';
import { askKey } from '../webauthn';

const EMERGENCY: Json = { wrong: 'That is not the emergency key.', locked: 'Too many wrong tries. Wait an hour.', none: 'There is no emergency key that still works.' };
const why = (e: unknown) => ((e as Error)?.name === 'NotAllowedError' ? 'That was cancelled or took too long. Try again, and touch the key when it blinks.'
  : (e as Error)?.name === 'InvalidStateError' ? 'That key is already on your list.'
  : (e as Error)?.name === 'SecurityError' ? 'The browser refused: keys for this key domain do not work at this address.' : explain(e));

/** Keeps a one-time request ready, because Safari wants the key call straight from the tap. Requests last two minutes. */
function useKeyRequest(kind: 'add' | 'use', on: boolean) {
  const held = useRef<Json | null>(null), [ready, setReady] = useState(false), [error, setError] = useState('');
  const fetchOne = useCallback(async () => {
    try { held.current = { ...(await api().keyCall!('options', { kind })), at: Date.now() }; setReady(true); setError(''); } catch (e) { held.current = null; setReady(false); setError(why(e)); }
  }, [kind]);
  useEffect(() => { if (!on) return; void fetchOne(); const t = setInterval(() => void fetchOne(), 60_000); return () => clearInterval(t); }, [on, fetchOne]);
  const run = async (o: { only?: string; name?: string } = {}) => {
    const r = held.current;
    if (!r || Date.now() - r.at > 110_000) { await fetchOne(); throw new Error('Not ready yet. Tap once more.'); }
    held.current = null; setReady(false);
    try { await api().keyCall!('check', { kind, id: r.id, response: await askKey(kind, r.options, o.only), name: o.name }); } finally { if (on) void fetchOne(); }
  };
  return { ready, error, run };
}

/** After the password: show the key, or use the emergency key. */
export function KeyStep({ done }: { done: () => Promise<unknown> }) {
  const use = useKeyRequest('use', true), [bad, setBad] = useState(''), [busy, setBusy] = useState(false), [code, setCode] = useState('');
  const go = async (p: () => Promise<unknown>) => { setBusy(true); setBad(''); try { await p(); await done(); } catch (e) { setBad(why(e)); } setBusy(false); };
  return (
    <>
      <p>Your password was accepted. Now use your security key.</p>
      <Problem text={bad || use.error} />
      <button className="main" disabled={busy || (!use.ready && !use.error)} onClick={() => void go(() => use.run())}>Use my security key</button>
      <details><summary>Lost your keys?</summary>
        <form onSubmit={(e) => { e.preventDefault(); void go(async () => { const { result } = await api().keys!('use_emergency', { key: code }); if (result !== 'right') throw new Error(EMERGENCY[result]); }); }}>
          <p>The emergency key lets you in once. After that, make a new one in Settings, Security.</p>
          <label htmlFor="ek">Emergency key</label><input id="ek" autoComplete="off" autoCapitalize="off" spellCheck={false} required value={code} onChange={(e) => setCode(e.target.value)} />
          <button disabled={busy}>Use the emergency key</button>
        </form></details>
    </>
  );
}

/** Keys, their address and the emergency key. In the setup it also holds the button that finishes it. */
export function Security({ finished }: { finished?: () => Promise<unknown> }) {
  const [s, set] = useState<Json>(), [bad, setBad] = useState(''), [good, setGood] = useState(''), [busy, setBusy] = useState(false);
  const [site, setSite] = useState({ domain: '', address: '' }), [name, setName] = useState(''), [made, setMade] = useState(''), [typed, setTyped] = useState(''), [mine, setMine] = useState<string[]>([]), [sure, setSure] = useState('');
  const load = useCallback(async () => {
    const x = await api().keys!('state'); set(x);
    // someone removed the key that opened this session: back to the key step
    if (!x.keys) return location.reload();
    setSite(x.site.domain ? x.site : { domain: location.hostname, address: location.origin });
  }, []);
  useEffect(() => { load().catch((e) => setBad(why(e))); }, [load]);
  useEffect(() => { if (!bad && !good) return; const t = setTimeout(() => { setBad(''); setGood(''); }, bad ? 9000 : 6000); return () => clearTimeout(t); }, [bad, good]);
  const saved = !!s?.site?.domain, add = useKeyRequest('add', saved), use = useKeyRequest('use', saved && !!s?.keys.length);
  const act = async (p: () => Promise<unknown>, ok: string) => { setBusy(true); setBad(''); setGood(''); setSure(''); try { await p(); await load(); setGood(ok); } catch (e) { setBad(why(e)); } setBusy(false); };
  if (!s?.keys) return <Problem text={bad} />;
  const here = saved && s.site.address === location.origin, keys: Json[] = s.keys, tested = keys.filter((k) => k.last_used_at).length;
  const todo = [keys.length < 2 && 'add two keys', tested < keys.length && 'test every key', !s.emergency.tested && 'make and test the emergency key', !s.shown && 'test a key in this session'].filter(Boolean);
  return (
    <>
      <p>{s.on ? 'Signing in takes your password and a security key. Without the key, the database gives nothing.' : 'The CRM opens once these steps are done. You need two security keys: one to use, and one to keep somewhere safe.'}</p>
      <Problem text={here ? add.error || use.error : ''} />
      <div className="toasts" role="status">{(bad || good) && <div className={bad ? 'toast bad' : 'toast'}><span>{bad || good}</span></div>}</div>
      <section><h2>The address your keys belong to</h2>
        <p>A key only works for the domain it was added for. Use your main domain, like example.com, and the keys keep working if the CRM moves to another address on it.</p>
        <form onSubmit={(e) => { e.preventDefault(); void act(() => api().keys!('site', site), 'Address saved'); }}>
          <FieldRow field={{ label: 'Key domain' }}>{(i) => <input id={i} required autoCapitalize="off" spellCheck={false} disabled={keys.length > 0} value={site.domain} onChange={(e) => setSite({ ...site, domain: e.target.value })} />}</FieldRow>
          <FieldRow field={{ label: 'Full address of this CRM' }}>{(i) => <input id={i} required autoCapitalize="off" spellCheck={false} value={site.address} onChange={(e) => setSite({ ...site, address: e.target.value })} />}</FieldRow>
          <button disabled={busy}>Save address</button>
        </form>
        {saved && !here && <Problem text={`Your keys work at ${s.site.address}, and this page is at ${location.origin}.`} />}</section>
      {saved && <section><h2>Security keys</h2>
        <ul className="order">{keys.map((k) => <li key={k.id}><span>{k.name} <small>added {day(k.created_at)}, {k.last_used_at ? `last used ${when(k.last_used_at)}` : 'not tested yet'}</small></span>
          <span><button disabled={busy || !use.ready} aria-label={`Test ${k.name}`} onClick={() => void act(() => use.run({ only: k.credential_id }), `${k.name} works`)}>Test</button>
            <button disabled={busy} aria-label={`Remove ${k.name}`} onClick={() => (sure === k.id ? void act(() => api().keys!('remove', { id: k.id }), `${k.name} removed`) : setSure(k.id))}>{sure === k.id ? 'Tap again to remove' : 'Remove'}</button></span></li>)}</ul>
        <form className="tools" onSubmit={(e) => { e.preventDefault(); void act(async () => { await add.run({ name }); setName(''); }, 'Key added. Now test it.'); }}>
          <input aria-label="Name for the new key" placeholder="Name for the new key" required maxLength={40} value={name} onChange={(e) => setName(e.target.value)} /><button disabled={busy || !add.ready}>Add a key</button></form>
        <p>If a key is on this list that you did not add, someone else knows your password. Remove it and change your password.</p></section>}
      <section><h2>Emergency key</h2>
        <p>{s.emergency.exists ? `Made ${day(s.emergency.created_at)}, ${s.emergency.tested ? 'tested' : 'not tested yet'}.` : 'You have none yet.'} It lets you in once if every security key is lost. Keep it on paper, away from your password.</p>
        <button disabled={busy} onClick={() => void act(async () => setMade((await api().keys!('make_emergency')).key), 'Write the emergency key down now. It is shown only once.')}>{s.emergency.exists ? 'Replace the emergency key' : 'Make an emergency key'}</button>
        {made && <p><code className="key">{made.match(/.{5}/g)!.join(' ')}</code></p>}
        {s.emergency.exists && !s.emergency.tested && <form className="tools" onSubmit={(e) => { e.preventDefault(); void act(async () => { const { result } = await api().keys!('test_emergency', { key: typed }); if (result !== 'right') throw new Error(EMERGENCY[result]); setTyped(''); setMade(''); }, 'The emergency key works'); }}>
          <input aria-label="Emergency key, to test it" placeholder="Type it to test it" autoComplete="off" autoCapitalize="off" spellCheck={false} required value={typed} onChange={(e) => setTyped(e.target.value)} /><button disabled={busy}>Test it</button></form>}</section>
      {!s.on && finished && <section><h2>Finish</h2>
        {keys.map((k) => <label key={k.id} className="check"><input type="checkbox" checked={mine.includes(k.id)} onChange={(e) => setMine(e.target.checked ? [...mine, k.id] : mine.filter((x) => x !== k.id))} /> {k.name} is mine</label>)}
        {!!todo.length && <p>Still to do: {todo.join(', ')}.</p>}
        <button className="main" disabled={busy || !!todo.length || keys.some((k) => !mine.includes(k.id))} onClick={() => void act(async () => { await api().keys!('finish', { keys: mine }); await finished(); }, '')}>Require password and key</button></section>}
      {!!s.log.length && <details><summary>What happened with your sign-in</summary><ul className="rows">{s.log.map((l: Json, i: number) => <li key={i}>{l.what} <small>{when(l.at)}</small></li>)}</ul></details>}
    </>
  );
}
