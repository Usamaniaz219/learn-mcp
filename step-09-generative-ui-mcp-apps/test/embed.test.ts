// Text into numbers (src/embed.ts) and documents into passages
// (src/policies.ts). No network: the AI binding is replaced or never used.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { DIMENSIONS, EMBEDDING_MODEL, TEST_MODEL, embedderFor, testEmbedder } from "../src/embed";
import { MAX_PASSAGES, splitPolicy, titleFrom } from "../src/policies";

// An AI binding that answers with whatever the test gives it.
const fakeAi = (answer: (texts: string[]) => unknown) => {
  const calls: { model: string; texts: string[] }[] = [];
  const AI = {
    run: async (model: string, input: { text: string[] }) => {
      calls.push({ model, texts: input.text });
      return { data: answer(input.text) };
    },
  } as unknown as Env["AI"];
  return { calls, embedder: embedderFor({ AI, EMBEDDINGS: "workers-ai" }) };
};
const list = (n: number, value: unknown = 0.5) => new Array(n).fill(value);

// 1 = same meaning, 0 = nothing in common.
function similarity(a: number[], b: number[]) {
  const dot = (x: number[], y: number[]) => x.reduce((sum, n, i) => sum + n * y[i]!, 0);
  return dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b));
}

describe("the embedder", () => {
  it("in the tests, the server uses the test embedder, never Workers AI", () => {
    expect(embedderFor(env).model).toBe(TEST_MODEL);
  });

  it("otherwise it asks bge-m3, in batches, and keeps the order", async () => {
    const texts = Array.from({ length: 120 }, (_, i) => String(i));
    const { calls, embedder } = fakeAi((batch) => batch.map((t) => list(DIMENSIONS, Number(t))));
    const vectors = await embedder.embed(texts);
    expect(embedder.model).toBe(EMBEDDING_MODEL);
    expect(calls.map((c) => [c.model, c.texts.length])).toEqual([[EMBEDDING_MODEL, 50], [EMBEDDING_MODEL, 50], [EMBEDDING_MODEL, 20]]);
    expect(vectors.map((v) => v[0])).toEqual(texts.map(Number));
  });

  it.each([
    ["too few numbers", () => [list(768)], /exactly 1024 numbers, but this one has 768/],
    ["a missing list", () => [], /0 lists for 1 text/],
    ["no answer at all", () => undefined, /no lists for 1 text/],
    ["something that isn't a number", () => [list(DIMENSIONS, null)], /isn't a number/],
  ])("fails loudly on %s", async (_name, answer, message) => {
    await expect(fakeAi(answer).embedder.embed(["one"])).rejects.toThrow(message);
  });
});

describe("the test embedder", () => {
  it("gives the same numbers every time, and close ones for the same idea in other words", async () => {
    const [question, rule, other, again] = await testEmbedder.embed([
      "How much can I knock off without asking?",
      "Staff may give a discount without asking anyone.",
      "What is the capital of France?",
      "How much can I knock off without asking?",
    ]);
    expect(again).toEqual(question);
    expect(similarity(question!, rule!)).toBeGreaterThan(0.5);
    expect(similarity(question!, other!)).toBeLessThan(0.1);
  });
});

describe("splitting a document", () => {
  it("one passage per rule, with the real line number, without list marks or headings", () => {
    expect(splitPolicy("# Returns\r\n\r\n1. Opened items can't be returned.\r\n- 7 days for the rest.\n")).toEqual([
      { line: 3, content: "Opened items can't be returned." },
      { line: 4, content: "7 days for the rest." },
    ]);
  });

  it("refuses an empty document, too many rules and a rule that is too long", () => {
    expect(() => splitPolicy("# Only a title\n\n")).toThrow(/no rules/);
    expect(() => splitPolicy("A rule.\n".repeat(MAX_PASSAGES + 1))).toThrow(/limit is 100/);
    expect(() => splitPolicy(`Fine.\n${"x".repeat(1001)}`)).toThrow(/Line 2 is longer/);
  });

  it("makes a title from the document's name", () => {
    expect(titleFrom("credit-terms")).toBe("Credit terms");
  });
});
