-- Read-only. Run as the administrator on fin after migration and before release.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SELECT current_database(), current_setting('server_version') AS version,
       current_setting('max_connections') AS connection_limit,
       pg_size_pretty(pg_database_size(current_database())) AS size;

SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls,
       has_schema_privilege(rolname, 'fin', 'CREATE') AS can_migrate,
       has_table_privilege(rolname, 'fin.migrations', 'INSERT') AS can_change_history
FROM pg_roles WHERE rolname IN ('fin_app', 'fin_migrator');

-- Review every non-Fin result including provider databases and main_db.
-- PUBLIC CONNECT elsewhere can still permit logins even without table grants.
SELECT r.rolname, d.datname, has_database_privilege(r.rolname, d.datname, 'CONNECT') AS can_connect
FROM pg_roles r CROSS JOIN pg_database d
WHERE r.rolname IN ('fin_app', 'fin_migrator') AND d.datallowconn
ORDER BY r.rolname, d.datname;

SELECT rolname AS other_login_with_fin_access
FROM pg_roles WHERE rolcanlogin AND NOT rolsuper
  AND rolname NOT IN ('fin_app', 'fin_migrator')
  AND has_database_privilege(rolname, 'fin', 'CONNECT');

SELECT a.usename, s.ssl, s.version, count(*) AS connections
FROM pg_stat_activity a LEFT JOIN pg_stat_ssl s USING (pid)
WHERE a.datname = 'fin' GROUP BY a.usename, s.ssl, s.version;
SELECT count(*) AS vault_count FROM fin.vaults;
SELECT count(*) AS entry_count FROM fin.entries;
COMMIT;
