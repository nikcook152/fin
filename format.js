// Format 1 fixes the resource cost before any untrusted metadata reaches Argon2.
export const kdf = Object.freeze({ name: 'argon2id', memorySize: 65536, iterations: 3, parallelism: 4 });
export const batchSize = 50;
export const maxPayload = 8192 - 16;
