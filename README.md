# Context Me Back

Read the blog post [**(Con)text Me Back**](https://zahra.dev/blog/context-me-back).

What does an agent keep when it can edit its own conversation? I gave four models the same eight batches of facts, a workspace and a context window too small to hold the whole task. Each model ran once with Pi’s automatic compaction and once with control over its own transcript.

**[Download the offline viewer](results/trajectories.html)** · [Read the models’ notes, code and summaries](results/README.md) · [Download the eight runs as CSV](results/runs.csv) · [Run a pair](#run-a-pair)

Both setups saved facts to disk. The difference was what came back into context. GPT-6.3 Astra wrote a helper called `save.mjs` to file each batch and trim the conversation in one call. Under automatic compaction, Opus 5.5 built tables of conflicting facts in its summaries, even though it could search the original files later.

Open the HTML file in a browser after downloading it from GitHub. It contains all eight trajectories and needs no installation, credentials or network access. Choose a model to compare the two conditions, then try searching for `save.mjs` in the GPT-6.3 pair.

## Results

| Model | Model-managed score | Pi score | Model-managed output tokens | Pi output tokens |
| --- | ---: | ---: | ---: | ---: |
| GPT-6 Astra | 9/10 | 9/10 | 1,910 | 5,825 |
| GPT-6.3 Astra | 9/10 | 9/10 | 1,443 | 5,180 |
| Claude Opus 5.5 | 9/10 | No submission | 7,633 | 38,722 |
| Claude Opus 5.6 | 9/10 | No submission | 5,405 | 42,506 |

All six completed runs missed question 10. Each answered Beaumont where the benchmark expected Berlin. The scores use normalised substring matching. Exact matches ranged from eight to nine. The CSV includes provider-reported output across all calls, including summary attempts. Costs are estimates in USD, with API-equivalent prices for subscription runs.

Both Claude runs with Pi compaction hit the output ceiling on three consecutive summary attempts. The next projected request exceeded the input budget before the questions arrived. In the CSV, completed stages include the initial brief, so six completed stages means five batches saved. Empty score fields indicate no submission.

This is one pair per model on one task, selected after calibration. The task rewards saving everything and searching later. The runs show how the agents used that option under these limits. They tell us little about tasks where the agent has to decide what can safely be forgotten.

## How the experiment works

- **Shared workspace.** Both conditions expose one `workspace` tool. Each call runs JavaScript in a fresh QuickJS guest with persistent text files. The host replaces `current.txt` at every stage.
- **Model-managed.** Pi compaction is off. The model can edit `transcript.json` to retain, remove or reorder whole exchanges and insert notes. The brief must stay first and the latest user release last among exchanges. The harness rejects invalid edits and allows another attempt at the same stage.
- **Pi compaction.** Pi summarises older exchanges automatically with 4,800 tokens reserved and 4,096 recent tokens retained as targets. The model can still save and search files.
- **Limits.** The 25 calls include summaries. The dispatch check estimates visible input with `o200k_base` plus 800 tokens for framing, capped at 16,384. Provider token counts can differ. OpenAI output is capped at 4,096 tokens per call and Anthropic at 8,192. Compare the two conditions within each model first.

See the [Pi integration](src/pilot.ts), [workspace](src/workspace.ts), [task adapter](src/mab.ts) and [runner](src/run-mab.ts).

The archived runs used the following example in the workspace description, even though no such module was supplied.

> Import local modules e.g. import {simulate} from './simulator.mjs'.

The current prompt says “Import local modules by relative path.” The old workspace also reserved that example filename. This difference matters for anyone attempting an exact replication.

## Run a pair

Use Node.js 24 or later. Install and test locally before configuring credentials. The tests do not require a model account.

```sh
npm ci --ignore-scripts
npm test
```

We use the published [Conflict Resolution data](https://huggingface.co/datasets/ai-hyz/MemoryAgentBench) and the [multi-hop 32k configuration](https://github.com/HUST-AI-HYZ/MemoryAgentBench/blob/538026089d1a8a8eff05121d0db89b388f360eba/configs/data_conf/Conflict_Resolution/Factconsolidation_mh_32k.yaml). The adapter verifies the SHA-256 digest of the pinned Parquet file, selects exactly one published item, and splits its 2,310 facts into eight consecutive batches at line boundaries. The original serial order and all text are preserved. The largest serial wins conflicts.

Download once from the repository root. The dataset and full traces stay under the ignored `runs/` directory.

```sh
mkdir -p runs/mab
curl -fL https://huggingface.co/datasets/ai-hyz/MemoryAgentBench/resolve/7ea066982b140a19337e17e60d45d4076e042faf/data/Conflict_Resolution-00000-of-00001.parquet -o runs/mab/conflict.parquet
```

Each run receives a brief, eight packets of roughly 4,050 o200k_base tokens and one question packet. Both arms have an isolated JavaScript workspace. current.txt is overwritten with each packet. Agents decide what to save. Questions and ground truth stay off the guest filesystem until the query stage, when only questions are revealed. The agent writes answers.json. The host implements the [upstream normalization and substring comparison](https://github.com/HUST-AI-HYZ/MemoryAgentBench/blob/538026089d1a8a8eff05121d0db89b388f360eba/utils/eval_other_utils.py) and reports exact matches separately. Missing answers receive no credit. Record no submission as incomplete.

This is an adaptation. Questions are batched, numbering starts at 1, and agents can act between releases. The short protocol takes every tenth question starting at 1 (1, 11, …, 91) with the full evidence pool. The full protocol uses all 100. Keep protocols separate. No score is directly comparable with a published leaderboard.

### Credentials and spending

The runner uses Pi’s `runs/pilot/auth.json`. For ChatGPT, use Pi’s `/login` with this project-specific agent directory and leave `OPENAI_API_KEY` unset. Exit Pi after login. The two experiment commands consume subscription quota.

```sh
mkdir -p runs/pilot
PI_CODING_AGENT_DIR="$PWD/runs/pilot" ./node_modules/.bin/pi
npm run mab -- agent openai short
npm run mab -- pi openai short
```

Replace `openai` with `anthropic` to use paid API credentials configured in the same profile. The [budget guard](src/budget.ts) shares a local ledger at `runs/pilot/budget.sqlite` across repeats. The Anthropic allowance is $3.60 per condition ($7.20 total). The optional Google route has $1 per condition and was excluded from the results. Keep the same ledger across runs. These limits apply only to this harness.

The checkout selects GPT-6 Astra and Opus 5.6. The other two pairs used separate model selections. To target GPT-6.3 Astra, change `gpt-6-astra` to `gpt-6.3-astra` in `src/pilot.ts`. For Opus 5.5, replace `claude-opus-5-6` with `claude-opus-5-5` in `src/pilot.ts`, `src/budget.ts` and `test/budget.test.ts`. Check pricing and model availability before running. The harness evolved during the pilot, so a fresh run may differ from the archived examples.

### Inspect a run

Pass the directory printed by the runner to `npm run mab-report -- runs/pilot/RUN_DIRECTORY`.

## Compare two trajectories

Run `npm run viewer` to build `runs/pilot/trajectories.html` from the local run directories. Open it in a browser. Rebuild after collecting more runs. The self-contained file embeds task content, agent messages, tool outputs and workspace files, so keep it private. The [bundled viewer](results/trajectories.html) contains only the eight reviewed traces. Local builds include other benchmark runs and never overwrite that file.

Choose a preset or use the model name in either column to pick any saved run. Use the shared arrows to step through accepted edits and completed summaries, align by stage or request, or select either chart to move independently. Search a fact, event ID or filename to locate its occurrences across both traces.

Changes compares consecutive visible projections. Open the message groups for the original text, or inspect the preceding action and accepted JSON. Context lists visible messages in order. Files identifies exact text matches in the final archive. New runs also record guest file writes in logs/files.jsonl. Calls lists model responses and summary attempts separately. A projected request can be blocked before dispatch. A removed message can survive as a note, in a summary or on disk. Earlier calibration runs used different question counts and stop conditions.
