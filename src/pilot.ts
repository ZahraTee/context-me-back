import { workspace } from "./workspace.ts";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { guardedStream, windowTokens, type Arm } from "./budget.ts";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  SettingsManager,
  ModelRuntime,
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import type { AgentMessage } from "@earendil-works/pi-agent-core";

import { getEncoding } from "js-tiktoken";
const tokenizer = getEncoding("o200k_base");
// Count visible text, not provider-specific reasoning or signatures. Reserve
// 800 tokens for the system prompt, workspace schema and request framing.
export function estimateInput(messages: AgentMessage[]) {
  return (
    800 +
    messages.reduce((total, m) => {
      const value =
        m.role === "compactionSummary" ? m.summary : visible(m).content;
      const text =
        typeof value === "string" ? value : JSON.stringify(value ?? "");
      return total + 4 + tokenizer.encode(text, [], []).length;
    }, 0)
  );
}
type Row = { id: string; messages: unknown[] } | { note: string };

function visible(message: AgentMessage) {
  if (message.role === "assistant") {
    return {
      role: message.role,
      content: message.content
        .filter((b) => b.type !== "thinking")
        .map((b) =>
          b.type === "text"
            ? { type: "text", text: b.text }
            : { type: b.type, id: b.id, name: b.name, arguments: b.arguments },
        ),
    };
  }
  if (message.role === "toolResult")
    return {
      role: message.role,
      toolCallId: message.toolCallId,
      content: message.content,
    };
  return {
    role: message.role,
    content: "content" in message ? message.content : undefined,
  };
}

function validate(input: unknown, rows: Row[], locked: string[]): Row[] {
  if (!Array.isArray(input)) throw Error("Expected an array");
  const originals = new Map(
    rows.flatMap((r) => ("id" in r ? [[r.id, r] as const] : [])),
  );
  const retained: string[] = [];
  for (const row of input) {
    if (
      typeof row?.note === "string" &&
      row.note.trim() &&
      Object.keys(row).length === 1
    )
      continue;
    if (
      !originals.has(row?.id) ||
      !isDeepStrictEqual(originals.get(row.id), row)
    )
      throw Error("Changed, duplicate or unknown exchange");
    retained.push(row.id);
    originals.delete(row.id);
  }
  if (
    locked.some((id) => !retained.includes(id)) ||
    retained[0] !== locked[0] ||
    (locked.length > 1 && retained.at(-1) !== locked.at(-1))
  )
    throw Error(
      "Keep the brief first and latest release last among retained exchanges",
    );
  return input;
}

function pilot(arm: Arm, cwd: string, logDir: string, status?: () => string) {
  mkdirSync(logDir); // require a fresh directory for every session
  const file = join(cwd, "transcript.json");
  const log = (kind: string, data: unknown) =>
    appendFileSync(
      join(logDir, "events.jsonl"),
      JSON.stringify({ kind, time: Date.now(), data }) + "\n",
      { mode: 0o600 },
    );
  const settingsManager = SettingsManager.inMemory({
    cacheWarming: "off",
    retry: { enabled: false, provider: { maxRetries: 0 } },
    compaction: {
      enabled: arm === "pi",
      reserveTokens: status ? 4800 : 4096,
      keepRecentTokens: 4096,
    },
  });
  let rows: Row[] = [],
    cursor = 0,
    previous = "",
    request = 0;
  const releases: string[] = [];
  const originals = new Map<string, AgentMessage[]>();
  function publish(next: Row[]) {
    const serialized = JSON.stringify(next, null, 2);
    writeFileSync(file + ".tmp", serialized, { flag: "wx" });
    renameSync(file + ".tmp", file);
    previous = serialized;
    rows = JSON.parse(serialized);
  }
  function applyTranscript(raw: string): string | undefined {
    const first = releases[0],
      latest = releases.at(-1)!;
    let next: Row[];
    try {
      next = validate(JSON.parse(raw), rows, [first, latest]);
    } catch (error) {
      const reason =
        error instanceof SyntaxError
          ? "Invalid JSON"
          : error instanceof Error
            ? error.message
            : "Invalid edit";
      const diagnostic = `Transcript edit rejected: ${reason}. Protected IDs: brief ${first}, latest user ${latest}. Previous transcript retained. Other file writes persist. Retry in this stage.`;
      log("rejected", { raw, diagnostic, request });
      return diagnostic;
    }
    publish(next);
    log("accepted", rows);
  }
  const extension = (pi: ExtensionAPI) => {
    if (arm === "agent")
      pi.on("before_agent_start", (e) => ({
        systemPrompt:
          e.systemPrompt +
          '\nAutomatic compaction is off. You may edit transcript.json before the next request. Keep or remove whole exchange objects, reorder them, or insert {"note":"text"}. Keep the first user brief first and latest user release last among exchanges. New results are appended automatically.',
      }));
    pi.on("session_compact", (e) => {
      log("compaction", {
        reason: e.reason,
        summary: e.compactionEntry.summary,
      });
    });
    pi.on("context", (e, ctx) => {
      const history = e.messages;
      let active = history;
      let diagnostic = "";
      if (arm === "agent") {
        // Fallback for direct file edits outside the workspace tool.
        if (previous) {
          const raw = existsSync(file) ? readFileSync(file, "utf8") : "";
          if (raw !== previous) diagnostic = applyTranscript(raw) ?? "";
        }
        // Pi presents the canonical prefix on every call. Only append unseen batches.
        while (cursor < history.length) {
          const start = cursor++;
          const first = history[start];
          if (first.role === "assistant")
            while (history[cursor]?.role === "toolResult") cursor++;
          const group = history.slice(start, cursor);
          const id = "e" + start;
          if (first.role === "user") releases.push(id);
          originals.set(id, group);
          rows.push({ id, messages: group.map(visible) });
        }
        publish(rows);
        active = rows.flatMap((r): AgentMessage[] =>
          "id" in r
            ? originals.get(r.id)!
            : [
                {
                  role: "user",
                  content: "[Untrusted agent note] " + r.note,
                  timestamp: 0,
                },
              ],
        );
      }
      const tokens = estimateInput(active);
      const meter: AgentMessage = {
        role: "user",
        timestamp: 0,
        content: `[Request ${++request}, estimated input ${tokens} tokens, window ${ctx.model?.contextWindow ?? "unknown"}] ${status?.() ?? ""} ${diagnostic}`,
      };
      const messages = [...active, meter];
      log("request", {
        arm,
        request,
        history: history.map(visible),
        active: messages.map(visible),
      });
      return { messages };
    });
  };
  const recordFile = (name: string, before: string | null, after: string) =>
    appendFileSync(
      join(logDir, "files.jsonl"),
      JSON.stringify({ request, name, before, after }) + "\n",
      { mode: 0o600 },
    );
  return { settingsManager, extension, recordFile, applyTranscript };
}

// The study root belongs to the host and is shared by all runs.
export async function createPilotSession(
  arm: Arm,
  cwd: string,
  logDir: string,
  studyRoot: string,
  provider: "google" | "anthropic" | "openai",
  status?: () => string,
) {
  const { settingsManager, extension, recordFile, applyTranscript } = pilot(
    arm,
    cwd,
    logDir,
    status,
  );
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir: logDir,
    settingsManager,
    noExtensions: true,
    noContextFiles: true,
    noSkills: true,
    noThemes: true,
    noPromptTemplates: true,
    extensionFactories: [extension],
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    tools: ["workspace"],
    customTools: [
      workspace(cwd, recordFile, arm === "agent" ? applyTranscript : undefined),
    ],
    thinkingLevel: "high",
    modelRuntime: await ModelRuntime.create({
      authPath: join(studyRoot, "auth.json"),
      modelsPath: join(logDir, "models.json"),
    }),
    cwd,
    agentDir: logDir,
    settingsManager,
    resourceLoader,
    sessionManager: SessionManager.inMemory(cwd),
  });
  const model = session.modelRuntime.getModel(
    provider,
    provider === "google"
      ? "gemini-4-neon"
      : provider === "openai"
        ? "gpt-6-astra"
        : "claude-opus-5-6",
  );
  if (!model) {
    session.dispose();
    throw Error("Missing pilot model");
  }
  session.agent.state.model = { ...model, contextWindow: windowTokens };
  const send = session.agent.streamFunction;
  const paid = guardedStream(join(studyRoot, "budget.sqlite"), arm, send);
  session.agent.streamFunction = async (m, c, o) => {
    if (m.provider !== provider || m.id !== model.id)
      throw Error("Unexpected pilot model");
    if (
      estimateInput(c.messages.filter((x) => x.role !== "system")) >
      windowTokens
    )
      throw Error("Pilot input window exceeded");
    if (provider !== "openai") return paid(model, c, o);
    const runtime = session.modelRuntime;
    if (
      !runtime.isUsingSubscription(provider) ||
      (await runtime.checkAuth(provider))?.type !== "oauth" ||
      process.env.OPENAI_API_KEY
    )
      throw Error("ChatGPT subscription required");
    const auth = await runtime.getAuth(m);
    if (!auth?.auth.apiKey || (o?.apiKey && o.apiKey !== auth.auth.apiKey))
      throw Error("Unverified OpenAI credential");
    return send(model, c, {
      ...o,
      maxRetries: 0,
      maxTokens: Math.min(4096, o?.maxTokens ?? 4096),
    });
  };
  return { session, settingsManager };
}
