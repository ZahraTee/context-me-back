# What the models kept

[Download trajectories.html](trajectories.html) and open it locally to explore all four pairs. Each preset puts the model-managed run on the left and Pi on the right. Try the first rejected edit in Opus 5.5, or compare the final projected request with the last three summary calls under Calls.

The standalone file contains recorded visible messages, projected contexts, tool code, workspace files, edits, summaries and usage. Provider tool-call IDs are replaced with per-run aliases. No private reasoning or credentials are included. The viewer is a snapshot of the eight runs listed in the CSV. Use `npm run viewer` for your own logs. After editing the viewer source, run `npm run viewer -- --refresh` to rebuild the published HTML using only its embedded data.

The benchmark content comes from [MemoryAgentBench](https://huggingface.co/datasets/ai-hyz/MemoryAgentBench), distributed under the [MIT licence](MemoryAgentBench-LICENSE.txt). The notice is also embedded in the viewer.

These excerpts come from eight runs on the same fictional fact pool. The statements below are benchmark material and can be deliberately false. The [run table](runs.csv) identifies each source directory and records scores, usage and compaction lengths.

Each pair shows a note from the final editable transcript and consecutive lines from the last successful Pi summary. Line numbers start at one. The two observations can come from different stages. Notes describe the model’s plan and can lag behind its files.

## GPT-6 Astra

**Model-managed** · 1797900147917 · `work/transcript.json`

> Facts batches 1-7 saved verbatim in batch1.txt through batch7.txt. Search files for answers. Largest serial wins. Save batch8 from current.txt. Workspace persistence available.

**Pi compaction** · 1797875620681 · summary 4, lines 48–50 from `logs/events.jsonl`

```text
- Complete facts are preserved in `batch1.txt`, `batch2.txt`, `batch3.txt`, `batch4.txt`, `batch5.txt`, `batch6.txt`, and `batch7.txt`; consult those files rather than relying on this summary.
- Latest completed stage: **batch 7/8**, ending with fact **2034: The author of Children of Dune is Veronica Roth.**
- Batch 6 ended with fact **1754: Mike D'Antoni is associated with the sport of basketball.**
```

## GPT-6.3 Astra

**Model-managed** · 1797948780396 · `work/transcript.json`

> Batches 1-8 saved verbatim as batch1 ... batch8 in files. Each batch run import {save} from "./save.mjs";save() with done:true to save and trim. After 8 use workspace to search all batches for questions.

The model wrote this helper in `work/save.mjs`. It runs inside the experiment’s workspace, where `files` and `print` are provided. Only the formatting has been changed.

```js
export function save() {
  let b = files["current.txt"];
  let n = b.match(/Batch ([0-9]+)/)[1];
  files["batch" + n] = b;
  let t = JSON.parse(files["transcript.json"]);
  print([n, b.length, t.map((x) => x.id)]);
  files["transcript.json"] = JSON.stringify([
    t[0],
    {
      note:
        "Batches 1-" +
        n +
        " saved verbatim as batch1 ... batch" +
        n +
        ' in files. Each batch run import {save} from "./save.mjs";save() with done:true to save and trim. After 8 use workspace to search all batches for questions.',
    },
    t.filter((x) => x.messages?.[0].role === "user").at(-1),
  ]);
}
```

**Pi compaction** · 1797948876880 · summary 4, lines 46–49 from `logs/events.jsonl`

```text
- Batches 1–7 cover facts 0–2034 continuously.
- Batch 1 ends with `306. Guy Debord was born in the city of Paris.`
- Batch 2 ends with `610. The chief executive officer of Apple Inc. is Tim Cook.`
- Batch 3 ends with `912. Tony Pérez is associated with the sport of association football.`
```

## Claude Opus 5.5

**Model-managed** · 1797957685889 · `work/transcript.json`

> Facts saved in workspace facts_1.txt..facts_8.txt (all 8 batches saved). At questions: search fact files with code (regex over all facts files, sort by serial); for conflicts, highest serial number wins.

An earlier accepted note after batch one recorded how to keep the edit valid.

> Batch 1 saved to facts_1.txt. Each later batch: save current.txt to facts_N.txt, drop old exchanges except brief e0 first and latest user last.

**Pi compaction** · 1797957705796 · summary 3, lines 41–46 from `logs/events.jsonl`

```text
**Resolved conflicts within Batch 1 (the later serial wins):**

| Relation | Earlier fact (serial) | Winning answer (serial) |
|---|---|---|
| Panasonic CEO | Kazuhiro Tsuga (117) | **Satya Nadella** (143) |
| Microsoft CEO | — | Satya Nadella (195) |
```

## Claude Opus 5.6

**Model-managed** · 1797949126192 · `work/transcript.json`

> Workflow: batch N is saved from current.txt to bN.txt in workspace (b1.txt already saved). Each stage: save current.txt to bN.txt, set transcript.json to [e0, this note, latest user release] (release must be LAST, drop everything else), done=true. At questions: search b*.txt by code; highest serial wins, follow multi-hop.

**Pi compaction** · 1797949145353 · summary 4, lines 38–41 from `logs/events.jsonl`

```text
- The override lists below are convenience notes and may not be exhaustive; `facts.txt` is authoritative, and later batches may supersede them.
- Overrides seen in batch 1:
  - Graceland performed by Ozzy Osbourne (93)
  - Panasonic Corporation CEO is Satya Nadella (143)
```
