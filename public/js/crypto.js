// @ts-check
// Group code and keys. Uses only WebCrypto, so it works in browsers and Node 20+.
// code (160 random bits, edit access)
//   -> viewSecret (one way)      -> group id, AES-256-GCM key, read token
//   -> write token (from the edit code only)
// The server only ever learns the group id and (hashes of) the two tokens, never the key.
const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32: no I, L, O, U

export function randomBytes(n) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

export function encodeCode(bytes20) {
  let bits = 0,
    value = 0,
    out = '';
  for (const byte of bytes20) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out.match(/.{4}/g).join('-'); // 32 chars in 8 groups of 4
}
export function normalizeCode(text) {
  return String(text || '')
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}
export function decodeCode(text) {
  const c = normalizeCode(text);
  if (!/^[0-9A-HJKMNP-TV-Z]{32}$/.test(c)) return null;
  let bits = 0,
    value = 0;
  const out = [];
  for (const ch of c) {
    value = (value << 5) | ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out.slice(0, 20));
}
export const newGroupCode = () => encodeCode(randomBytes(20));

const b64u = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const hex = (bytes) => [...bytes].map((x) => x.toString(16).padStart(2, '0')).join('');

async function hkdf(secretBytes, info, length = 32) {
  const base = await subtle.importKey('raw', secretBytes, 'HKDF', false, ['deriveBits']);
  const bits = await subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode(info) },
    base,
    length * 8,
  );
  return new Uint8Array(bits);
}

export async function deriveKeys(code) {
  const edit = decodeCode(code);
  if (!edit) throw new Error('That does not look like a group code.');
  const view = await hkdf(edit, 'routeplot/view/v1');
  const gid = hex(await hkdf(view, 'routeplot/gid/v1', 16));
  const key = await subtle.importKey('raw', await hkdf(view, 'routeplot/enc/v1'), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
  const readToken = b64u(await hkdf(view, 'routeplot/read/v1'));
  const writeToken = b64u(await hkdf(edit, 'routeplot/write/v1'));
  return { gid, key, readToken, writeToken };
}

// Each op is encrypted on its own. The group id is bound in as associated data so a blob can't be replayed into another group.
export async function encryptOp(keys, op) {
  const iv = randomBytes(12);
  const ct = new Uint8Array(
    await subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: enc.encode(keys.gid) },
      keys.key,
      enc.encode(JSON.stringify(op)),
    ),
  );
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return b64u(out);
}
export async function decryptOp(keys, blob) {
  const bytes = unb64u(blob);
  const pt = await subtle.decrypt(
    { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: enc.encode(keys.gid) },
    keys.key,
    bytes.slice(12),
  );
  return JSON.parse(new TextDecoder().decode(pt));
}
