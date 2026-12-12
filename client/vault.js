import { kdf } from '../format.js';
import { fields, validate } from './records.js';

const { subtle } = crypto;
const encode = value => new TextEncoder().encode(JSON.stringify(value));
const random = length => crypto.getRandomValues(new Uint8Array(length));
const base64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const decode = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));
const aes = { name: 'AES-GCM', length: 256 };
const algorithm = (iv, ...context) => ({ name: aes.name, iv, additionalData: encode(['fin', ...context]) });

async function wrappingKey(password, salt) {
  const worker = new Worker('/argon.js');
  try {
    const bytes = await new Promise((resolve, reject) => {
      worker.onmessage = event => event.data ? resolve(event.data) : reject(Error("Key derivation failed"));
      worker.onerror = () => reject(Error('Key derivation failed'));
      worker.postMessage({ password, salt });
    });
    try {
      return await subtle.importKey('raw', bytes, aes, false, ['unwrapKey', 'wrapKey']);
    } finally {
      bytes.fill(0);
    }
  } finally {
    worker.terminate();
  }
}

export async function wrap(password, previous, current) {
  const id = previous?.id ?? crypto.randomUUID();
  const key = previous ? await unwrap(previous, current, true) :
    await subtle.generateKey(aes, true, ['encrypt', 'decrypt']);
  const salt = random(16);
  const iv = random(12);
  const wrapper = await wrappingKey(password, salt);
  const wrapped = await subtle.wrapKey('raw', key, wrapper, algorithm(iv, 'vault', id, 1));
  return { id, version: 1, kdf, salt: base64(salt), iv: base64(iv), wrapped: base64(wrapped),
    ...(previous && { revision: previous.revision }) };
}

export async function unwrap(vault, password, rewrap = false) {
  const { id, version, kdf: profile } = vault;
  const salt = decode(vault.salt), iv = decode(vault.iv), wrapped = decode(vault.wrapped);
  if (version !== 1 || Object.keys(kdf).some(k => kdf[k] !== profile[k]) ||
      salt.length !== 16 || iv.length !== 12 || wrapped.length !== 48) throw Error('Unsupported vault');
  const wrapper = await wrappingKey(password, salt);
  const args = ['raw', wrapped, wrapper, algorithm(iv, 'vault', id, version)];
  const key = await subtle.unwrapKey(...args, aes, rewrap, ['encrypt', 'decrypt']);
  if (rewrap) return key;
  // Derive an independent PRF for stable, opaque import identifiers.
  const source = await subtle.unwrapKey(...args, 'HKDF', false, ['deriveKey']);
  const imports = await subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256', salt: encode(id), info: encode(['fin', 'imports', id])
  }, source, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return { key, imports, id };
}

export async function importIds(keys, records) {
  const file = base64(await subtle.digest('SHA-256', encode(records.map(fields))));
  return async index => {
    const bytes = new Uint8Array(await subtle.sign('HMAC', keys.imports, encode([file, index])), 0, 16);
    bytes[6] = 0x80 | (bytes[6] & 15);
    bytes[8] = 0x80 | (bytes[8] & 63);
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join('-');
  };
}

export async function encrypt(keys, record, id = crypto.randomUUID()) {
  const iv = random(12);
  const data = await subtle.encrypt(algorithm(iv, 'entry', keys.id, id, 1), keys.key, encode(validate(record)));
  return { id, version: 1, iv: base64(iv), ciphertext: base64(data) };
}

export async function decrypt(keys, row) {
  if (row.version !== 1 || !/^[a-f0-9-]{36}$/.test(row.id)) throw Error('Unsupported entry');
  const data = await subtle.decrypt(algorithm(decode(row.iv), 'entry', keys.id, row.id, row.version),
    keys.key, decode(row.ciphertext));
  return { ...validate(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data))), id: row.id };
}
