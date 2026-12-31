// EACH COMPANY'S SETTINGS: currency, start of the business year, and the sales
// level it watches (step 7, book lesson 19.11).
//
// The real copy is one row in the company's own database (migration 007),
// behind row-level security. Workers KV holds a quick copy, so most reads
// don't open a database connection. The KV key starts with the company
// (tenantKey), so two companies can never share a copy.
//
// The quick copy can be a little old: KV may take 60 seconds or more to show a
// change everywhere. That is fine for a currency, so settings may be cached.
// Membership, role and tier are not (src/tenant.ts reads them every time).
import { z } from "zod";
import { forTenant, type DbEnv } from "./db";
import { tenantKey, type TenantContext } from "./tenant";

export const settingsSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  fiscal_year_start_month: z.number().int().min(1).max(12),
  sales_threshold: z.number().nullable(),
});
export type Settings = z.infer<typeof settingsSchema>;

// Only the fields to change. sales_threshold: null means "none".
export type SettingsChange = Partial<Settings>;

const DEFAULTS: Settings = { currency: "PKR", fiscal_year_start_month: 1, sales_threshold: null };

// If clearing the copy ever fails, or a slow reader puts an old copy back just
// after a change, the old copy still disappears by itself after 5 minutes.
const COPY_SECONDS = 300;

type SettingsEnv = DbEnv & Pick<Env, "SETTINGS_CACHE">;

const COLUMNS = "currency, fiscal_year_start_month, sales_threshold::float8 as sales_threshold";
const READ_SQL = `select ${COLUMNS} from company_settings where org_id = $1`;

//   $1 org   $2 currency   $3 start month   $4 threshold
//   $5 is there a new threshold?   $6 who changed it
// null in $2 or $3 means "leave it as it is". The threshold itself may be
// null, so $5 says whether to change it.
const SAVE_SQL = `
  insert into company_settings as s (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by)
  values ($1, coalesce($2::text, '${DEFAULTS.currency}'), coalesce($3::int, ${DEFAULTS.fiscal_year_start_month}), $4::numeric, $6)
  on conflict (org_id) do update
     set currency                = coalesce($2::text, s.currency),
         fiscal_year_start_month = coalesce($3::int, s.fiscal_year_start_month),
         sales_threshold         = case when $5::boolean then $4::numeric else s.sales_threshold end,
         updated_at              = now(),
         updated_by              = $6
   where s.org_id = $1
  returning ${COLUMNS}`;

export async function readSettings(env: SettingsEnv, tenant: TenantContext): Promise<Settings> {
  const key = tenantKey(tenant, "settings");
  // A copy in an unexpected shape (from an older version, say) is ignored.
  // The quick copy is only a convenience: if KV fails, ask the database.
  const copy = settingsSchema.safeParse(await env.SETTINGS_CACHE.get(key, "json").catch(() => null));
  if (copy.success) return copy.data;

  const row = await forTenant(env, tenant, async (db) => (await db.query<Settings>(READ_SQL, [tenant.orgId])).rows[0]);
  const settings = row ?? DEFAULTS;
  await env.SETTINGS_CACHE.put(key, JSON.stringify(settings), { expirationTtl: COPY_SECONDS }).catch(logCacheError);
  return settings;
}

// The caller must already have checked that this user is an admin.
export async function saveSettings(env: SettingsEnv, tenant: TenantContext, change: SettingsChange): Promise<Settings> {
  const saved = await forTenant(env, tenant, async (db) =>
    (await db.query<Settings>(SAVE_SQL, [
      tenant.orgId,
      change.currency ?? null,
      change.fiscal_year_start_month ?? null,
      change.sales_threshold ?? null,
      change.sales_threshold !== undefined,
      tenant.userId,
    ])).rows[0]!,
  );
  // Only after the database has saved it, or a reader could put the old
  // settings straight back.
  await env.SETTINGS_CACHE.delete(tenantKey(tenant, "settings")).catch(logCacheError);
  return saved;
}

const logCacheError = (err: Error) => console.error("settings cache error:", err.message);
