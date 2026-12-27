// A security key made of code, for the tests: it can also do what a real key never would (skip the PIN, lie about the address, repeat its counter).
import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';

const sha = (x) => createHash('sha256').update(x).digest(), b64 = (x) => Buffer.from(x).toString('base64url');
const head = (major, n) => (n < 24 ? Buffer.from([(major << 5) | n]) : n < 256 ? Buffer.from([(major << 5) | 24, n]) : Buffer.from([(major << 5) | 25, n >> 8, n & 255]));
/** Just enough CBOR for a key: numbers, text, bytes and maps. */
const cbor = (v) => typeof v === 'number' ? (v < 0 ? head(1, -1 - v) : head(0, v)) : typeof v === 'string' ? Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)])
  : Buffer.isBuffer(v) ? Buffer.concat([head(2, v.length), v]) : Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);

export function softwareKey(domain, origin) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' }), id = randomBytes(32), jwk = publicKey.export({ format: 'jwk' });
  const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]));
  const auth = (flags, count, rp) => { const n = Buffer.alloc(4); n.writeUInt32BE(count); return Buffer.concat([sha(rp), Buffer.from([flags]), n]); };
  const client = (type, o, at) => Buffer.from(JSON.stringify({ type, challenge: o.challenge, origin: at, crossOrigin: false }));
  const answer = (response) => ({ id: b64(id), rawId: b64(id), type: 'public-key', clientExtensionResults: {}, response });
  let count = 0;
  return {
    id: b64(id),
    add(o, { pin = true } = {}) {
      const data = Buffer.concat([auth(pin ? 0x45 : 0x41, count, domain), Buffer.alloc(16), Buffer.from([0, id.length]), id, cose]);
      return answer({ clientDataJSON: b64(client('webauthn.create', o, origin)), attestationObject: b64(cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', data]]))) });
    },
    use(o, { pin = true, at = origin, rp = domain, counter = ++count, tamper = false } = {}) {
      const c = client('webauthn.get', o, at), data = auth(pin ? 5 : 1, counter, rp), signature = createSign('sha256').update(Buffer.concat([data, sha(c)])).sign(privateKey);
      if (tamper) signature[signature.length - 1] ^= 1;
      return answer({ clientDataJSON: b64(c), authenticatorData: b64(data), signature: b64(signature) });
    },
  };
}
