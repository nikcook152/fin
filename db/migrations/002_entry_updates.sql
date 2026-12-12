ALTER TABLE fin.vaults ADD COLUMN entry_generation uuid NOT NULL DEFAULT gen_random_uuid();
REVOKE INSERT ON fin.vaults FROM fin_app;
GRANT INSERT (owner_id, id, version, kdf, salt, iv, wrapped) ON fin.vaults TO fin_app;
GRANT UPDATE (iv) ON fin.entries TO fin_app;

CREATE TABLE fin.entry_nonces (
  vault_id uuid NOT NULL REFERENCES fin.vaults(id),
  iv bytea NOT NULL CHECK (octet_length(iv) = 12),
  PRIMARY KEY (vault_id, iv)
);
INSERT INTO fin.entry_nonces (vault_id, iv) SELECT vault_id, iv FROM fin.entries;

-- There is one vault. Acquire the same transaction lock before checking its token
-- and before any entry write, including writes from the previous release.
CREATE FUNCTION fin.lock_entry_writes() RETURNS void
LANGUAGE sql SET search_path = pg_catalog, pg_temp AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('fin.entries', 0));
$$;
REVOKE ALL ON FUNCTION fin.lock_entry_writes() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fin.lock_entry_writes() TO fin_app;

CREATE FUNCTION fin.lock_entry_statement() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM fin.lock_entry_writes();
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION fin.lock_entry_statement() FROM PUBLIC;

CREATE TRIGGER lock_entry_statement BEFORE INSERT OR UPDATE OR DELETE ON fin.entries
FOR EACH STATEMENT EXECUTE FUNCTION fin.lock_entry_statement();

CREATE FUNCTION fin.record_entry_mutations() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO fin.entry_nonces (vault_id, iv) SELECT vault_id, iv FROM changed_entries;
  ELSIF TG_OP = 'UPDATE' THEN
    IF EXISTS (
      SELECT FROM changed_entries e JOIN previous_entries p USING (vault_id, id)
      WHERE p.ciphertext IS NULL AND e IS DISTINCT FROM p
    ) THEN
      RAISE check_violation USING MESSAGE = 'Entry tombstones are immutable';
    END IF;
    INSERT INTO fin.entry_nonces (vault_id, iv)
      SELECT e.vault_id, e.iv FROM changed_entries e JOIN previous_entries p USING (vault_id, id)
      WHERE e.iv <> p.iv;
  END IF;

  UPDATE fin.vaults SET entry_generation = gen_random_uuid()
    WHERE id IN (SELECT vault_id FROM changed_entries);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION fin.record_entry_mutations() FROM PUBLIC;

CREATE TRIGGER record_entry_inserts AFTER INSERT ON fin.entries
REFERENCING NEW TABLE AS changed_entries
FOR EACH STATEMENT EXECUTE FUNCTION fin.record_entry_mutations();

CREATE TRIGGER record_entry_updates AFTER UPDATE ON fin.entries
REFERENCING OLD TABLE AS previous_entries NEW TABLE AS changed_entries
FOR EACH STATEMENT EXECUTE FUNCTION fin.record_entry_mutations();

CREATE TRIGGER record_entry_deletes AFTER DELETE ON fin.entries
REFERENCING OLD TABLE AS changed_entries
FOR EACH STATEMENT EXECUTE FUNCTION fin.record_entry_mutations();
