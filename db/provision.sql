-- Run once as the administrator via psql on the private network.
\set ON_ERROR_STOP on
CREATE ROLE fin_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS CONNECTION LIMIT 4;
CREATE ROLE fin_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS CONNECTION LIMIT 2;
CREATE DATABASE fin;
REVOKE ALL ON DATABASE fin FROM PUBLIC;
GRANT CONNECT ON DATABASE fin TO fin_app, fin_migrator;
\connect fin
REVOKE ALL ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA fin AUTHORIZATION fin_migrator;
REVOKE ALL ON SCHEMA fin FROM PUBLIC;
GRANT USAGE ON SCHEMA fin TO fin_app;
ALTER ROLE fin_app IN DATABASE fin SET search_path = pg_catalog, fin;
ALTER ROLE fin_migrator IN DATABASE fin SET search_path = pg_catalog, fin;
SET password_encryption = 'scram-sha-256';
\password fin_app
\password fin_migrator
