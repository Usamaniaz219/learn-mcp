# Migrations

Numbered SQL files, applied once and in order by `npm run db:migrate`
(scripts/migrate.ts). Each applied file is recorded in the
`schema_migrations` table, so it never runs twice.

- Name files `NNN_what_it_does.sql`, for example `001_flat_sales.sql`.
- Never edit a file that has already run anywhere. To change something,
  add a new numbered file.
