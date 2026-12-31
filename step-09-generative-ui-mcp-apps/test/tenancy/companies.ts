// Three made-up companies for the cross-tenant suite:
//
//   small      shared tier     the attacker in most tests
//   neighbour  shared tier     lives in the SAME database as small
//   retailer   enterprise      lives in its own database
//
// Each holds secrets that appear nowhere else, so any leak is easy to spot.
import { env } from "cloudflare:workers";
import { seedCompany } from "../../scripts/seed-lib";
import { TEST_MODEL, testEmbedder, toVector } from "../../src/embed";
import type { DatabaseName, Tier } from "../../src/tenant-databases";
import { decodePayload, signUpAndGetToken } from "../auth-helpers";
import { callTool } from "../mcp-client";
import { asOwner, asRetailerOwner } from "../owner-db";

export interface Company {
  label: string;
  token: string; // its admin's access token
  orgId: string;
  userId: string;
  adminEmail: string;
  customer: string;
  customerEmail: string;
  product: string;
  policy: string; // a word in its one policy rule
  productText: string; // the description of that product
  orderId: number;
  threshold: number;
  tenant: { orgId: string; tier: Tier; database: DatabaseName };
  asOwner: typeof asOwner;
  // Matches anything only this company should ever see.
  secrets: RegExp;
}

async function makeCompany(label: string, n: number, enterprise: boolean): Promise<Company> {
  const adminEmail = `admin@${label}.test`;
  const token = await signUpAndGetToken(adminEmail, `Boss-${label}`);
  const { org, sub } = decodePayload(token) as { org: string; sub: string };
  if (enterprise) {
    await env.AUTH_DB.prepare(`update "tenants" set "tier" = 'enterprise', "db_binding" = 'HYPERDRIVE_RETAILER' where "org_id" = ?`).bind(org).run();
  }
  const company = {
    label,
    token,
    orgId: org,
    userId: sub,
    adminEmail,
    customer: `Secret-Customer-${label}`,
    customerEmail: `secret-customer@${label}.test`,
    product: `Secret-Product-${label}`,
    policy: `Secret-Policy-${label}`,
    productText: `Secret-Description-${label}: a soft cover for a cushion.`,
    orderId: 900_000 + n,
    threshold: 777_000 + n,
    tenant: enterprise
      ? ({ orgId: org, tier: "enterprise", database: "HYPERDRIVE_RETAILER" } as const)
      : ({ orgId: org, tier: "shared", database: "HYPERDRIVE" } as const),
    asOwner: enterprise ? asRetailerOwner : asOwner,
  };
  const policyRule = `${company.policy}: staff may give a discount of up to ${n} rupees.`;
  const [ruleNumbers, productNumbers] = await testEmbedder.embed([policyRule, company.productText]);
  await company.asOwner(async (db) => {
    await seedCompany(db, org);
    await db.query("begin");
    await db.query("select set_config('app.tenant_id', $1, true)", [org]);
    await db.query("update customers set name = $2, email = $3 where org_id = $1 and customer_id = 1", [org, company.customer, company.customerEmail]);
    await db.query("update products set name = $2 where org_id = $1 and product_id = 1", [org, company.product]);
    await db.query("update products set description = $2, description_embedding = $3::vector, embedding_model = $4 where org_id = $1 and product_id = 1", [
      org, company.productText, toVector(productNumbers!), TEST_MODEL,
    ]);
    await db.query("insert into orders (org_id, order_id, customer_id, ordered_at) values ($1, $2, 1, '2026-12-01')", [org, company.orderId]);
    await db.query("insert into order_items (org_id, order_id, product_id, quantity, unit_price) values ($1, $2, 1, 1, 1000)", [org, company.orderId]);
    // One policy rule only this company has (migration 008).
    await db.query("insert into policy_documents (org_id, document_id, title, updated_by) values ($1, 'discounts', 'Discounts', 'test')", [org]);
    await db.query(
      `insert into policy_passages (org_id, document_id, line, content, embedding, embedding_model)
       values ($1, 'discounts', 1, $2, $3::vector, $4)`,
      [org, policyRule, toVector(ruleNumbers!), TEST_MODEL],
    );
    await db.query("commit");
  });
  // Its settings, saved and then read once, so a quick copy sits in KV too.
  await callTool(token, "update_company_settings", { sales_threshold: company.threshold });
  await callTool(token, "get_company_settings", {});

  const words = [org, sub, `Boss-${label}`, adminEmail, company.customer, company.customerEmail, company.product, company.policy, `Secret-Description-${label}`, company.orderId, company.threshold];
  const secrets = new RegExp(words.map((w) => `\\b${String(w).replace(/[.]/g, "\\.")}\\b`).join("|"), "i");
  return { ...company, secrets };
}

export async function makeCompanies() {
  return {
    small: await makeCompany("small", 101, false),
    neighbour: await makeCompany("neighbour", 202, false),
    retailer: await makeCompany("retailer", 303, true),
  };
}

// Everything a company owns, read behind the server's back. Taken before and
// after the attacks: it must not change by a single row.
export async function belongings(c: Company) {
  const rows = await c.asOwner(async (db) => {
    const all: Record<string, unknown> = {};
    for (const table of ["categories", "customers", "products", "orders", "order_items", "company_settings", "policy_documents", "policy_passages"]) {
      all[table] = (await db.query(`select coalesce(json_agg(t order by t::text), '[]')::text as rows from ${table} t where org_id = $1`, [c.orgId])).rows[0].rows;
    }
    return all;
  });
  const inD1 = async (table: string, column: string) =>
    (await env.AUTH_DB.prepare(`select * from "${table}" where "${column}" = ? order by 1`).bind(c.orgId).all()).results;
  return {
    ...rows,
    members: await inD1("member", "organizationId"),
    invitations: await inD1("invitation", "organizationId"),
    tenants: await inD1("tenants", "org_id"),
    quickCopy: await env.SETTINGS_CACHE.get(`org:${c.orgId}:settings`),
  };
}
