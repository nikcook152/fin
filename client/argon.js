import { argon2id } from 'hash-wasm';
import { kdf } from '../format.js';

// Discard the worker, including its WASM heap, after each derivation.
onmessage = async ({ data: { password, salt } }) => {
  try {
    const result = await argon2id({ ...kdf, password, salt, hashLength: 32, outputType: 'binary' });
    postMessage(result, [result.buffer]);
  } catch {
    postMessage(null);
  }
};
