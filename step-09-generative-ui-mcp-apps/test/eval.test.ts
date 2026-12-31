// How the search's exam is marked (scripts/eval-lib.ts). The exam itself runs
// with `npm run eval:retrieval`.
import { describe, expect, it } from "vitest";
import exam from "../evals/retrieval.json";
import { isRight, merge, score, thresholdRoom, type Answer } from "../scripts/eval-lib";

const covered = (...nearest: Answer["nearest"]): Answer => ({ company: "c", question: "q", expect: { document: "returns", line: 2 }, nearest });
const uncovered = (...nearest: Answer["nearest"]): Answer => ({ company: "c", question: "q", expect: "abstain", nearest });
const hit = (document: string, line: number, similarity: number) => ({ document, line, similarity });

describe("marking an answer", () => {
  it("the expected rule must be returned, and above the threshold", () => {
    const answer = covered(hit("returns", 1, 0.8), hit("returns", 2, 0.6));
    expect(isRight(answer, 0.5)).toBe(true);
    expect(isRight(answer, 0.7)).toBe(false);
    expect(isRight(covered(hit("discounts", 2, 0.9)), 0.5)).toBe(false);
  });

  it("an uncovered question is right only when nothing comes back", () => {
    expect(isRight(uncovered(hit("returns", 2, 0.4)), 0.5)).toBe(true);
    expect(isRight(uncovered(hit("returns", 2, 0.6)), 0.5)).toBe(false);
  });

  it("counts both kinds, and shows where the threshold can sit", () => {
    const answers = [covered(hit("returns", 2, 0.6)), covered(hit("returns", 2, 0.7)), uncovered(hit("returns", 1, 0.4))];
    expect(score(answers, 0.65)).toEqual({ found: { right: 1, of: 2 }, abstained: { right: 1, of: 1 } });
    expect(thresholdRoom(answers)).toEqual({ above: 0.4, below: 0.6 });
    expect(thresholdRoom([...answers, covered(hit("discounts", 1, 0.9))]).below).toBe(0);
  });
});

it("merging: a product high in both lists comes first", () => {
  const list = (...names: string[]) => names.map((name) => ({ name }));
  expect(merge(list("tray", "mug", "bottle"), list("mug"))).toEqual(["mug", "tray", "bottle"]);
});

it("the exam has six questions for each company, one of them not covered, and must be passed in full", () => {
  for (const company of ["small-shop", "retailer"]) {
    const own = exam.questions.filter((q) => q.company === company);
    expect(own).toHaveLength(6);
    expect(own.filter((q) => q.expect === "abstain")).toHaveLength(1);
  }
  expect(exam.pass_mark).toEqual({ found: 10, abstained: 2 });
});
