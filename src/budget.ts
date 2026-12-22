import { DatabaseSync } from "node:sqlite";
import type { StreamFn } from "@earendil-works/pi-agent-core";

// Integer microdollars. A dollar per million tokens is one microdollar per token.
const prices = {
  google: {
    id: "gemini-4-neon",
    api: "google-generative-ai",
    limit: 2_000_000,
    input: 3,
    output: 15,
  },
  anthropic: {
    id: "claude-opus-5-6",
    api: "anthropic-messages",
    limit: 7_200_000,
    input: 4,
    output: 20,
  },
} as const;
export type Arm = "pi" | "agent";
export const windowTokens = 16384;
const outputLimit = 8192;

export function guardedStream(
  path: string,
  arm: Arm,
  send: StreamFn,
): StreamFn {
  return async (model, context, options) => {
    const provider = model.provider;
    if (provider !== "google" && provider !== "anthropic")
      throw Error(
        "No approved paid route. OpenAI requires verified subscription access.",
      );
    const rate = prices[provider];
    if (model.id !== rate.id || model.api !== rate.api)
      throw Error("Unpriced model or API");
    const output = Math.min(options?.maxTokens ?? outputLimit, outputLimit);
    if (!Number.isSafeInteger(output) || output <= 0)
      throw Error("Invalid output cap");
    // Reserve for the full serialized transcript at one token per byte plus
    // adapter overhead. Validate the actual provider payload before transport.
    const input = Math.max(
      windowTokens,
      Buffer.byteLength(JSON.stringify(context)) + 8192,
    );
    const amount = input * rate.input + output * rate.output;
    const db = new DatabaseSync(path, { timeout: 5000 });
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS charges(
 id INTEGER PRIMARY KEY, at TEXT DEFAULT CURRENT_TIMESTAMP,
 provider TEXT, arm TEXT, model TEXT, reserved INTEGER, charged INTEGER, state TEXT)`);
      // A single conditional write serializes admissions across sessions/processes.
      const row = db
        .prepare(
          `INSERT INTO charges(provider,arm,model,reserved,charged,state)
 SELECT ?,?,?,?,?,'pending' WHERE
 (SELECT coalesce(sum(charged),0) FROM charges WHERE provider=?) + ? <= ?
 AND (SELECT coalesce(sum(charged),0) FROM charges WHERE provider=? AND arm=?) + ? <= ?
 AND NOT EXISTS(SELECT 1 FROM charges WHERE provider=? AND state='overrun')`,
        )
        .run(
          provider,
          arm,
          model.id,
          amount,
          amount,
          provider,
          amount,
          rate.limit,
          provider,
          arm,
          amount,
          rate.limit / 2,
          provider,
        );
      if (!row.changes)
        throw Error(
          "Pilot spending limit: cannot reserve request for " +
            provider +
            "/" +
            arm,
        );
      const id = row.lastInsertRowid;
      // Pending charges remain at full value on crash, cancellation or missing usage.
      const stream = await send(model, context, {
        ...options,
        maxTokens: output,
        maxRetries: 0,
        cacheRetention: "none",
        onPayload: async (payload, m) => {
          const body = (await options?.onPayload?.(payload, m)) ?? payload;
          if (Buffer.byteLength(JSON.stringify(body)) + 1024 > input)
            throw Error("Payload exceeds input reservation");
          const data = body as {
            max_tokens?: number;
            config?: { maxOutputTokens?: number };
          };
          const cap =
            provider === "google"
              ? data.config?.maxOutputTokens
              : data.max_tokens;
          if (!Number.isSafeInteger(cap) || !cap || cap < 1 || cap > output)
            throw Error("Provider output cap not verified");
          return body;
        },
      });
      void stream
        .result()
        .then((message) => {
          if (
            message.stopReason === "error" ||
            message.stopReason === "aborted"
          )
            return;
          const u = message.usage;
          if (
            !u ||
            ![
              u.input,
              u.output,
              u.cacheRead,
              u.cacheWrite,
              u.totalTokens,
            ].every((n) => Number.isSafeInteger(n) && n >= 0) ||
            u.input + u.cacheRead === 0 ||
            u.output === 0 ||
            u.totalTokens !== u.input + u.output + u.cacheRead + u.cacheWrite
          )
            return;
          const actual = Math.max(
            Math.ceil((u.cost?.total || 0) * 1e6),
            (u.input + u.cacheRead + 2 * u.cacheWrite) * rate.input +
              u.output * rate.output,
          );
          const ledger = new DatabaseSync(path, { timeout: 5000 });
          try {
            ledger
              .prepare(
                "UPDATE charges SET charged=?,state=? WHERE id=? AND state='pending'",
              )
              .run(actual, actual > amount ? "overrun" : "settled", id);
          } finally {
            ledger.close();
          }
        })
        .catch(() => {
          /* Fail closed by retaining the original reservation. */
        });
      return stream;
    } finally {
      db.close();
    }
  };
}
