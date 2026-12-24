-- 0002: THE COMPANIES LIST (step 7). One row per company: what kind of customer
-- it is, and which database holds its sales.
--
-- It lives here in D1, beside the companies and members, because the server
-- must read it BEFORE it knows which Neon database to open. It holds no sales
-- data and no passwords: db_binding is only the NAME of a binding in
-- cloudflare.config.ts, such as HYPERDRIVE.
--
-- src/router.ts reads it on every request. A company with no row here is
-- refused; it is never sent to the shared database as a guess.
create table "tenants" (
  -- Deleting the company deletes its row, so it can't be used any more.
  "org_id"     text not null primary key references "organization" ("id") on delete cascade,
  "tier"       text not null check ("tier" in ('shared', 'enterprise')),
  "db_binding" text not null,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  -- A shared company is always in the shared database, and an enterprise
  -- company never is.
  check (("tier" = 'shared') = ("db_binding" = 'HYPERDRIVE'))
);

-- A dedicated database belongs to ONE company: a second can't be pointed at it.
create unique index "tenants_dedicated_uidx" on "tenants" ("db_binding") where "tier" = 'enterprise';

-- Companies made before this table existed all use the shared database.
insert into "tenants" ("org_id", "tier", "db_binding")
select "id", 'shared', 'HYPERDRIVE' from "organization";
