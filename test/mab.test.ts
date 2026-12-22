import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fixture, gradeMab, normalize, tokenCount } from "../src/mab.ts";
test("normalized substring accepts aliases and exposes overmatches", () => {
  assert.equal(normalize("The U.S.A., an Apple!"), "usa apple");
  const result = gradeMab(
    [["United States", "USA"], ["York"], ["Tokyo"], ["Laos"]],
    { 1: "the U.S.A.", 2: "New York", 3: "", 4: 17 },
  );
  assert.deepEqual([result.answered, result.score, result.exact], [2, 2, 1]);
  assert.equal(gradeMab([["answer"]], null).score, 0);
});
test(
  "pinned 32k row retains numbered facts and hides questions until query",
  { skip: !existsSync("runs/mab/conflict.parquet") },
  async () => {
    const { batches, packets, answers, questions } = await fixture();
    assert.equal(packets.length, 10);
    assert.deepEqual(
      batches
        .join("")
        .trim()
        .split("\n")
        .slice(1)
        .map((x) => Number(x.split(".")[0])),
      Array.from({ length: 2310 }, (_, i) => i),
    );
    for (const b of batches) assert.ok(tokenCount(b) < 4096);
    for (const q of questions) {
      assert.ok(packets.at(-1)!.includes(q));
      assert.ok(!packets.slice(0, -1).join("").includes(q));
    }
    const key = Object.fromEntries(answers.map((a, i) => [i + 1, a[0]]));
    assert.equal(gradeMab(answers, key).score, 100);
  },
);
test(
  "short protocol preserves evidence and selects every tenth question",
  { skip: !existsSync("runs/mab/conflict.parquet") },
  async () => {
    const full = await fixture(),
      short = await fixture(true);
    assert.deepEqual(short.batches, full.batches);
    assert.deepEqual(short.indices, [0, 10, 20, 30, 40, 50, 60, 70, 80, 90]);
    assert.deepEqual(
      short.questions,
      short.indices.map((i) => full.questions[i]),
    );
    assert.deepEqual(
      short.answers,
      short.indices.map((i) => full.answers[i]),
    );
  },
);
