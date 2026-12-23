-- 006: ROW-LEVEL SECURITY (step 6, book lessons 19.8 to 19.10).
--
-- Until now only our CODE kept companies apart (WHERE org_id = $1 in every
-- query). One forgotten WHERE would show one company another's orders. From
-- here the DATABASE keeps them apart too: on these five tables, every query
-- only ever sees, changes or writes rows of the company set for the current
-- transaction, whatever its SQL says.
--
-- The company is set by src/db.ts forTenant() at the start of each tool
-- call's transaction:  select set_config('app.tenant_id', <org>, true)
-- current_setting('app.tenant_id', true) reads it back. With no company set it
-- returns null (or '' once a transaction has set and cleared it), which
-- matches no org_id, so a query with no company sees NOTHING: it fails closed.
--
--   ENABLE  turns the policies on.
--   FORCE   applies them to the table's owner too (owners normally skip them),
--           so even the migration and seed scripts must set the company.
--           A role with BYPASSRLS (or a superuser) still skips them; that is
--           why stockroom_app is NOBYPASSRLS (migration 005).
--   USING       which existing rows a query may see, update or delete.
--   WITH CHECK  which new or changed rows it may write. Spelled out, the same
--               test as USING: a row for another company is refused.
-- The policy is for ALL commands and ALL roles (no "TO" clause), so no role
-- is left out by accident.
do $$
declare
  t text;
begin
  foreach t in array array['categories', 'customers', 'products', 'orders', 'order_items'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format($p$
      create policy tenant_isolation on %I
        for all
        using      (org_id = current_setting('app.tenant_id', true))
        with check (org_id = current_setting('app.tenant_id', true))$p$, t);
    -- TRUNCATE empties a whole table and ignores row-level security, so no
    -- role gets it, not even the owner (book 19.10).
    execute format('revoke truncate on %I from public, stockroom_app, %I', t, current_user);
  end loop;
end
$$;
