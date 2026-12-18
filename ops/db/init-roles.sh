#!/usr/bin/env bash
# Runs once, from /docker-entrypoint-initdb.d, when the postgres data directory is first created.
# Creates the four application roles and the resumetailor database (owned by rt_migrate).
# Table-level grants and the immutability triggers are applied later by the migrate command.
set -euo pipefail

: "${RT_MIGRATE_PASSWORD:?RT_MIGRATE_PASSWORD is required}"
: "${RT_APP_PASSWORD:?RT_APP_PASSWORD is required}"
: "${RT_BACKUP_PASSWORD:?RT_BACKUP_PASSWORD is required}"
: "${RT_VERIFY_PASSWORD:?RT_VERIFY_PASSWORD is required}"

# The passwords go in as psql variables (:'name') so they are quoted as literals and never
# expanded by the shell inside the SQL text.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v migrate_password="$RT_MIGRATE_PASSWORD" \
  -v app_password="$RT_APP_PASSWORD" \
  -v backup_password="$RT_BACKUP_PASSWORD" \
  -v verify_password="$RT_VERIFY_PASSWORD" <<'SQL'
CREATE ROLE rt_migrate LOGIN PASSWORD :'migrate_password';
CREATE ROLE rt_app LOGIN PASSWORD :'app_password';
CREATE ROLE rt_backup LOGIN PASSWORD :'backup_password';
-- rt_verify restores backups into throwaway databases, so it may create them
CREATE ROLE rt_verify LOGIN CREATEDB PASSWORD :'verify_password';

CREATE DATABASE resumetailor OWNER rt_migrate;

\connect resumetailor
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SQL
