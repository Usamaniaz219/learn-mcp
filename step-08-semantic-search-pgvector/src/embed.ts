// TEXT IN, NUMBERS OUT (step 8, book lessons 19.13 and field guide F4).
//
// An embedding is a list of 1,024 numbers that a model makes from a text, so
// that texts with a similar meaning get similar numbers.
//
// WHY THE QUESTION AND THE PASSAGES MUST USE THE SAME MODEL: each model has its
// own way of turning meaning into numbers, like one ruler in metres and one in
// feet. Numbers from two models can have the same length and still mean
// different things, so the "nearest" passage would be a random one. That is why
// every saved embedding carries its model's name, and a search reads only rows
// made by the model that also made the question's numbers.
//
// Three users share this file: the Worker (through the AI binding), the
// `npm run embed` script (through Cloudflare's web address, scripts/embed.ts)
// and the tests (the test embedder, which needs no network and no account).

export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const TEST_MODEL = "test-lexicon-v1";
export const DIMENSIONS = 1024;

// How many texts go to the model in one call.
const BATCH = 50;

export interface Embedder {
  // Saved beside every embedding, and compared before every search.
  readonly model: string;
  // One list of numbers per text, in the same order.
  embed(texts: string[]): Promise<number[][]>;
}

// Fails loudly on anything but one full list of real numbers per text. A
// short, missing or broken list would otherwise make searches quietly wrong.
export function checkVectors(vectors: unknown, expected: number): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== expected) {
    throw new Error(`The embeddings model returned ${Array.isArray(vectors) ? vectors.length : "no"} lists for ${expected} text(s).`);
  }
  for (const v of vectors) {
    if (!Array.isArray(v) || v.length !== DIMENSIONS) {
      throw new Error(`An embedding must have exactly ${DIMENSIONS} numbers, but this one has ${Array.isArray(v) ? v.length : "none"}.`);
    }
    if (!v.every((n) => typeof n === "number" && Number.isFinite(n))) throw new Error("An embedding holds something that isn't a number.");
  }
  return vectors as number[][];
}

// Wraps "ask the model for these texts" with the batching and the checks, so
// no way of reaching the model can skip them.
export function makeEmbedder(model: string, ask: (texts: string[]) => Promise<unknown>): Embedder {
  return {
    model,
    async embed(texts) {
      const all: number[][] = [];
      for (let i = 0; i < texts.length; i += BATCH) {
        const batch = texts.slice(i, i + BATCH);
        all.push(...checkVectors(await ask(batch), batch.length));
      }
      return all;
    },
  };
}

// The Worker's embedder. EMBEDDINGS comes from cloudflare.config.ts: "test"
// only while the tests run, "workers-ai" everywhere else.
export function embedderFor(env: Pick<Env, "AI"> & { EMBEDDINGS: string }): Embedder {
  if (env.EMBEDDINGS === "test") return testEmbedder;
  return makeEmbedder(EMBEDDING_MODEL, async (texts) => {
    const reply = (await env.AI.run(EMBEDDING_MODEL, { text: texts })) as { data?: unknown };
    return reply.data;
  });
}

// pgvector reads a list of numbers written as "[0.1,0.2,...]".
export const toVector = (numbers: number[]): string => JSON.stringify(numbers);

// ---- The test embedder -------------------------------------------------------
//
// NOT an AI model: a small fixed word list. Words in the same group count as
// the same idea, so "knock off" matches "discount". The same text always gives
// the same numbers, with no network. It proves the wiring (the right company,
// the citation, the threshold), never how good the real search is: only the
// question set with bge-m3 can show that.
const IDEAS: string[][] = [
  ["discount", "discounted", "discounts", "knock", "cheaper", "reduction", "off"],
  ["return", "returned", "returns", "back", "refund", "refunded", "refunds"],
  ["opened", "open", "unsealed"],
  ["unopened", "sealed"],
  ["day", "days", "long"],
  ["invoice", "invoices", "bill", "bills"],
  ["due", "deadline", "when"],
  ["credit", "later", "owe"],
  ["new", "first"],
  ["faulty", "damaged", "broken", "defective"],
  ["overdue", "late"],
  ["approval", "approve", "approved", "permission", "ask", "asking"],
  ["bottle", "flask"],
  ["cold", "cool", "chilled"],
  ["cup", "mug", "coffee", "tea"],
  ["warm", "blanket", "winter"],
  ["pen", "pens", "pencils"],
  ["write", "writing", "notes", "diary"],
];
const IDEA_OF = new Map(IDEAS.flatMap((words, idea) => words.map((w) => [w, idea] as const)));
// Little words that say nothing about the subject.
const IGNORED = new Set(
  "a an and any anyone are as at be before by can customer customers do does for from get has have how i if in is it item items its me more much must my no not of on or our people so some something than that the their them they this to up us use used we what which who will with without you your may only pay paid pays".split(" "),
);

function testNumbers(text: string): number[] {
  const numbers = new Array<number>(DIMENSIONS).fill(0);
  for (const word of text.toLowerCase().match(/[a-z]+|\d+/g) ?? []) {
    if (IGNORED.has(word)) continue;
    const idea = IDEA_OF.get(word);
    if (idea !== undefined) {
      numbers[idea] = 1;
      continue;
    }
    // Any other word gets a place of its own, worked out from its letters, and
    // counts for less than an idea.
    let hash = 0;
    for (const letter of word) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
    numbers[IDEAS.length + (hash % (DIMENSIONS - IDEAS.length - 1))] = 0.4;
  }
  // The last place is never empty: a list of only zeros points nowhere, and
  // its distance to anything can't be worked out.
  numbers[DIMENSIONS - 1] = 0.05;
  return numbers;
}

export const testEmbedder: Embedder = makeEmbedder(TEST_MODEL, async (texts) => texts.map(testNumbers));
