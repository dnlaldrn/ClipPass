# Three LLM agents through freellmapi

Status: approved by the owner on 2026-12-09 (with the free-route findings below added). Nothing is built.

## Intent

ClipPass has one model call today: `ollamaPlanner` in `packages/agent/src/llm.ts`, switched on by `AGENT_LLM`, talking to a local Ollama. The owner wants local AI gone and three agents in its place, each with its own task and its own API key, all served by a self-hosted [freellmapi](https://github.com/tashfeenahmed/freellmapi) router (MIT, OpenAI-compatible `/v1`, free tiers of many providers behind one endpoint).

The point is that the live reel shows which model read the script, explained a refusal and wrote the recap, while money stays decided by plain code. This also builds idea 8 of `docs/ideas/2026-11-14-win-ideas.md` (a model that plans the reel and says so) without a paid API.

## Goals

- Three agents, each with its own key and its own pinned model.
- Every agent fails soft: no key, a bad reply or a timeout means the reel runs exactly as it does today.
- A reader can tell which output came from a model and which one (model name next to the text).
- Ollama code, env vars and docs are removed.

## Non-goals

- No hosted freellmapi. It runs on the owner's machine (`http://localhost:3001/v1`). The live site on Render shows the rules planner and plain text, as it does now. Hosting it later is a change to `FREELLMAPI_URL` only.
- No per-clip "why this clip" notes. One recap per reel.
- No model text on the printed receipt. The receipt is a record, so it stays facts only.
- No UI line "Planned by …" beyond the plan entry in the decision log (see Planner).
- No counter-offers, no second library, no change to `decide.ts` or `paidFetch.ts`.

## Anti-goals (a failure even if it works)

- A model reply approves a payment or raises a price. The Planner may choose which tags are searched (from each lane's list); the code still checks every quote against the catalog, the budget and the card limit. The Planner never sees the exclusive slot. The Auditor and Scribe see refusals read-only (including the exclusive's `over_limit`) and nothing they return is acted on.
- A slow or hung model call delays a payment long enough to expire a 402 quote.
- `auto`, a Gemini or Gemma model, or `GEMINI_API_KEY` is used anywhere. AGENTS.md forbids the Gemini API.
- A key appears in the repo, a log line, a test fixture or the web bundle.

## Constraints

- Project rules in AGENTS.md apply: testnet only, never commit a secret, web bundle must not import the Stellar SDK (type-only imports from `@clippass/shared` are fine), Definition of Done is `npm test`, both `tsc` runs and the web build.
- freellmapi facts (from its README and REST docs; limits and JSON-mode support per model are **not** documented):
  - Tool calling is documented on `/v1/chat/completions`. `response_format` is not, so structured output uses a forced tool call.
  - There is no per-request provider exclusion, so each agent pins an explicit model id.
  - Only one unified key is documented. Per-agent keys are not confirmed (see Open items).
  - Free routes (from the per-model pages, Dec 9): Groq serves GPT-OSS 20B and 120B (30 RPM, 1K requests/day, about 6M tokens/month); Zhipu serves GLM 4.7 Flash (about 1M tokens/day); Cloudflare Workers AI serves all three (about 18 to 45M tokens/month, no published per-minute limit). A reel makes about five calls. Whether a provider asks for a card is mostly unstated, so check at signup. NVIDIA NIM is evaluation-only and ModelScope is noncommercial; avoid them for anything beyond a local demo.
  - Its README says "not for production". Scripts and asset names go to third-party providers. Acceptable for demo text on a local run.
- Jobs run one at a time on one queue, so a slow agent call delays the next reel, not only its own.

## Approaches

**Hosting** (decided: A)
- A. Local only. freellmapi on the owner's machine. Nothing fragile, nothing to deploy. Live site falls back to the rules.
- B. A second Render service. Render's free plan forgets its disk and freellmapi keeps provider keys in SQLite, so it would lose them on every sleep, and it puts a key-holding service on the internet.
- C. Owner's PC plus a tunnel. Live and free, but only while the PC is on.

**Keys** (decided: one per agent)
- One shared key with three pinned models is the fallback if per-agent keys do not work.
- One key per agent is what the owner asked for. The closest freellmapi feature is revocable URL tokens (`/v1/t/{token}/`), unconfirmed on chat completions.

**Code shape** (my call): one small OpenAI-style client in `packages/agent`, three thin agents on top. Not three separate clients, and no SDK dependency.

## Design

### Shared client: `packages/agent/src/llm.ts` (rewritten)

`askTool({ cfg, prompt, tool: { name, description, schema }, timeoutMs, fetch? })` returns `{ out, model }`, where `model` is what the router reports in `x-routed-via` (else the pinned id) and is what labels the text. It refuses any response routed to a Gemini, Gemma or fusion model, because the router retries the next model on a 429. It posts to `${baseUrl}/chat/completions` with `tools` and a forced `tool_choice`, and returns the parsed tool arguments. If the reply has no tool call (several free routes do not support tools, and none documents JSON mode), it makes one retry that asks for the same JSON in plain text and parses it from the reply content. Either way the result is validated against the schema by the caller. It throws on a non-OK status, no usable result, bad JSON, empty content or timeout. Callers catch.

`max_tokens` is set generously (at least 512) because some free routes spend hidden reasoning tokens, and a small value can return empty content. Empty content counts as a failure. Strip any `<think>…</think>` block from text replies before parsing (Qwen routes emit them).

Config per agent: `{ key, model }`. `agentConfig(prefix, env)` returns the config only when both `<PREFIX>_KEY` and `<PREFIX>_MODEL` are set, and throws at server start if the model is `auto*`, or contains `gemini` or `gemma` (case-insensitive). Shared `FREELLMAPI_URL`, default `http://localhost:3001/v1`.

Env (replaces `AGENT_LLM`, `OLLAMA_URL`):

```
FREELLMAPI_URL=http://localhost:3001/v1
PLANNER_KEY=        PLANNER_MODEL=      # suggested: GPT-OSS 20B
AUDITOR_KEY=        AUDITOR_MODEL=      # suggested: GLM 4.7 Flash
SCRIBE_KEY=         SCRIBE_MODEL=       # suggested: GPT-OSS 120B
```

Model suggestions come from the freellmapi catalog listing (context size, tool support, provider count). They are untested. The id strings must be copied from the freellmapi dashboard.

### Planner (replaces `ollamaPlanner`)

Same `Planner` type and the same hook (`run.ts` calls it once, before any payment). Same rules as today: one tag per b-roll and SFX slot, tags only from `laneTags(type)` (schema enum plus re-check of the reply), music keeps the creator's mood, the exclusive slot is never sent, any failure returns the rule slots. Prompt and slot keys carry over from the current `ollamaPlanner`; only the transport changes. Timeout 30 s (nothing is waiting on a quote yet).

Labelling: the slot `why` keeps its `<model>: <reason>` prefix, and the `plan` decision's reason already lists every slot's `why`, so the log names the model. When no planner ran it reads "script mentions …" as today.

### Auditor

New optional hook on `runAgent`: `auditor?: (ctx) => Promise<string | null>`, `ctx = { title, type, listed, quoted, reason, cardLimit? }` as strings. Called only where the code has already decided **not** to pay, and nothing is paid afterwards for that quote: the `skip` branch and the `refused` branch inside the `paidFetch` callback in `run.ts`. Never on a paid asset (a model call between quote and payment risks the quote's expiry). One sentence, max 25 words, plain English ("Quoted 0.18 against a 0.12 listing, so it passed."). Timeout 8 s.

The result goes in a new optional `note?: string` on `Decision` (in `packages/shared/src/types.ts`), formatted `<model>: <sentence>`. It is **not** appended to `reason`, because `reason` is compared and shown elsewhere (activity feed, receipt "Refused" list, `over_limit` handling). The job page shows `note` under the decision it belongs to. If the Auditor returns null, the decision has no note.

Because it runs on the decision path of a live reel, a hung call must not hang the reel: the 8 s timeout is the cap and the cost is at most a few skips and refusals per reel.

### Scribe

New optional hook in `runJob` (`apps/server/src/runner.ts`), called after `runAgent` returns and before `job.status = 'done'`. Input is facts only: the script, the licenses (title, artist, price) and the refusals/skips with reasons. Output is 2 to 3 sentences, max 400 characters, stored in a new optional `recap?: string` on `JobView`, formatted with its model name. Timeout 15 s. `summary` (the deterministic text) is unchanged and still shown. The job page shows the recap beside the summary; the receipt does not.

Failure, empty text or over-length text means no recap.

### Safety properties (what tests must pin)

1. `decide`, `paidFetch`, `pick` and `makePlan` are unchanged. The Auditor and Scribe receive data and return text; no return value is read as a decision.
2. A model that returns garbage, errors or times out leaves the reel's licenses, spent total and trace identical to a run without it, except for the missing note or recap.
3. Planner tags outside the lane's list are ignored per slot.
4. Config validation rejects `auto`, `auto:fast`, Gemini and Gemma ids.
5. No test or fixture contains a real key.

### Removed or updated

Remove `ollamaPlanner`, `llm.test.ts` Ollama cases, `AGENT_LLM`, `OLLAMA_URL` in `.env.example`, `apps/server/src/index.ts`, `scripts/demo.ts`, and the Ollama lines in `README.md` (the planner row, the package list, the env table). Older design docs and plans under `docs/superpowers/` stay as history.

### Tests

Fake `fetch` for all three agents, following the style of the current `llm.test.ts`: valid reply, invalid tag, non-OK status, timeout, missing key. A run test with a throwing Auditor and Scribe proving point 2 above. One manual smoke against a real local freellmapi with the three models, then one Testnet reel: `npm run demo` shows the Planner's model and the Auditor's notes in its log, and a reel through the server with `DEV_ROUTES=1` shows the Scribe's recap on the job page. Confirm in the router's `x-routed-via` header that the pinned models answered.

## Open items for the builder

1. **First task, before anything else:** with freellmapi running locally, confirm whether a revocable URL token (`/v1/t/{token}/`) or any client key accepts `/v1/chat/completions` with a forced tool call, and whether one key per agent is possible. If tokens work, the client needs a per-agent base URL (`<PREFIX>_URL`) in place of the bearer key. If not, report back: the owner must choose between a shared key and a different approach. Do not silently fall back.
2. Check that each suggested model returns a forced tool call reliably on the real router. Swap to the backup (Qwen3.8 Flash, Nemotron 3.5 Lightning, Qwen3.8 27B) if not.
3. Where the Auditor note and Scribe recap sit on the job page is the builder's call within `DESIGN.md`. Both need the "model-written" label.
4. Decide whether `recap` and `note` need to survive a server restart (jobs are in memory today, so probably not).

## My calls (not the owner's, flag if wrong)

- Auditor only on skip and refused, not on paid.
- Scribe output on the job page only, not on the receipt.
- No separate "Planned by" UI line; the plan log names the model.
- Per-clip notes dropped; one recap per reel.
- Timeouts of 30 s, 8 s and 15 s.
- `note` and `recap` are new fields, not changes to `reason` or `summary`.
