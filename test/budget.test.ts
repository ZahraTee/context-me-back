import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { generateSummaryWithUsage } from "@earendil-works/pi-coding-agent";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { guardedStream } from "../src/budget.ts";
import { createPilotSession } from "../src/pilot.ts";
const root = () => mkdtempSync(join(tmpdir(), "budget-"));
const context = { messages: [] } as unknown as Parameters<StreamFn>[1];
const google = {
  provider: "google",
  id: "gemini-4-neon",
  api: "google-generative-ai",
} as Parameters<StreamFn>[0];
const claude = {
  ...google,
  provider: "anthropic",
  id: "claude-opus-5-6",
  api: "anthropic-messages",
} as typeof google;
function rows(path: string) {
  const db = new DatabaseSync(path);
  try {
    return db.prepare("SELECT * FROM charges ORDER BY id").all();
  } finally {
    db.close();
  }
}
for (const model of [google, claude])
  test(
    model.id + " preserves reservations on failure and restart",
    async () => {
      const path = join(root(), "budget.sqlite");
      let sends = 0;
      const send: StreamFn = async (_, __, opts) => {
        sends++;
        assert.equal(opts?.maxRetries, 0);
        assert.equal(opts?.maxTokens, 8192);
        throw Error("lost connection");
      };
      const n = model === google ? 5 : 15;
      for (let i = 0; i < n; i++)
        await assert.rejects(
          async () => guardedStream(path, "pi", send)(model, context),
          /lost connection/,
        );
      await assert.rejects(
        async () => guardedStream(path, "pi", send)(model, context),
        /spending limit/,
      );
      assert.equal(sends, n);
      await assert.rejects(
        async () => guardedStream(path, "agent", send)(model, context),
        /lost connection/,
      );
      assert.equal(rows(path).length, n + 1);
    },
  );
test("Pi summary settles and rejects unpriced routes", async () => {
  const path = join(root(), "budget.sqlite");
  const stream = guardedStream(path, "pi", async (model, _, opts) => {
    await opts?.onPayload?.(
      { config: { maxOutputTokens: opts.maxTokens } },
      model,
    );
    return {
      result: async () => ({
        content: [{ type: "text", text: "summary" }],
        stopReason: "stop",
        usage: {
          input: 100,
          output: 10,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 110,
        },
      }),
    } as unknown as Awaited<ReturnType<StreamFn>>;
  });
  const result = await generateSummaryWithUsage(
    [{ role: "user", content: "hi", timestamp: 1 }],
    google,
    4096,
    "mock",
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    stream,
  );
  assert.equal(result.text, "summary");
  assert.equal(rows(path)[0].charged, 450);
  await assert.rejects(
    async () => stream({ ...google, provider: "openai" }, context),
    /subscription/,
  );
  await assert.rejects(
    async () => stream({ ...google, id: "unknown" }, context),
    /Unpriced/,
  );
  assert.equal(rows(path).length, 1);
});
for (const provider of ["google", "anthropic"] as const)
  test(
    provider + " SDK adapter sends capped output to mock transport",
    async (t) => {
      const cwd = root();
      const { session } = await createPilotSession(
        "pi",
        cwd,
        join(cwd, "log"),
        cwd,
        provider,
      );
      t.after(() => session.dispose());
      let calls = 0;
      const stream = await session.agent.streamFunction(
        session.model!,
        {
          ...context,
          messages: [{ role: "user", content: "hi", timestamp: 1 }],
        },
        {
          apiKey: "dummy",
          fetch: async () => {
            calls++;
            throw Error("offline test");
          },
        },
      );
      const result = await stream.result();
      assert.equal(calls, 1, result.errorMessage);
      assert.equal(rows(join(cwd, "budget.sqlite"))[0].state, "pending");
    },
  );
test("OpenAI never falls back to API billing without a subscription", async (t) => {
  const cwd = root();
  const { session } = await createPilotSession(
    "pi",
    cwd,
    join(cwd, "log"),
    cwd,
    "openai",
  );
  t.after(() => session.dispose());
  let calls = 0;
  await assert.rejects(
    async () =>
      session.agent.streamFunction(session.model!, context, {
        apiKey: "dummy",
        fetch: async () => {
          calls++;
          throw Error("offline");
        },
      }),
    /subscription required/,
  );
  assert.equal(calls, 0);
});

for (const model of [google, claude])
  test(
    model.id + " admits exact balance but blocks one microdollar short",
    async () => {
      const path = join(root(), "budget.sqlite");
      const limit = model === google ? 1000000 : 3600000;
      const reserve = model === google ? 172032 : 229376;
      const send: StreamFn = async () => {
        throw Error("mock dispatch");
      };
      const call = async () => guardedStream(path, "pi", send)(model, context);
      await assert.rejects(call, /mock dispatch/);
      const db = new DatabaseSync(path);
      try {
        db.prepare("UPDATE charges SET charged=?").run(limit - reserve + 1);
        await assert.rejects(call, /spending limit/);
        db.prepare("UPDATE charges SET charged=?").run(limit - reserve);
        await assert.rejects(call, /mock dispatch/);
        assert.equal(
          rows(path).reduce((sum, r) => sum + Number(r.charged), 0),
          limit,
        );
        await assert.rejects(call, /spending limit/);
      } finally {
        db.close();
      }
    },
  );
