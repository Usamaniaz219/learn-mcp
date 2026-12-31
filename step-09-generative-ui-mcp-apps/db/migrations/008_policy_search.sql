-- 008: POLICY DOCUMENTS, AND SEARCH BY MEANING (step 8, book lessons 19.13 to 19.16).
--
-- An "embedding" is a list of 1,024 numbers that an AI model (bge-m3) makes
-- from a text. Texts with a similar meaning get similar numbers, so "PO" is
-- close to "purchase order". Postgres can store and compare such lists once
-- the pgvector extension (its name is just "vector") is switched on.
create extension if not exists vector;

-- One row per policy document of one company.
create table policy_documents (
  org_id      text        not null,
  -- A short name, such as credit-terms. The citation names the document.
  document_id text        not null check (document_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(document_id) <= 60),
  title       text        not null check (title <> '' and length(title) <= 120),
  updated_at  timestamptz not null default now(),
  -- Who loaded it last: a signed-in user's id, or the name of a script.
  updated_by  text        not null,
  primary key (org_id, document_id)
);

-- One row per PASSAGE: one rule, on one line of its document. Small pieces, so
-- an answer can say exactly where it comes from: document and line.
create table policy_passages (
  org_id          text         not null,
  document_id     text         not null,
  line            integer      not null check (line > 0),
  content         text         not null check (content <> '' and length(content) <= 1000),
  -- On the same row as org_id, so a search looks at one company's rows first
  -- and compares the numbers after. A list of any other length is refused.
  embedding       vector(1024) not null,
  -- Which model made the numbers. Numbers from two models can't be compared,
  -- so a search only reads rows made by the model it uses itself.
  embedding_model text         not null check (embedding_model <> ''),
  primary key (org_id, document_id, line),
  foreign key (org_id, document_id) references policy_documents
);

-- The same lock as on the sales tables (migration 006): a query sees and
-- writes only rows of the company set for the current transaction.
do $$
declare
  t text;
begin
  foreach t in array array['policy_documents', 'policy_passages'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format($p$
      create policy tenant_isolation on %I
        for all
        using      (org_id = current_setting('app.tenant_id', true))
        with check (org_id = current_setting('app.tenant_id', true))$p$, t);
    execute format('revoke truncate on %I from public, stockroom_app, %I', t, current_user);
  end loop;
end
$$;

-- Only what the server needs. A new version of a document updates its row and
-- swaps its passages: delete the old ones, insert the new ones.
grant select, insert, update on policy_documents to stockroom_app;
grant select, insert, delete on policy_passages  to stockroom_app;

-- ---- Products: a description to search by meaning --------------------------

-- All three may be empty: a product can exist before anyone describes it, and
-- its numbers are made later (npm run embed).
alter table products
  add column description           text check (description <> '' and length(description) <= 500),
  add column description_embedding vector(1024),
  add column embedding_model       text check (embedding_model <> ''),
  -- Numbers need a text they came from and a model that made them.
  add constraint products_embedding_complete check (
    (description_embedding is null) = (embedding_model is null)
    and (description_embedding is null or description is not null)
  );

-- One plain sentence for each sample product, in every company that has it.
--
-- This is the one statement here that must reach all companies at once, and
-- FORCE would hide their rows from the table's owner too. So FORCE is lifted
-- for this update only. Nobody can use the gap: the migration is one
-- transaction and ALTER TABLE keeps everyone else out of the table until it
-- ends. The Worker's role was never the owner, so it stays locked throughout.
alter table products no force row level security;

update products p
   set description = d.description
  from (values
    ('Ajrak cushion cover', 'A soft cotton cover for a sofa cushion, block-printed with the traditional Sindhi ajrak pattern in deep red and blue.'),
    ('Brass candle stand',  'A heavy brass holder for one candle that gives a dinner table or shelf a warm light.'),
    ('Clay mug',            'A handmade clay cup with a handle for drinking hot tea or coffee.'),
    ('Copper tray',         'A wide, hand-beaten copper tray for carrying and serving drinks and snacks to guests.'),
    ('Cotton table runner', 'A long strip of woven cotton that runs down the middle of a dining table to decorate and protect it.'),
    ('Khaddar throw',       'A thick handwoven khaddar blanket for keeping warm on the sofa or bed in winter.'),
    ('Leather notebook',    'A leather-covered book of blank pages for writing notes, plans or a diary.'),
    ('Onyx coaster set',    'A set of polished onyx stone coasters that protect a table from wet or hot cups.'),
    ('Spice jar set',       'A set of small jars with tight lids for storing spices and keeping them fresh in the kitchen.'),
    ('Steel water bottle',  'A reusable steel bottle that keeps water cold for hours at work, school or while travelling.'),
    ('Wall mirror',         'A framed mirror to hang on a wall, for checking how you look and making a room feel brighter.'),
    ('Wooden pen stand',    'A carved wooden holder that keeps pens and pencils tidy on a desk.')
  ) as d (name, description)
 where p.name = d.name;

alter table products force row level security;
