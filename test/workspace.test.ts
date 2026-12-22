import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate, workspace } from "../src/workspace.ts";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("guest has no host globals, arbitrary imports or path traversal", async () => {
  assert.deepEqual(
    (await evaluate({}, "print(typeof process,typeof fetch,typeof require)"))
      .output,
    ["undefined undefined undefined"],
  );
  await assert.rejects(evaluate({}, 'import "node:fs"'));
  const dir = mkdtempSync(join(tmpdir(), "cmb-ws-"));
  const tool = workspace(dir);
  await assert.rejects(
    async () =>
      tool.execute(
        "x",
        { code: 'files["../outside"]="bad"' },
        undefined,
        undefined,
        {} as never,
      ),
    /Invalid file/,
  );
  assert.deepEqual(readdirSync(dir), []);
});
test("a saved helper can read the next packet through a local import", async () => {
  const { output } = await evaluate(
    {
      "save.mjs": "export function save(){ return files['current.txt'] }",
      "current.txt": "Batch 2",
    },
    'import {save} from "./save.mjs"; print(save())',
  );
  assert.deepEqual(output, ["Batch 2"]);
});
test("workspace records successive writes without duplicating input and transcript", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cmb-files-")),
    writes: unknown[] = [];
  const tool = workspace(dir, (...args) => writes.push(args));
  for (const code of [
    'files["notes"]="alpha";files["current.txt"]="data"',
    'files["notes"]="beta";files["transcript.json"]="[]"',
  ]) {
    await tool.execute("t", { code }, undefined, undefined, {} as never);
  }
  assert.deepEqual(writes, [
    ["notes", null, "alpha"],
    ["notes", "alpha", "beta"],
  ]);
});
