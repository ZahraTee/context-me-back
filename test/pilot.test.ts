import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPilotSession } from "../src/pilot.ts";
for (const arm of ["agent", "pi"] as const)
  test(arm + " through Pi", async (t) => {
    const cwd = mkdtempSync(join(tmpdir(), "cmb-"));
    const { session, settingsManager } = await createPilotSession(
      arm,
      cwd,
      join(cwd, "log"),
      cwd,
      "google",
    );
    assert.equal(session.model?.contextWindow, 16384);
    t.after(() => session.dispose());
    const user = (content: string) => ({
      role: "user" as const,
      content,
      timestamp: 1,
    });
    const history: import("@earendil-works/pi-agent-core").AgentMessage[] = [
      user("brief"),
      user("early clue"),
      user("new release"),
    ];
    const project = async () =>
      JSON.stringify(await session.extensionRunner.emitContext(history));
    const file = join(cwd, "transcript.json");
    assert.match(await project(), /estimated input/);
    assert.equal(settingsManager.getCompactionEnabled(), arm === "pi");
    if (arm === "pi") return assert.ok(!existsSync(file));
    const read = () => JSON.parse(readFileSync(file, "utf8"));
    const [brief, , latest] = read();
    writeFileSync(file, JSON.stringify([brief, { note: "condensed" }, latest]));
    assert.doesNotMatch(await project(), /early clue/);
    history.push(user("next"));
    const result = await project();
    assert.doesNotMatch(result, /early clue/);
    assert.match(result, /condensed/);
    assert.match(result, /next/);
    writeFileSync(file, "[]");
    assert.match(await project(), /rejected/);
    assert.deepEqual(read()[0], brief);
    history.push(
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "private block" },
          {
            type: "toolCall",
            name: "read",
            id: "x",
            arguments: { path: "example" },
          },
        ],
        api: "openai-responses",
        provider: "openai",
        model: "mock",
        timestamp: 2,
        stopReason: "toolUse",
        usage: {
          input: 1,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      },
      {
        role: "toolResult",
        toolCallId: "x",
        toolName: "read",
        isError: false,
        timestamp: 3,
        content: [{ type: "text", text: "read result" }],
      },
    );
    await project();
    const rows = read();
    assert.equal(rows.at(-1).messages.length, 2);
    assert.doesNotMatch(JSON.stringify(rows), /private block/);
    rows.at(-1).messages.pop();
    writeFileSync(file, JSON.stringify(rows));
    assert.match(await project(), /rejected/);
    writeFileSync(file, JSON.stringify(rows.slice(0, -1)));
    assert.doesNotMatch(await project(), /read result|toolCall/);
    assert.doesNotMatch(
      readFileSync(join(cwd, "log/events.jsonl"), "utf8"),
      /private block/,
    );
    assert.match(
      readFileSync(join(cwd, "log/events.jsonl"), "utf8"),
      /early clue/,
    );
  });

test("dense input is refused before transport or budget reservation", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cmb-"));
  const { session } = await createPilotSession(
    "pi",
    root,
    join(root, "log"),
    root,
    "google",
  );
  t.after(() => session.dispose());
  assert.deepEqual(session.getActiveToolNames(), ["workspace"]);
  const send = session.agent.streamFunction;
  const context = {
    messages: [
      { role: "user", content: "E33311 12:00:00 ".repeat(2200), timestamp: 1 },
    ],
  } as unknown as Parameters<typeof send>[1];
  let sent = false;
  await assert.rejects(
    async () =>
      send(session.model!, context, {
        apiKey: "dummy",
        fetch: async () => {
          sent = true;
          throw Error("offline");
        },
      }),
    /input window exceeded/,
  );
  assert.equal(sent, false);
  assert.equal(existsSync(join(root, "budget.sqlite")), false);
});
test("native adapter preserves the output cap for long allowed inputs", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cmb-"));
  const { session } = await createPilotSession(
    "agent",
    root,
    join(root, "log"),
    root,
    "anthropic",
  );
  t.after(() => session.dispose());
  const send = session.agent.streamFunction;
  const context = {
    messages: [{ role: "user", content: " hello".repeat(13000), timestamp: 1 }],
  } as unknown as Parameters<typeof send>[1];
  let cap = 0;
  const result = await send(session.model!, context, {
    apiKey: "dummy",
    onPayload: (p) => {
      cap = (p as { max_tokens: number }).max_tokens;
    },
    fetch: async () => {
      throw Error("offline");
    },
  });
  await result.result();
  assert.equal(cap, 8192);
  assert.equal(session.model?.contextWindow, 16384);
});

test("Pi retries a rejected done=true edit before advancing the batch", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "cmb-recovery-"));
  const logs = join(cwd, "log");
  const { session } = await createPilotSession(
    "agent",
    cwd,
    logs,
    cwd,
    "openai",
  );
  t.after(() => session.dispose());
  const inputs: string[] = [];
  const scripts = [
    'print("inspect")',
    'const t=JSON.parse(files["transcript.json"]); files["batch6.txt"]="archive";files["transcript.json"]=JSON.stringify([t[0],{note:"bad"},t.at(-1)])',
    'const t=JSON.parse(files["transcript.json"]);files["transcript.json"]=JSON.stringify([t[0],{note:"fixed"},t.find(r=>r.id==="e2")])',
  ];
  const send = session.agent.streamFunction;
  session.agent.streamFunction = async (model, ctx) => {
    const n = inputs.length;
    inputs.push(JSON.stringify(ctx.messages));
    const message = {
      role: "assistant",
      api: model.api,
      model: model.id,
      provider: model.provider,
      timestamp: Date.now(),
      usage: {
        input: 100,
        output: 20,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 120,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: n < scripts.length ? "toolUse" : "stop",
      content:
        n < scripts.length
          ? [
              {
                type: "toolCall",
                id: "tool" + n,
                name: "workspace",
                arguments: { code: scripts[n], done: n > 0 },
              },
            ]
          : [{ type: "text", text: "finished" }],
    };
    return {
      result: async () => message,
      async *[Symbol.asyncIterator]() {
        yield { type: "done", message, reason: message.stopReason };
      },
    } as unknown as Awaited<ReturnType<typeof send>>;
  };
  const user = (content: string) => ({
    role: "user" as const,
    content,
    timestamp: 1,
  });
  await session.agent.prompt([
    user("brief"),
    user("old batch"),
    user("batch six"),
  ]);
  assert.equal(inputs.length, 3);
  assert.match(inputs[2], /Transcript edit rejected/);
  assert.match(inputs[2], /latest user e2/);
  assert.match(inputs[2], /batch six/);
  assert.match(inputs[2], /old batch/);
  assert.doesNotMatch(inputs[2], /batch seven/);
  assert.equal(readFileSync(join(cwd, "batch6.txt"), "utf8"), "archive");
  await session.agent.prompt(user("batch seven"));
  assert.equal(inputs.length, 4);
  assert.match(inputs[3], /Untrusted agent note.*fixed/);
  assert.match(inputs[3], /batch seven/);
  assert.doesNotMatch(inputs[3], /old batch/);
  const events = readFileSync(join(logs, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));
  assert.deepEqual(
    events.map((e) => e.kind),
    ["request", "request", "rejected", "request", "accepted", "request"],
  );
});
