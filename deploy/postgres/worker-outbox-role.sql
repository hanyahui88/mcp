-- TASK-02: create the least-privilege login used only by the global Outbox scanner.
-- Run with a database administrator after migration 0010:
--   psql "$DATABASE_ADMIN_URL" -v outbox_password='a-long-random-secret' -f deploy/postgres/worker-outbox-role.sql
-- Keep OUTBOX_DATABASE_URL separate from the normal Worker DATABASE_URL.
\if :{?outbox_password}
\else
\echo 'Required: pass -v outbox_password=<random secret> (do not commit it)'
\quit
\endif

SELECT format(
  'CREATE ROLE mcp_outbox_dispatcher LOGIN BYPASSRLS PASSWORD %L',
  :'outbox_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mcp_outbox_dispatcher')
\gexec

SELECT format('ALTER ROLE mcp_outbox_dispatcher WITH LOGIN BYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD %L',
  :'outbox_password')
\gexec

SELECT format('GRANT CONNECT ON DATABASE %I TO mcp_outbox_dispatcher', current_database())
\gexec
GRANT USAGE ON SCHEMA public TO mcp_outbox_dispatcher;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM mcp_outbox_dispatcher;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM mcp_outbox_dispatcher;
REVOKE ALL ON public.outbox_events FROM mcp_outbox_dispatcher;
-- Payload and published_at are intentionally excluded: the dispatcher routes by aggregate_id.
GRANT SELECT (id, tenant_id, aggregate_type, aggregate_id, event_type,
              status, attempts, available_at, locked_at)
  ON public.outbox_events TO mcp_outbox_dispatcher;
GRANT UPDATE (status, attempts, available_at, locked_at, published_at, last_error)
  ON public.outbox_events TO mcp_outbox_dispatcher;
