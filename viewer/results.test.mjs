import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { render, readSnapshot } from "./build.mjs";
const read = (name) =>
  readFileSync(new URL("../results/" + name, import.meta.url), "utf8");
const html = read("trajectories.html");
const runs = readSnapshot(html);
test("published trajectories match the eight recorded runs and four pairs", () => {
  const rows = read("runs.csv").trim().split("\n");
  const head = rows.shift().split(",");
  const pairs = new Map();
  assert.equal(rows.length, 8);
  assert.equal(runs.length, 8);
  for (const line of rows) {
    const values = line.split(",");
    const row = Object.fromEntries(head.map((k, i) => [k, values[i]]));
    const r = runs.find((x) => x.id === row.run);
    assert.equal(r.manifest.model, row.model);
    assert.equal(r.arm, row.arm);
    assert.equal(r.calls.length, +row.calls);
    assert.equal(
      r.calls.reduce((n, c) => n + c.usage.output, 0),
      +row.output_tokens,
    );
    assert.equal(r.result.score, row.matches ? +row.matches : null);
    assert.equal(r.result.total, 10);
    assert.equal(r.result.stopReason, row.stop);
    assert.equal(
      r.steps.filter((s) => !s.call).length,
      row.stop === "window" ? 1 : 0,
    );
    assert.deepEqual(
      r.steps.filter((s) => s.call).map((s) => s.call),
      r.calls
        .filter(
          (c) =>
            !(
              typeof c.content[0] === "string" &&
              c.content[0].startsWith("## Goal")
            ),
        )
        .map((c) => c.calls),
    );
    const key = JSON.stringify([r.model, r.manifest.hash, r.manifest.indices]);
    pairs.set(key, [...(pairs.get(key) ?? []), r.arm]);
  }
  assert.equal(pairs.size, 4);
  for (const arms of pairs.values())
    assert.deepEqual(arms.sort(), ["agent", "pi"]);
});
test("offline viewer matches its source and contains the benchmark notice", () => {
  const out = join(
    mkdtempSync(join(tmpdir(), "cmb-published-")),
    "viewer.html",
  );
  render(runs, out);
  assert.equal(
    readFileSync(out, "utf8") === html,
    true,
    "Refresh the bundled viewer after changing its source",
  );
  assert.ok(html.includes(read("MemoryAgentBench-LICENSE.txt")));
  assert.doesNotMatch(
    JSON.stringify(runs),
    /auth\.json|\/Users\/|\/home\/|toolu_|call_[0-9a-f]{24}|Bearer |sk-[\w-]{20}|PRIVATE KEY/,
  );
});
