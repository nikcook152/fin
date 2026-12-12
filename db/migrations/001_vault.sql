CREATE TABLE fin.vaults (
  owner_id bigint PRIMARY KEY CHECK (owner_id = 78684176),
  id uuid NOT NULL UNIQUE,
  version smallint NOT NULL CHECK (version = 1),
  kdf jsonb NOT NULL CHECK (kdf = '{"name":"argon2id","memorySize":65536,"iterations":3,"parallelism":4}'),
  salt bytea NOT NULL CHECK (octet_length(salt) = 16),
  iv bytea NOT NULL CHECK (octet_length(iv) = 12),
  wrapped bytea NOT NULL CHECK (octet_length(wrapped) = 48),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0)
);

CREATE TABLE fin.entries (
  vault_id uuid NOT NULL REFERENCES fin.vaults(id),
  id uuid NOT NULL,
  version smallint NOT NULL CHECK (version = 1),
  iv bytea NOT NULL CHECK (octet_length(iv) = 12),
  -- A deletion drops the ciphertext but reserves the nonce and retry ID.
  ciphertext bytea CHECK (octet_length(ciphertext) BETWEEN 17 AND 8192),
  PRIMARY KEY (vault_id, id),
  UNIQUE (vault_id, iv)
);

GRANT SELECT, INSERT, UPDATE (salt, iv, wrapped, revision) ON fin.vaults TO fin_app;
GRANT SELECT, INSERT, UPDATE (ciphertext) ON fin.entries TO fin_app;
