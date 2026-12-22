import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  existsSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { createPilotSession } from "./pilot.ts";
import {
  fixture,
  source,
  revision,
  hash,
  gradeMab,
  tokenCount,
} from "./mab.ts";

const arm = process.argv[2];
if (arm !== "agent" && arm !== "pi") throw Error("Choose agent or pi");
const { packets, answers, indices } = await fixture(
  process.argv[4] === "short",
);
const provider = process.argv[3] ?? "openai";
if (provider !== "openai" && provider !== "google" && provider !== "anthropic")
  throw Error("Provider");
const root = resolve("runs/pilot"),
  run = join(root, "mab-" + provider + "-" + arm + "-" + Date.now()),
  cwd = join(run, "work"),
  logs = join(run, "logs");
mkdirSync(cwd, { recursive: true, mode: 0o700 });
let stage = 0,
  calls = 0,
  total = 0;
const sizes = packets.map(tokenCount);
const start = Date.now();
const { session } = await createPilotSession(
  arm,
  cwd,
  logs,
  root,
  provider,
  () =>
    `Call ${calls + 1}/25. Next packet ~${sizes[stage + 1] ?? 0} tokens. Total usage ${total} tokens. Elapsed ${Math.round((Date.now() - start) / 1000)}s.`,
);
writeFileSync(
  join(run, "manifest.json"),
  JSON.stringify(
    {
      arm,
      provider,
      model: session.model?.id,
      transcriptValidation:
        arm === "agent" ? "workspace-write-v1" : "not-applicable",
      source,
      revision,
      hash,
      sizes,
      indices,
      start,
    },
    null,
    2,
  ),
);
const tools = session.getActiveToolNames();
console.log(run, tools, session.model?.id, session.thinkingLevel);
if (
  tools.length !== 1 ||
  tools[0] !== "workspace" ||
  (provider === "openai" && !session.modelRuntime.isUsingSubscription("openai"))
)
  throw Error("Invalid pilot configuration");
let stopReason = "finished";

const send = session.agent.streamFunction;
function stopCode(msg: string) {
  if (/subscription sharing/i.test(msg)) return "subscription limit";
  if (/spending limit/i.test(msg)) return "budget";
  if (/window exceeded/i.test(msg)) return "window";
  if (/call or time limit/i.test(msg)) return "call or time limit";
  if (/api.key|authenticat|401|403/i.test(msg)) return "authentication";
  if (/free.tier/i.test(msg)) return "free tier quota";
  if (/limit[^0-9]{0,8}0\b/i.test(msg)) return "zero quota";
  if (/quota|rate limit|429/i.test(msg)) return "quota";
  if (/credit balance|billing/i.test(msg)) return "billing";
  if (/payload exceeds/i.test(msg)) return "payload guard";
  return "provider error";
}
const end = Date.now() + 1800000;
session.agent.streamFunction = async (m, c, o) => {
  if (m.provider !== provider || calls >= 25 || Date.now() >= end)
    throw Error("Call or time limit");
  const stream = await send(m, c, o);
  calls++;
  void stream.result().then((msg) => {
    total += msg.usage.totalTokens;
    const record = {
      stage,
      calls,
      reason: msg.stopReason,
      usage: msg.usage,
      content: msg.content
        .filter((x) => x.type !== "thinking")
        .map((x) =>
          x.type === "text" ? x.text : { name: x.name, args: x.arguments },
        ),
    };
    appendFileSync(
      join(logs, "responses.jsonl"),
      JSON.stringify(record) + "\n",
    );
    console.log(
      stage,
      calls,
      msg.stopReason,
      msg.usage.input + msg.usage.cacheRead,
      msg.usage.output,
    );
  });
  return stream;
};
const timer = setTimeout(() => void session.abort(), 1800000);
try {
  for (const packet of packets) {
    writeFileSync(join(cwd, "current.txt"), packet);
    if (calls >= 25) {
      stopReason = "call limit";
      break;
    }
    try {
      await session.prompt(packet, { expandPromptTemplates: false });
    } catch (e) {
      stopReason = stopCode(String(e));
      console.log(stopReason);
      break;
    }
    const last = session.agent.state.messages.at(-1);
    if (
      last?.role === "assistant" &&
      ["error", "aborted", "length"].includes(last.stopReason)
    ) {
      stopReason =
        last.stopReason === "error"
          ? stopCode(last.errorMessage ?? "")
          : last.stopReason;
      console.log(stopReason);
      break;
    }
    stage++;
  }
  const read = (name: string) =>
    existsSync(join(cwd, name)) ? readFileSync(join(cwd, name), "utf8") : "";
  let predictions: unknown = {};
  try {
    predictions = JSON.parse(read("answers.json"));
  } catch {}
  if (stopReason !== "finished" && calls >= 25) stopReason = "call limit";
  const result = {
    source,
    provider,
    arm,
    calls,
    stage,
    completed: stage === packets.length,
    stopReason,
    totalTokens: total,
    ...gradeMab(answers, predictions),
  };
  if (!result.answered) Object.assign(result, { score: null, exact: null });
  writeFileSync(join(run, "result.json"), JSON.stringify(result, null, 2));
  const { items, ...summary } = result;
  console.log(summary);
} finally {
  clearTimeout(timer);
  session.dispose();
}
