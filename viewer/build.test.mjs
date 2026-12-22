import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { build, loadRun } from "./build.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "cmb-view-")),
    dir = join(root, "mab-anthropic-pi-100");
  mkdirSync(join(dir, "logs"), { recursive: true });
  mkdirSync(join(dir, "work"));
  const write = (name, x) => writeFileSync(join(dir, name), JSON.stringify(x));
  write("manifest.json", { model: "claude-opus-5-6" });
  write("result.json", { arm: "pi", stage: 4, total: 10 });
  const input = {
    role: "user",
    content: [{ type: "text", text: "</script><script>bad()</script>" }],
  };
  const request = (request, active) => ({
    kind: "request",
    data: {
      request,
      active: [
        ...active,
        {
          role: "user",
          content:
            "[Request " +
            request +
            ", estimated input 900 tokens, window 16384]",
        },
      ],
    },
  });
  const events = [
    request(1, [input, input]),
    { kind: "compaction", data: { summary: "preserved" } },
    request(2, [{ role: "compactionSummary" }, input]),
  ];
  writeFileSync(
    join(dir, "logs/events.jsonl"),
    events.map((e) => JSON.stringify(e)).join("\n"),
  );
  writeFileSync(
    join(dir, "logs/responses.jsonl"),
    [1, 2, 3].map((calls) => JSON.stringify({ calls, stage: 0 })).join("\n"),
  );
  writeFileSync(join(dir, "work/packet.txt"), input.content[0].text);
  writeFileSync(join(root, "auth.json"), "never-include-this");
  writeFileSync(join(dir, "work/auth.json"), "never-include-this");
  return { dir, root };
}
test("matches duplicate occurrences, reattaches summaries and skips summary calls", () => {
  const r = loadRun(fixture().dir);
  assert.deepEqual(r.changes, [1]);
  assert.deepEqual(r.steps[1].removed, [1]);
  assert.deepEqual(r.steps[1].kept, [0]);
  assert.equal(r.steps[1].call, 3);
  assert.equal(r.messages[2].text, "preserved");
  assert.equal(r.messages[0].file, "packet.txt");
});
test("build escapes inline content and excludes credential files", () => {
  const { root } = fixture();
  build(root);
  const text = readFileSync(join(root, "trajectories.html"), "utf8");
  assert.ok(!text.includes("never-include-this"));
  assert.ok(!text.includes("<script>bad()"));
  assert.ok(text.includes("bad()"));
});

test("a blocked projection cannot claim the last truncated summary", () => {
  const { dir } = fixture();
  const path = join(dir, "logs/events.jsonl");
  const events = readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));
  events.at(-1).data.active.at(-1).content =
    "[Request 2, estimated input 17014 tokens, window 16384] Call 3/25.";
  writeFileSync(path, events.map((e) => JSON.stringify(e)).join("\n"));
  const r = loadRun(dir);
  assert.equal(r.steps.at(-1).call, undefined);
  assert.equal(r.calls.length, 3);
  assert.equal(r.model, "Claude Opus 5.6");
});
