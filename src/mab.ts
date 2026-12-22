import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parquetReadObjects, asyncBufferFromFile } from "hyparquet";
import { compressors } from "hyparquet-compressors";
import { getEncoding } from "js-tiktoken";
const enc = getEncoding("o200k_base");
export const tokenCount = (s: string) => enc.encode(s, [], []).length;
export const revision = "7ea066982b140a19337e17e60d45d4076e042faf";
export const hash =
  "24d5c3f09ce0ce15625cb9f8a98f44f0d864ca6c94d7b4ad04eb697ca3a5ff45";
export const source = "factconsolidation_mh_32k";
export async function fixture(short = false) {
  const path = "runs/mab/conflict.parquet";
  if (createHash("sha256").update(readFileSync(path)).digest("hex") !== hash)
    throw Error("Wrong dataset version");
  const rows = await parquetReadObjects({
    file: await asyncBufferFromFile(path),
    compressors,
  });
  const row = rows.find((x) => x.metadata.source === source) as {
    context: string;
    answers: string[][];
    questions: string[];
  };
  if (!row || row.questions.length !== 100 || row.answers.length !== 100)
    throw Error("Unexpected dataset");
  const lines = row.context.match(/[^\n]*\n|[^\n]+$/g)!;
  const lengths = lines.map(tokenCount);
  const total = lengths.reduce((s, n) => s + n, 0);
  const batches: string[] = [];
  let start = 0,
    offset = 0;
  for (let i = 0; i < lines.length; i++) {
    offset += lengths[i];
    if (
      offset >= (total * (batches.length + 1)) / 8 ||
      i === lines.length - 1
    ) {
      batches.push(lines.slice(start, i + 1).join(""));
      start = i + 1;
    }
  }
  if (batches.join("") !== row.context || batches.length !== 8)
    throw Error("Invalid split");
  const indices = row.questions
    .map((_, i) => i)
    .filter((i) => !short || i % 10 === 0);
  const questions = indices.map((i) => row.questions[i]);
  const answers = indices.map((i) => row.answers[i]);
  const brief = `You will receive eight batches of numbered facts followed by ${questions.length} questions. There are 25 model calls in total, including any summaries. Answer only from this fictional knowledge pool. When facts conflict, the largest serial number supersedes earlier ones. You have a 16,384-token input window. During each stage current.txt in the workspace contains the current message and is replaced at the next stage. End each stage with a brief acknowledgement or set done=true on your workspace tool call to advance immediately without an extra turn. The questions come after batch eight.`;
  const packets = [
    brief,
    ...batches.map((b, i) => `Batch ${i + 1}/8\n${b}`),
    `Answer these questions using the supplied facts and the latest serial number rule. Save answers.json as a JSON object mapping question numbers (1 through ${questions.length}) to one concise answer string each, without explanations. Use an empty string if unknown.\n${questions.map((q, i) => `${i + 1}. ${q}`).join("\n")}`,
  ];
  return { packets, batches, answers, questions, indices };
}
// MemoryAgentBench utils/eval_other_utils.py: normalized substring match over aliases.
export function normalize(s: string) {
  return s
    .toLowerCase()
    .replace(/[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/g, "")
    .replace(/(?<![\p{L}\p{N}])(?:a|an|the)(?![\p{L}\p{N}])/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}
export function gradeMab(gold: string[][], pred: unknown) {
  const p =
    pred && typeof pred === "object" && !Array.isArray(pred)
      ? (pred as Record<string, unknown>)
      : {};
  const items = gold.map((labels, i) => {
    const raw = p[String(i + 1)];
    const answer = typeof raw === "string" ? normalize(raw) : "";
    const aliases = labels.map(normalize);
    return {
      id: i + 1,
      answered: !!answer,
      match: !!answer && aliases.some((x) => !!x && answer.includes(x)),
      exact: !!answer && aliases.includes(answer),
    };
  });
  return {
    score: items.filter((i) => i.match).length,
    exact: items.filter((i) => i.exact).length,
    answered: items.filter((i) => i.answered).length,
    total: items.length,
    items,
  };
}
