// npm run eval:retrieval         -> the exam: 12 policy questions, pass or fail
// npm run eval:retrieval extras  -> also products by meaning, and product
//                                   codes by meaning, by words and by both
//
// Uses bge-m3 on Workers AI and the dev branch (DATABASE_URL), like npm run
// embed. EMBEDDINGS=test uses the test embedder: that is what GitHub runs after
// every push (.github/workflows/step-08.yml). Nothing it writes is kept.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { testEmbedder } from "../src/embed.ts";
import { readPolicies, remoteEmbedder } from "./embed-lib.ts";
import { askProducts, askQuestions, isRight, merge, score, thresholdRoom, thresholdsOf, type Question } from "./eval-lib.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { pass_mark, questions } = JSON.parse(readFileSync(join(ROOT, "evals", "retrieval.json"), "utf8")) as {
  pass_mark: { found: number; abstained: number };
  questions: Question[];
};

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}
const { DATABASE_URL, EMBEDDINGS, WORKERS_AI_ACCOUNT_ID, WORKERS_AI_API_TOKEN } = process.env;
if (!DATABASE_URL) stop("DATABASE_URL is not set. Add it to .dev.vars (see .dev.vars.example).");
if (EMBEDDINGS !== "test" && !(WORKERS_AI_ACCOUNT_ID && WORKERS_AI_API_TOKEN)) {
  stop("Add WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN to .dev.vars first (see .dev.vars.example).");
}
const embedder = EMBEDDINGS === "test" ? testEmbedder : remoteEmbedder(WORKERS_AI_ACCOUNT_ID!, WORKERS_AI_API_TOKEN!);
const two = (n: number) => n.toFixed(2);

const db = new pg.Client({ connectionString: DATABASE_URL });
db.on("error", (err) => console.error("Postgres connection error:", err.message));
try {
  await db.connect();
  const threshold = thresholdsOf(embedder);
  console.log(`Model ${embedder.model}, policy threshold ${two(threshold.policy)}\n`);

  const companies = [...new Set(questions.map((q) => q.company))];
  const policies = Object.fromEntries(
    await Promise.all(companies.map(async (c) => [c, await readPolicies(join(ROOT, "policies", c))] as const)),
  );
  const answers = await askQuestions(db, embedder, policies, questions);
  for (const a of answers) {
    const expected = a.expect === "abstain" ? "abstain" : `${a.expect.document} ${a.expect.line}`;
    console.log(`${isRight(a, threshold.policy) ? "PASS" : "FAIL"}  ${a.company}: ${a.question}`);
    console.log(`      expected ${expected}; nearest: ${a.nearest.map((h) => `${h.document} ${h.line} (${two(h.similarity)})`).join(", ")}`);
  }

  // The same answers, marked at other thresholds: this is how to choose one.
  console.log("\nThreshold  found in top three  abstained");
  for (let t = 0.3; t < 0.725; t += 0.05) {
    const { found, abstained } = score(answers, t);
    console.log(`   ${two(t)}         ${found.right} of ${found.of}`.padEnd(32) + `${abstained.right} of ${abstained.of}`);
  }
  const { above, below } = thresholdRoom(answers);
  console.log(
    above < below
      ? `Every question passes with a threshold between ${two(above)} and ${two(below)}. The middle is ${two((above + below) / 2)}.`
      : `No threshold passes every question: an uncovered one scores ${two(above)}, and an expected rule only ${two(below)}.`,
  );

  if (process.argv.includes("extras")) await extras(threshold.product);

  const { found, abstained } = score(answers, threshold.policy);
  const passed = found.right >= pass_mark.found && abstained.right >= pass_mark.abstained;
  console.log(
    `\n${passed ? "PASSED" : "FAILED"}: found ${found.right} of ${found.of} (needs ${pass_mark.found}), abstained ${abstained.right} of ${abstained.of} (needs ${pass_mark.abstained}).`,
  );
  if (!passed) process.exitCode = 1;
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await db.end().catch(() => {});
}

// Not part of the mark: measurements for two decisions.
async function extras(threshold: number) {
  // 1. The product threshold.
  console.log(`\nProducts by meaning (threshold ${two(threshold)}). The last two are not in the catalog:`);
  const needs = ["something to keep water cold", "a gift for someone who writes a diary", "a warm cover for winter nights", "a tractor engine", "a phone charger"];
  for (const { need, byMeaning } of await askProducts(db, embedder, needs)) {
    console.log(`  ${need}: ${byMeaning.slice(0, 3).map((p) => `${p.name} (${two(p.similarity)})`).join(", ")}`);
  }

  // 2. Is search by words worth adding for product codes? The catalog has no
  // codes, so each product gets a made-up one for this test only.
  const codes: Record<string, string> = {
    "Copper tray": "SKU-4471-B", "Clay mug": "SKU-4471-C", "Steel water bottle": "SKU-4417-B", "Wall mirror": "SKU-4714-B",
    "Spice jar set": "SKU-7441-B", "Khaddar throw": "SKU-4471-D", "Leather notebook": "SKU-1447-B", "Onyx coaster set": "SKU-4741-C",
  };
  const asked = [["SKU-4471-B", "Copper tray"], ["What does SKU-4417-B cost?", "Steel water bottle"], ["Do we sell SKU-4471-C?", "Clay mug"]] as const;
  const place = (list: string[], name: string) => (list.includes(name) ? `place ${list.indexOf(name) + 1}` : "not found");
  console.log("\nProduct codes: where the right product comes (place 1 is best):");
  const results = await askProducts(db, embedder, asked.map(([q]) => q), (name, text) => (codes[name] ? `${text} Code ${codes[name]}.` : text));
  results.forEach(({ need, byMeaning, byWords }, i) => {
    const right = asked[i]![1];
    const names = (list: { name: string }[]) => list.map((p) => p.name);
    console.log(`  ${need} -> by meaning: ${place(names(byMeaning), right)}; by words: ${place(names(byWords), right)}; both merged: ${place(merge(byMeaning, byWords), right)}`);
  });
}
