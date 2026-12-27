// The browser's side of a security key: the server's options in, the key's answer out, both as JSON.
// Written out instead of using parseRequestOptionsFromJSON and toJSON, which older Safari versions lack.
import type { Json } from './api';

const toBytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const toText = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ids = (list: Json[] = []) => list.map((k) => ({ type: 'public-key' as const, id: toBytes(k.id) }));

/** Must be the first thing a tap does: Safari refuses a key request that comes after a wait.
 *  `only`: a key that may be newer than these options. */
export function askKey(kind: 'add' | 'use', o: Json, only?: string): Promise<Json> {
  return kind === 'add'
    ? navigator.credentials.create({ publicKey: { rp: o.rp, user: { ...o.user, id: toBytes(o.user.id) }, challenge: toBytes(o.challenge), pubKeyCredParams: o.pubKeyCredParams, timeout: o.timeout,
        attestation: 'none', excludeCredentials: ids(o.excludeCredentials), authenticatorSelection: { residentKey: 'discouraged', userVerification: 'required' } } }).then((c) => {
        const k = c as PublicKeyCredential, r = k.response as AuthenticatorAttestationResponse;
        return { id: k.id, rawId: k.id, type: k.type, clientExtensionResults: {}, response: { clientDataJSON: toText(r.clientDataJSON), attestationObject: toText(r.attestationObject) } };
      })
    : navigator.credentials.get({ publicKey: { rpId: o.rpId, challenge: toBytes(o.challenge), timeout: o.timeout, userVerification: 'required',
        allowCredentials: ids(only ? [{ id: only }] : o.allowCredentials) } }).then((c) => {
        const k = c as PublicKeyCredential, r = k.response as AuthenticatorAssertionResponse;
        return { id: k.id, rawId: k.id, type: k.type, clientExtensionResults: {}, response: { clientDataJSON: toText(r.clientDataJSON), authenticatorData: toText(r.authenticatorData), signature: toText(r.signature) } };
      });
}
