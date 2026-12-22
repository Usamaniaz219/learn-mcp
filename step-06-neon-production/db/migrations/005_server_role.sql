-- 005: THE SERVER'S OWN DATABASE ROLE (step 6).
--
-- Until now the Worker connected as neondb_owner, the role that owns every
-- table and can change or drop them. From step 6 the Worker connects as
-- stockroom_app, which can only read and write sales rows.
--
-- Why in SQL and not in the Neon website: a role made in the website (or the
-- Neon API) joins neon_superuser and gets BYPASSRLS, which would skip every
-- row-level security policy we add in migration 006. A role made here gets
-- exactly the attributes written below, and test/role.test.ts checks them.
--
-- No password here: this file is committed. You set the password yourself
-- with `npm run db:role-password` (scripts/role-password.ts), and it is shown
-- only in your own terminal.
--
-- A role belongs to the whole database server, not to one schema, so it
-- survives the test branch being wiped. Hence "create it only if missing".
do $$
begin
  if not exists (select from pg_roles where rolname = 'stockroom_app') then
    -- Every attribute spelled out: not a superuser, can't make databases or
    -- roles, can't skip row-level security, and doesn't pick up rights from
    -- any role it might be granted.
    create role stockroom_app login nosuperuser nocreatedb nocreaterole
      nobypassrls noinherit noreplication;
  end if;
end
$$;

-- The attributes a non-superuser owner may set, set again on every run, so a
-- role that was changed by hand is put back. (Only a superuser may change
-- SUPERUSER, REPLICATION or BYPASSRLS, so those are set once, above, and
-- test/role.test.ts checks them on every test run.)
alter role stockroom_app nocreatedb nocreaterole noinherit;

-- The sales tables: read and write rows, nothing more. No TRUNCATE (it empties
-- a table and ignores row-level security), no REFERENCES, no TRIGGER, and no
-- right to create, change or drop tables.
grant usage on schema public to stockroom_app;
revoke create on schema public from stockroom_app;
grant select, insert, update, delete
   on categories, customers, products, orders, order_items
   to stockroom_app;

-- The step 5 sample sheet and its 1NF/2NF steps, read by compare_designs and
-- describe_schema. Read only: they hold only the shared demo data.
grant usage on schema staging to stockroom_app;
grant select on all tables in schema staging to stockroom_app;

-- schema_migrations is the migration runner's bookkeeping: the server only
-- reads it (db.test.ts checks it exists), never writes it.
grant select on schema_migrations to stockroom_app;
