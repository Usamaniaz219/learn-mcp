// POLICY DOCUMENTS: how one is split into passages, and how it is saved
// (step 8, book lessons 19.13 and 19.15). Used by `npm run embed` now, and by
// the admin tool that adds a document.
import type { Client } from "pg";
import { toVector } from "./embed.ts";

// One rule on one line: small enough that a search result is a rule you can
// cite, and never a mix of three rules.
export interface Passage {
  line: number; // the line in the document, counted from 1
  content: string;
}

export interface PolicyDocument {
  id: string; // such as "credit-terms"
  title: string;
  passages: Passage[];
}

// The same limits as the CHECKs in migration 008, plus two size limits, so one
// document can't fill the database or run up a bill for the model.
export const MAX_DOCUMENT_LENGTH = 20_000;
export const MAX_PASSAGES = 100;
export const MAX_PASSAGE_LENGTH = 1000;

// A problem with the document that its author can fix.
export class PolicyProblem extends Error {}

// Every line with text is one passage. The line number is the real one in the
// document, so a person can open it and look. A list number or bullet in front
// ("3. ", "- ") is left out of the text, and a "# Heading" isn't a rule.
export function splitPolicy(text: string): Passage[] {
  if (text.length > MAX_DOCUMENT_LENGTH) {
    throw new PolicyProblem(
      `The document is too large: ${text.length} characters, and the limit is ${MAX_DOCUMENT_LENGTH}. Split it into smaller documents, one subject each.`,
    );
  }
  const passages = text
    .split(/\r\n|\n|\r/)
    .map((raw, i) => ({ line: i + 1, content: raw.trim().replace(/^(?:\d+[.)]|[-*•])\s+/, "").trim() }))
    .filter((p) => p.content && !/^#{1,6}(\s|$)/.test(p.content));
  if (passages.length === 0) throw new PolicyProblem("The document has no rules. Write each rule on its own line.");
  if (passages.length > MAX_PASSAGES) {
    throw new PolicyProblem(`The document has ${passages.length} rules, and the limit is ${MAX_PASSAGES}. Split it into smaller documents.`);
  }
  const long = passages.find((p) => p.content.length > MAX_PASSAGE_LENGTH);
  if (long) throw new PolicyProblem(`Line ${long.line} is longer than ${MAX_PASSAGE_LENGTH} characters. Write one short rule per line.`);
  return passages;
}

// "credit-terms" -> "Credit terms"
export const titleFrom = (id: string): string => (id.charAt(0).toUpperCase() + id.slice(1)).replaceAll("-", " ");

const SAVE_DOCUMENT_SQL = `
  insert into policy_documents as d (org_id, document_id, title, updated_by)
  values ($1, $2, $3, $4)
  on conflict (org_id, document_id) do update
     set title = excluded.title, updated_at = now(), updated_by = excluded.updated_by
   where d.org_id = $1`;
const DELETE_PASSAGES_SQL = "delete from policy_passages where org_id = $1 and document_id = $2";
const INSERT_PASSAGES_SQL = `
  insert into policy_passages (org_id, document_id, line, content, embedding, embedding_model)
  select $1, $2, p.line, p.content, p.embedding::vector, $6
    from unnest($3::int[], $4::text[], $5::text[]) as p (line, content, embedding)`;

// Saves a document and its passages, replacing its previous version. The
// caller has already opened a transaction with the company set, so readers see
// the whole old version or the whole new one, never half of each. Returns how
// many passages the old version had: 0 means the document is new.
export async function replaceDocument(
  db: Client,
  orgId: string,
  document: PolicyDocument,
  embeddings: { model: string; vectors: number[][] },
  updatedBy: string,
): Promise<number> {
  const { id, title, passages } = document;
  if (embeddings.vectors.length !== passages.length) throw new Error("Every passage needs its own embedding.");
  await db.query(SAVE_DOCUMENT_SQL, [orgId, id, title, updatedBy]);
  // That row is now locked until the transaction ends, so two people saving the
  // same document at once take turns, and the last one wins completely.
  const old = await db.query(DELETE_PASSAGES_SQL, [orgId, id]);
  await db.query(INSERT_PASSAGES_SQL, [
    orgId,
    id,
    passages.map((p) => p.line),
    passages.map((p) => p.content),
    embeddings.vectors.map(toVector),
    embeddings.model,
  ]);
  return old.rowCount ?? 0;
}
