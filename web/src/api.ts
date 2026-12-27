// Everything the app knows about the outside: eight calls, answered by Supabase or, in the demo,
// by the same database running inside the browser.
export type Json = Record<string, any>;
export type Obj = 'contact' | 'company' | 'deal' | 'task';
export type Op = Json & { op: string };
/** 'setup': the password is right, but no security keys are set up yet. 'key': waiting for one. */
export type Session = { state: 'out' | 'setup' | 'key' | 'in' };

export interface Backend {
  demo: boolean;
  session(): Promise<Session>;
  rpc(fn: 'read' | 'write' | 'decide' | 'undo' | 'manage' | 'tick' | 'book', args: Json): Promise<any>;
  signIn?(email: string, password: string): Promise<void>;
  /** The owner's security keys: what is set up, and changes to it. */
  keys?(action: string, args?: Json): Promise<Json>;
  /** The function that checks what a security key signs. */
  keyCall?(route: 'options' | 'check', body: Json): Promise<Json>;
  signOut?(): Promise<void>;
}

let backend: Backend;
export const connect = async () =>
  (backend = import.meta.env.VITE_DEMO ? await (await import('./demo/backend')).demoBackend() : (await import('./supabase')).supabaseBackend());
export const api = () => backend;

// Every screen re-reads after a change, so nothing on screen goes stale.
let version = 0;
const listeners = new Set<() => void>();
export const changed = () => { version++; listeners.forEach((f) => f()); };
export const onChange = (f: () => void) => { listeners.add(f); return () => void listeners.delete(f); };
export const getVersion = () => version;

export const read = (action: string, args: Json = {}) => backend.rpc('read', { action, args });
export async function write(ops: Op[], meta: Json = {}) {
  const r = await backend.rpc('write', { ops, meta }); changed(); return r;
}
export async function decide(id: string, approve: boolean, note: string | null = null, ops: Op[] | null = null) {
  const r = await backend.rpc('decide', { id, approve, note, ops }); changed(); return r;
}
export async function undo(id: string) { const r = await backend.rpc('undo', { id }); changed(); return r; }
export async function manage(action: string, args: Json = {}) { const r = await backend.rpc('manage', { action, args }); changed(); return r; }

/** Runs workflow steps that are due. There is no timer yet, so the open app does it. */
export async function tick() { if ((await backend.rpc('tick', {})) > 0) changed(); }

/** What a change would do, without saving anything. */
export const tryOut = (ops: Op[]) => backend.rpc('write', { ops, meta: { dry_run: true } });

/** Turns the database's short codes into a sentence. */
export function explain(e: unknown): string {
  const m = (e instanceof Error ? e.message : String((e as any)?.message ?? e)).replace(/^step \d+: /, '');
  const hit = m.match(/^([a-z_]+): ([\s\S]+)$/);
  if (/^not_owner/.test(m)) return 'You are signed out. Reload the page and sign in again.';
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return 'No connection. Check your internet and try again.';
  return hit ? hit[2][0].toUpperCase() + hit[2].slice(1) + (/[.?!]$/.test(hit[2]) ? '' : '.') : m;
}
