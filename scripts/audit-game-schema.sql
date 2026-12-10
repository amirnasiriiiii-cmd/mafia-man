-- MAFIA MAN PostgreSQL game-schema audit
-- READ ONLY: this script does not create, alter, grant, revoke, insert, update or delete.
-- Run on the VPS with:
--   sudo -u postgres psql -X -d mafiaman_v2 -v ON_ERROR_STOP=1 -f scripts/audit-game-schema.sql

\pset pager off
\pset null '(null)'
\timing off
BEGIN TRANSACTION READ ONLY;

SELECT current_database() AS database_name, current_user AS audit_role,
       current_setting('server_version') AS postgres_version;

-- 1. Exact column types, nullability and defaults used by the game API.
SELECT c.table_name, c.ordinal_position, c.column_name, c.data_type,
       c.udt_name, c.is_nullable, c.column_default
FROM information_schema.columns AS c
WHERE c.table_schema = 'mafiaman'
  AND c.table_name IN (
    'users', 'auth_sessions', 'profiles', 'rooms', 'room_settings',
    'room_players', 'player_roles', 'votes', 'legacy_votes', 'messages',
    'game_state', 'ability_history', 'official_moderators'
  )
ORDER BY c.table_name, c.ordinal_position;

-- 2. Primary keys, unique constraints, foreign keys and CHECK constraints.
SELECT t.relname AS table_name, con.conname AS constraint_name,
       CASE con.contype
         WHEN 'p' THEN 'PRIMARY KEY'
         WHEN 'u' THEN 'UNIQUE'
         WHEN 'f' THEN 'FOREIGN KEY'
         WHEN 'c' THEN 'CHECK'
         WHEN 'x' THEN 'EXCLUDE'
         ELSE con.contype::text
       END AS constraint_type,
       pg_get_constraintdef(con.oid, true) AS definition,
       con.convalidated AS validated
FROM pg_constraint AS con
JOIN pg_class AS t ON t.oid = con.conrelid
JOIN pg_namespace AS n ON n.oid = t.relnamespace
WHERE n.nspname = 'mafiaman'
  AND t.relname IN (
    'users', 'auth_sessions', 'profiles', 'rooms', 'room_settings',
    'room_players', 'player_roles', 'votes', 'legacy_votes', 'messages',
    'game_state', 'ability_history', 'official_moderators'
  )
ORDER BY t.relname, con.contype, con.conname;

-- 3. Indexes, including partial and unique indexes.
SELECT tablename, indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'mafiaman'
  AND tablename IN (
    'users', 'auth_sessions', 'profiles', 'rooms', 'room_settings',
    'room_players', 'player_roles', 'votes', 'legacy_votes', 'messages',
    'game_state', 'ability_history', 'official_moderators'
  )
ORDER BY tablename, indexname;

-- 4. Application-role table privileges and row-level security flags.
SELECT n.nspname AS schema_name, c.relname AS table_name,
       c.relrowsecurity AS rls_enabled,
       c.relforcerowsecurity AS rls_forced,
       has_table_privilege('mafiaman_app', c.oid, 'SELECT') AS can_select,
       has_table_privilege('mafiaman_app', c.oid, 'INSERT') AS can_insert,
       has_table_privilege('mafiaman_app', c.oid, 'UPDATE') AS can_update,
       has_table_privilege('mafiaman_app', c.oid, 'DELETE') AS can_delete
FROM pg_class AS c
JOIN pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'mafiaman'
  AND c.relkind IN ('r', 'p')
  AND c.relname IN (
    'users', 'auth_sessions', 'profiles', 'rooms', 'room_settings',
    'room_players', 'player_roles', 'votes', 'legacy_votes', 'messages',
    'game_state', 'ability_history', 'official_moderators'
  )
ORDER BY c.relname;

-- 5. RLS policies, if any.
SELECT schemaname, tablename, policyname, permissive, roles,
       cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'mafiaman'
ORDER BY tablename, policyname;

-- 6. Secure helper functions: signatures, SECURITY DEFINER and app-role EXECUTE.
SELECT n.nspname AS schema_name, p.proname AS function_name,
       pg_get_function_identity_arguments(p.oid) AS arguments,
       pg_get_function_result(p.oid) AS result_type,
       p.prosecdef AS security_definer,
       has_function_privilege('mafiaman_app', p.oid, 'EXECUTE') AS app_can_execute
FROM pg_proc AS p
JOIN pg_namespace AS n ON n.oid = p.pronamespace
WHERE n.nspname = 'mafiaman_secure'
  AND p.proname IN (
    'authenticate_player_and_touch',
    'assert_owner',
    'list_official_moderators',
    'add_official_moderator',
    'deactivate_official_moderator'
  )
ORDER BY p.proname, arguments;

-- 7. Schema-level access for the application role.
SELECT has_schema_privilege('mafiaman_app', 'mafiaman', 'USAGE') AS app_schema_usage,
       has_schema_privilege('mafiaman_app', 'mafiaman', 'CREATE') AS app_schema_create,
       has_schema_privilege('mafiaman_app', 'mafiaman_secure', 'USAGE') AS secure_schema_usage;

ROLLBACK;
