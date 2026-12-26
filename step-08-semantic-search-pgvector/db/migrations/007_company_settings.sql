-- 007: EACH COMPANY'S OWN SETTINGS (step 7, book lesson 19.11).
--
-- One row per company, instead of one copy of the code per company. A company
-- with no row uses the defaults below. The same row-level security as the
-- sales tables (migration 006): a query sees and writes only the row of the
-- company set for the current transaction.
create table company_settings (
  org_id                  text        primary key,
  -- A three-letter currency code, such as PKR.
  currency                text        not null default 'PKR' check (currency ~ '^[A-Z]{3}$'),
  -- The month the company's business year starts in: 1 = January, 7 = July.
  fiscal_year_start_month smallint    not null default 1 check (fiscal_year_start_month between 1 and 12),
  -- The monthly sales level the company watches. Empty = none chosen.
  sales_threshold         numeric(14,2) check (sales_threshold >= 0),
  updated_at              timestamptz not null default now(),
  -- Which signed-in user changed it last (their id, not their name).
  updated_by              text        not null
);

alter table company_settings enable row level security;
alter table company_settings force row level security;
create policy tenant_isolation on company_settings
  for all
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- The server reads, adds and changes settings. It never deletes them.
grant select, insert, update on company_settings to stockroom_app;
do $$
begin
  execute format('revoke truncate on company_settings from public, stockroom_app, %I', current_user);
end
$$;
