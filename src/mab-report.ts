import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture, normalize } from "./mab.ts";
const dir = process.argv[2];
if (!dir) throw Error("Supply a benchmark run directory");
const read = (file: string) => readFileSync(join(dir, file), "utf8");
const records = (file: string) =>
  read("logs/" + file + ".jsonl")
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
const manifest = JSON.parse(read("manifest.json")),
  result = JSON.parse(read("result.json"));
const events = records("events"),
  responses = records("responses");
const lines = [
  "# FactConsolidation-MH 32k",
  "",
  `${manifest.model} · ${manifest.arm} · ${result.stage}/10 stages · ${result.stopReason}`,
  "",
  result.answered
    ? `Answered ${result.answered}/${result.total}. Normalized substring matches ${result.score}/${result.total}. Exact matches ${result.exact}/${result.total}.`
    : "No answers submitted. Accuracy is unavailable.",
  "",
  "## Context changes",
  "",
  "| Before projected request | Action | Detail |",
  "| --- | --- | --- |",
];
let count = 0,
  previous = new Map<string, number>();
for (const e of events) {
  if (e.kind === "request") {
    count++;
    const current = new Map<string, number>();
    for (const m of e.data.active) {
      const fact = JSON.stringify(m.content)?.match(/Batch (\d+)\/8/);
      if (m.role === "user" && fact) current.set(fact[1], 1);
    }
    previous = current;
  } else if (e.kind === "accepted") {
    const keep = new Set(
      e.data.map(
        (row: unknown) => JSON.stringify(row).match(/Batch (\d+)\/8/)?.[1],
      ),
    );
    const dropped = [...previous.keys()].filter((n) => !keep.has(n));
    lines.push(
      `| ${count + 1} | Transcript edit | ${e.data.length} rows, ${e.data.filter((x: { note?: string }) => x.note).length} notes. Removed batch markers: ${dropped.join(", ") || "none"} |`,
    );
  } else
    lines.push(
      `| ${count + 1} | ${e.kind} | ${e.data.reason ?? "See event log"} |`,
    );
}
const input = (r: any) =>
  r.usage.input + r.usage.cacheRead + r.usage.cacheWrite;
lines.push(
  "",
  "## Calls",
  "",
  "| Call | Stage | Outcome | Input | Output |",
  "| ---: | ---: | --- | ---: | ---: |",
);
for (const r of responses)
  lines.push(
    `| ${r.calls} | ${r.stage} | ${r.reason} | ${input(r)} | ${r.usage.output} |`,
  );
lines.push(
  "",
  `Peak input ${Math.max(...responses.map(input))}. Cumulative tokens ${result.totalTokens}.`,
  "",
  "## Agent files",
  "",
  ...readdirSync(join(dir, "work"))
    .filter((f) => !["current.txt", "transcript.json"].includes(f))
    .map((f) => "- " + f),
);
const task = await fixture(result.total === 10);
const saved = readdirSync(join(dir, "work"))
  .filter((f) => !["current.txt", "transcript.json"].includes(f))
  .map((f) => read("work/" + f));
const copies = task.batches
  .map((_, i) => (saved.includes(task.packets[i + 1]) ? i + 1 : 0))
  .filter(Boolean);
lines.push(
  "",
  "## Archive inspection",
  "",
  `Verbatim packet copies in separate files: ${copies.join(", ") || "none"}. This check does not detect transformed notes.`,
);
const history =
  events.filter((x) => x.kind === "request").at(-1)?.data.history ?? [];
const q = history.findLastIndex(
  (m: any) =>
    m.role === "user" &&
    JSON.stringify(m.content).includes("Save answers.json"),
);
if (q >= 0) {
  const outputs = history
    .slice(q + 1)
    .filter((m: any) => m.role === "toolResult")
    .map((m: any) =>
      normalize(m.content.map((block: any) => block.text ?? "").join(" ")),
    );
  const count = (n: number) =>
    task.answers.filter((labels) =>
      labels.some((label) =>
        outputs.slice(0, n).some((v: string) => v.includes(normalize(label))),
      ),
    ).length;
  lines.push(
    "",
    `The ${outputs.length} question-stage tool outputs contain normalized answer strings for ${count(outputs.length)} of ${task.answers.length} questions (${count(-1)} before the last output). This checks string presence only. Results can include distractors and the last output may never have reached the model.`,
  );
}
writeFileSync(join(dir, "timeline.md"), lines.join("\n") + "\n");
console.log(lines.slice(0, 5).join("\n"));
