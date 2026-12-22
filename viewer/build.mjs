import {
  readFileSync,
  writeFileSync,
  readdirSync,
  existsSync,
  lstatSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const here = fileURLToPath(new URL(".", import.meta.url));
const read = (p) => readFileSync(p, "utf8");
const parse = (p) => JSON.parse(read(p));
const lines = (p) =>
  read(p)
    .split("\n")
    .filter(Boolean)
    .map((x) => JSON.parse(x));
export function plain(m) {
  if (typeof m.content === "string") return m.content;
  if (Array.isArray(m.content))
    return m.content
      .map((x) => x.text ?? JSON.stringify(x, null, 2))
      .join("\n");
  return JSON.stringify(m, null, 2);
}
const known = {
  budget: "Budget stop",
  window: "Input limit",
  finished: "Finished",
  length: "Output limit",
  quota: "Quota",
  error: "Request error",
};
export function loadRun(dir) {
  const id = dir.split("/").at(-1),
    stamp = id.split("-").at(-1);
  const result = parse(join(dir, "result.json"));
  const manifest = parse(join(dir, "manifest.json"));
  const model =
    {
      "gpt-6.3-astra": "GPT-6.3 Astra",
      "claude-opus-5-6": "Claude Opus 5.6",
      "gpt-6-astra": "GPT-6 Astra",
      "claude-opus-5-5": "Claude Opus 5.5",
      "gemini-4-neon": "Gemini Neon",
    }[manifest.model] ?? manifest.model;
  const arm = result.arm,
    pi = arm === "pi";
  const events = lines(join(dir, "logs/events.jsonl")),
    calls = lines(join(dir, "logs/responses.jsonl"));
  const work = join(dir, "work"),
    files = {};
  for (const f of readdirSync(work)) {
    if (
      !/^[a-zA-Z0-9][\w.-]*$/.test(f) ||
      /^(auth\.json|current\.txt|transcript\.json)$/i.test(f) ||
      !lstatSync(join(work, f)).isFile()
    )
      continue;
    files[f] = read(join(work, f));
  }
  const reason = known[result.stopReason] ?? result.stopReason ?? "Stopped";
  const messages = [],
    ids = new Map(),
    steps = [];
  let summary,
    pending = [],
    next = 1,
    stage = 0;
  const seenUser = new Set();
  for (const e of events) {
    if (e.kind !== "request") {
      if (e.kind === "compaction") {
        summary = e.data.summary;
        next++;
      }
      pending.push({ kind: e.kind, data: e.data });
      continue;
    }
    const a = e.data.active,
      meter = plain(a.at(-1));
    const estimate = Number(
      meter.match(/estimated (?:input|history) (\d+)/)?.[1] ?? 0,
    );
    const num = Number(meter.match(/Call (\d+)\//)?.[1] ?? next);
    // The meter can reuse a failed summary's number when dispatch is blocked.
    const limit = Number(meter.match(/window (\d+)/)?.[1] ?? 16384);
    const call =
      estimate > limit ? undefined : calls.find((c) => c.calls === num);
    const occurrences = new Map();
    const active = a.slice(0, -1).map((m) => {
      if (m.role === "compactionSummary" && summary)
        m = { ...m, content: summary };
      const key = JSON.stringify(m),
        n = occurrences.get(key) ?? 0;
      occurrences.set(key, n + 1);
      const k = n + "|" + key;
      if (!ids.has(k)) {
        const text = plain(m),
          note = text.startsWith("[Untrusted agent note] ");
        const role = note ? "note" : m.role;
        const file = Object.keys(files).find((f) => files[f] === text);
        ids.set(k, messages.length);
        messages.push({ role, text, file, raw: m });
      }
      const uid = ids.get(k);
      if (m.role === "user" && !messages[uid].role.includes("note"))
        seenUser.add(uid);
      return uid;
    });
    stage = call?.stage ?? Math.max(stage, seenUser.size - 1);
    if (plain(a.at(-2)).startsWith("Batch "))
      stage = Number(plain(a.at(-2)).match(/^Batch (\d+)/)?.[1] ?? stage);
    const prev = steps.at(-1)?.active ?? [];
    const kept = active.filter((i) => prev.includes(i));
    const added = active.filter((i) => !prev.includes(i)),
      removed = prev.filter((i) => !active.includes(i));
    const reordered = kept.filter(
      (i, j) => prev.filter((x) => kept.includes(x))[j] !== i,
    );
    steps.push({
      request: e.data.request,
      time: e.time,
      estimate,
      meter,
      stage,
      active,
      added,
      removed,
      kept,
      reordered,
      events: pending,
      call: call?.calls,
    });
    next = num + 1;
    pending = [];
  }
  const changes = steps.flatMap((s, i) =>
    s.events.some((e) => e.kind === "accepted" || e.kind === "compaction")
      ? [i]
      : [],
  );
  const label = "FactConsolidation · " + result.total + "Q";
  return {
    id,
    model,
    pi,
    arm,
    label,
    reason,
    files,
    writes: existsSync(join(dir, "logs/files.jsonl"))
      ? lines(join(dir, "logs/files.jsonl")).filter(
          (x) => !/^auth\.json$/i.test(x.name),
        )
      : [],
    messages,
    steps,
    calls,
    changes,
    result,
    stamp,
    manifest,
  };
}
export function build(root) {
  const runs = readdirSync(root)
    .filter(
      (n) =>
        /^mab-(?:google|anthropic|openai)-(?:agent|pi)-\d+$/.test(n) &&
        lstatSync(join(root, n)).isDirectory() &&
        existsSync(join(root, n, "result.json")),
    )
    .map((n) => loadRun(join(root, n)))
    .filter((r) => r.steps.length)
    .sort((a, b) => Number(b.stamp) - Number(a.stamp));
  return render(runs, join(root, "trajectories.html"));
}
export function render(runs, output) {
  if (!runs.length) throw Error("No completed run logs found");
  const html = read(join(here, "page.html"))
    .replace("/*STYLE*/", () => read(join(here, "style.css")))
    .replace("/*APP*/", () => read(join(here, "app.js")))
    .replace("<!--LICENSE-->", () =>
      read(join(here, "../results/MemoryAgentBench-LICENSE.txt")),
    )
    .replace("/*DATA*/", () => JSON.stringify(runs).replaceAll("<", "\\u003c"));
  writeFileSync(output, html, { mode: 0o600 });
  console.log(runs.length, "runs →", output);
}
// Reuse only the reviewed snapshot. Local logs may contain unrelated data.
export function readSnapshot(html) {
  const data = html.match(
    /<script type="application\/json" id="data">([\s\S]*?)<\/script>/,
  );
  if (!data) throw Error("Missing trajectory snapshot");
  return JSON.parse(data[1]);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === "--refresh") {
    const path = join(here, "../results/trajectories.html");
    render(readSnapshot(read(path)), path);
  } else build(resolve("runs/pilot"));
}
