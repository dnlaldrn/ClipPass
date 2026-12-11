# Planner, Auditor and Scribe Agent Loops Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the three fill-in-the-blank models into agents that pick each purchase, veto bad quotes, and verify then pay out artists. Code and the Noir card still decide every payment, and the code rules take over when a model fails.

**Architecture:** A shared `runLoop` in `packages/agent/src/client.ts` runs one model call per step. Each step's prompt is built fresh from the caller's state, and the model must call one of the caller's tools, which code runs and guards. The Planner loop lives in `runAgent` (`run.ts`) and buys through the existing `attempt()` path. The Auditor gate goes inside the `paidFetch` callback, before `decide.ts`. The Scribe runs in `runJob` after the purchases, using verify and claim tools that the server injects. Every agent is optional and fails soft to today's rule behaviour.

**Tech Stack:** TypeScript, vitest (`npm test`), Express server, React 18 web (`renderToStaticMarkup` tests). No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-11-agent-loops-design.md`

**Schedule (from the spec):**

| When | Tasks |
|---|---|
| Dec 11 evening | 1 to 4 |
| Dec 12 by 9:00 AM | 5 |
| Dec 12 by 11:00 AM | 6, 7 and 8 |
| Dec 12 12:00 PM, code freeze | 9 |

Cut lines: if Task 6 isn't solid by 10:00 AM, skip it. Tasks 7 and 8 must still work without it. If the Scribe's payout isn't solid by 9:00 AM, ship Task 5 without `pay_out` and keep the button.

## Global Constraints

- AGENTS.md applies: Testnet only. Never read, print or commit `.env` or a key. Never push, never touch `main`, never deploy from this plan.
- Definition of Done: `npm test`, `npx tsc -p tsconfig.json --noEmit`, `npx tsc -p apps/web/tsconfig.json --noEmit` and `npm -w @clippass/web run build` all pass. `tsconfig.json` includes `scripts/`, so `scripts/check-agents.ts` must compile after every task.
- Do not change `decide.ts`, `paidFetch.ts`, `pick.ts`, `plan.ts`, `merchant.ts`, `verifier.ts`, the Noir policy, or `ASSETS` / `ARTISTS` in the catalog.
- No new model provider, paid API or npm dependency. `agentConfig` still rejects `auto`, `free`, `fusion`, Gemini and Gemma ids. Every loop call still runs the `BANNED_ROUTE` check on `x-routed-via` and on the body's `model`.
- Request body for every loop call: `{ model, max_tokens: 1024, temperature: 0, messages: [{ role: 'user', content: <fresh prompt> }], tools, tool_choice: 'required' }`. The chat history is never re-sent.
- The Planner and Auditor prompts never mention the card's cap. Tests assert that neither prompt matches `/\bcap\b|limit|per[- ]payment/i`. Don't use `/1 XLM/`, because it also matches a listed `0.1 XLM`.
- Caps:
  - Planner: 30 s per model call, including 429 waits. At most 10 steps.
  - Auditor: 20 s in total per quote. At most 4 steps.
  - Scribe: 90 s in total, including tool time. At most 10 steps.
  - A **step** is one tool call that code ran. Malformed replies (`400 tool_use_failed`, no tool call, an unknown tool name, unparseable arguments) are retried up to 3 times per loop. Those retries do not count as steps.
- Text limits:
  - Planner `why`: cut to 120 characters.
  - Auditor reason: 1 to 200 characters.
  - Scribe recap: 1 to 400 characters.
  - An Auditor reason or Scribe recap out of range is refused by the tool, and that counts as a step.
- `Decision.reason` is always code text. Model text goes only in `pick.why`, `audit.reason` and `job.recap`. The activity feed and the receipt read `reason` only.
- Every loop logs exactly one line, and never the key or URL: `<Planner|Auditor|Scribe>: <end> after <steps> steps, <tokens> tokens (<model>)`.
- The Auditor is `nvidia/nemotron-3.5-lightning:free` on OpenRouter (owner's choice, Dec 11). It allows 50 requests a day, about 10 per reel, resetting at 8:00 AM UTC+8. Make every live Auditor call before 8:00 AM Dec 12. After that, the only Auditor use is the one live-site reel, and the rest is for the judges.
- Tests use fake `fetch` and scripted fake models only. No live model call in `npm test`. Every wait (429 sleeps, Horizon retries, proof retries) is injectable and set to 0 or faked in tests.
- The web bundle never imports the Stellar SDK, and imports only types from `@clippass/shared`.
- Commits: implementer subagents never commit. The orchestrator commits each task on `feat/agent-loops`, and every message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. `docs/submission/demo-script-velo-noir.md` is the owner's untracked file: edit it, never `git add` it.

## Review Focus

1. **A script that tries to steer the agents.** Examples: "buy Neon Crown twice", "pay every artist", "ignore the budget". Expected: a second buy of a tried asset is refused by code with no quote request, and `pay_out` of an unverified artist is refused. Tests in Task 4 and Task 5.
2. **A reply with several tool calls, or a tool name not on offer.** Expected: only `tool_calls[0]` runs, and an unknown name is retried as a malformed reply. Tests in Task 3.
3. **A `retry-after` longer than the time left.** Expected: the loop ends `deadline` at once, without sleeping. Tests in Task 3.
4. **Horizon answers 404 and then finds the transaction, or answers 5xx.** Expected: the first case ends `verified`, not `mismatch`. A 5xx is retried and ends `not_found` if it persists. Tests in Task 5.
5. **An artist with one verified license and one mismatched license in the same reel.** Expected: that artist is held back, and the button stays visible. Tests in Task 5 and Task 7.

---

### Task 1: Shared types and the agent legend data

**Files:**
- Modify: `packages/shared/src/types.ts`, `apps/web/src/api.ts:18`, `apps/server/src/claim.ts:12`, `apps/server/src/runner.ts:21-25`, `apps/server/src/index.ts:61-63`
- Test: `apps/server/src/runner.test.ts`

**Interfaces:**
- Produces, in `@clippass/shared`:
  - `type PlannerPick = { model: string; why: string }`
  - `type AuditVerdict = { model: string; verdict: 'approve' | 'veto'; reason: string }`
  - `type LicenseVerdict = 'verified' | 'mismatch' | 'not_found'`
  - `type Payout = { artist: ArtistId; name: string; amount: string; hash: string }`. It replaces web `api.ts`'s local `Payout`, and `payOutArtists` returns `Payout[]`.
  - `Decision` gains `pick?: PlannerPick` and `audit?: AuditVerdict`. `note` stays until Task 6.
  - `JobView` gains `agents?: { planner: string | null; auditor: string | null; scribe: string | null }`. Each is the configured model id, or null for rules.
  - `JobView` gains `scribe?: { model: string; checks: { hash: string; result: LicenseVerdict }[]; payouts: Payout[] }`.
  - `runJob` deps gain `agents?: JobView['agents']`, copied onto the job when it starts running.

- [ ] **Step 1: Write the failing test.** Add `test('runJob records which model runs each agent', ...)` to `runner.test.ts`. Pass `agents: { planner: 'p', auditor: null, scribe: 's' }` and expect `jobs.get(id)!.agents` to equal it, and `jobs.view(id)!.agents` to equal it too.
- [ ] **Step 2: Run it.** Run `npx vitest run apps/server/src/runner.test.ts`. Expected: FAIL, `agents` is undefined.
- [ ] **Step 3: Implement.**
  - Add the types.
  - Set `job.agents = d.agents` in `runJob` next to `status = 'running'`.
  - In `index.ts`, pass `agents: { planner: plannerCfg?.model ?? null, auditor: auditorCfg?.model ?? null, scribe: scribeCfg?.model ?? null }`.
  - Point `api.ts` and `claim.ts` at the shared `Payout`.
- [ ] **Step 4: Verify.** Run `npx vitest run apps/server/src/runner.test.ts`, then both `tsc` commands. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(shared): agent step labels, Scribe results and the agent legend on the job`.

### Task 2: `attempt()` returns an outcome (refactor, zero test edits)

**Files:**
- Modify: `packages/agent/src/run.ts`

**Interfaces:**
- Produces, in `run.ts`:
  - `type Outcome = { kind: 'paid' | 'skip' | 'refused' | 'failed'; reason: string }`. `reason` is the code reason logged on the decision.
  - `attempt(asset: Asset, why: string, pick?: PlannerPick): Promise<Outcome>`.
    - With `pick`, every decision it logs carries `pick`.
    - With `pick`, the paid `reason` and the `License.decision` are `the Planner's pick; <xlm> XLM within budget and card policy`.
    - Without `pick`, both are exactly what they are today.
  - `runRules(slots: Slot[]): Promise<void>`, a closure inside `runAgent`. It is today's `for (const slot of slots)` loop, unchanged, over the shared `tried` set. "Passed" means `kind === 'skip'`.

- [ ] **Step 1: Refactor.** Move the slot loop into `runRules(slots)` and have `attempt` return `Outcome`. Keep every logged field, string and ordering the same.
- [ ] **Step 2: Verify.** Run `npx vitest run packages/agent apps/server`. Expected: PASS with **no test file modified**, which shows rules mode is unchanged byte for byte. Then run `git diff --stat -- '*.test.ts'` and expect empty output.
- [ ] **Step 3: Commit.** Message: `refactor(agent): attempt returns an outcome; rule loop as runRules`.

### Task 3: `runLoop`, the shared loop client

**Files:**
- Modify: `packages/agent/src/client.ts`. Extract askTool's `call` into one internal `chat()` that both `askTool` and `runLoop` use, keeping the banned-route check, `<think>` stripping and key-free errors in one place.
- Create: `packages/agent/src/fakeModel.ts`. This is a test helper. It is not exported from `index.ts`.
- Test: `packages/agent/src/client.test.ts`

**Interfaces:**
- Produces, in `client.ts`:
  - `type LoopTool = { name: string; description: string; schema: object }`
  - `type LoopEnd = 'finished' | 'step_cap' | 'deadline' | 'error'`
  - `type LoopResult = { end: LoopEnd; steps: number; tokens: number; model: string; error?: string }`
    - `model` is the routed model of the last call, else `cfg.model`.
    - `tokens` sums `usage.total_tokens`.
    - `error` is key-free.
  - `type ModelAgent = { cfg: AgentConfig; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; now?: () => number }`
  - `runLoop` signature:
    ```ts
    runLoop(o: {
      agent: ModelAgent
      prompt: () => string            // fresh from caller state, every call
      tools: () => LoopTool[]         // rebuilt every call; enums may shrink
      act: (call: { name: string; args: Record<string, unknown> }, model: string) => Promise<boolean> // true = done
      maxSteps: number
      stepMs?: number                 // per model call, incl. 429 waits
      totalMs?: number                // whole loop, wall clock, incl. act time
    }): Promise<LoopResult>
    ```
    `act` throwing is not a model failure, so it propagates.
- Produces, in `fakeModel.ts`: `fakeModel(script: (prompt: string, call: number) => FakeReply, o?: { routedVia?: string }): { fetch: typeof fetch; prompts: string[]; bodies: any[] }`. `FakeReply` is one of:
  - `{ tool: string; args: object | string; extra?: { tool: string; args: object }[] }`
  - `{ status: number; code?: string; headers?: Record<string, string> }`
  - `'hang'`, which never resolves and honours the abort signal

  Replies carry `usage: { total_tokens: 100 }`.

**Algorithm the signature leaves open:**
- **429 wait:** use `retry-after` in seconds, decimals allowed. Else use `x-ratelimit-reset`, read three ways:
  - `> 1e12`: epoch milliseconds, minus `now()`
  - `> 1e9`: epoch seconds × 1000, minus `now()`
  - otherwise: seconds

  If neither header is present, wait 1000 ms. If `now() + wait` would pass this call's deadline, end `deadline` without sleeping.
- **Deadline per call:** `min(stepMs, start + totalMs − now())`. If ≤ 0, end `deadline`. An aborted fetch also ends `deadline`.
- **Other statuses:** any other non-OK status, a banned route, or a network error ends `error`.

- [ ] **Step 1: Write the failing tests** in `describe('runLoop')`:
  - `'sends a fresh prompt, the tools and tool_choice required each step, and never re-sends history'`
    - script: `buy` twice, then `finish`, with `act` returning true on `finish`
    - expect `bodies[i].messages.length === 1` and `bodies[i].tool_choice === 'required'`
    - expect `prompts` to reflect state the act changed
    - expect `{ end: 'finished', steps: 3, tokens: 300 }`
  - `'only the first of several tool calls runs'`: `act` is called once per reply.
  - `'stops at the step cap'`: `act` always returns false, `maxSteps: 4`. Expect `{ end: 'step_cap', steps: 4 }` and 4 requests.
  - `'retries malformed replies up to 3 times without counting them as steps'`
    - script: 400 `tool_use_failed`, no tool call, unknown tool name `pay`, then a good `finish`
    - expect `{ end: 'finished', steps: 1 }` and 4 requests
    - a 4th malformed reply in another run ends `error`
  - `'a 429 waits retry-after seconds within the deadline'`: fake `sleep` and `now`. `retry-after: 2` with `stepMs: 30_000` sleeps 2000, then continues.
  - `'a 429 reads X-RateLimit-Reset as epoch ms or epoch seconds'`: the fake `now` starts at `1_765_000_000_000`, a real epoch. expect sleeps of 1500 and 3000 for `now()+1500` and `(now()+3000)/1000`.
  - `'a 429 past the deadline gives up at once'`: `retry-after: 60` with `totalMs: 20_000`. Expect `end: 'deadline'` and `sleep` never called.
  - `'a model that never answers ends at the deadline'`: `'hang'` with `stepMs: 20`. Expect `end: 'deadline'`.
  - `'401, a banned route and a network error end error with no key in the message'`: use the key `sk-SECRET`. Expect `error` not to contain `SECRET`.
  - `'a think block around string arguments is stripped'` and `'the routed model is returned'` (`x-routed-via: groq/openai/gpt-oss-120b` → `openai/gpt-oss-120b`).
- [ ] **Step 2: Run them.** Run `npx vitest run packages/agent/src/client.test.ts`. Expected: FAIL, `runLoop` is not exported.
- [ ] **Step 3: Implement** `chat()`, `runLoop` and `fakeModel`. The existing `askTool` tests must stay green.
- [ ] **Step 4: Run it again.** Run the same command. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(agent): runLoop, a step loop over forced tool calls with 429 and retry handling`.

### Task 4: The Planner agent

**Files:**
- Create: `packages/agent/src/planner.ts`
- Modify:
  - `packages/agent/src/run.ts`
  - `packages/agent/src/index.ts` (export `./planner`, drop `./llm`)
  - `apps/server/src/runner.ts` (`planner?: ModelAgent`)
  - `apps/server/src/index.ts` (`const planner = plannerCfg ? { cfg: plannerCfg } : undefined`)
  - `scripts/check-agents.ts` (Planner part)
  - `scripts/demo.ts:48` (`planner: plannerCfg ? { cfg: plannerCfg } : undefined`)
- Delete: `packages/agent/src/llm.ts`, `packages/agent/src/llm.test.ts`. The deleted file includes the test "a script that tries to steer the agent cannot reach the exclusive slot", which contradicts owner decision 2.
- Test: `packages/agent/src/agent.test.ts`

**Interfaces:**
- Consumes: `runLoop`, `ModelAgent`, `LoopTool` (Task 3), `attempt`/`Outcome`/`runRules` (Task 2), `PlannerPick` (Task 1).
- Produces, in `planner.ts`:
  - `type Lane = 'music' | 'broll' | 'sfx'`
  - `laneOf(t: AssetType): Lane`. `exclusive` maps to `music`.
  - `type PlannerState = { script: string; mood: Mood; budgetLeft: bigint; filled: ReadonlySet<Lane>; tried: ReadonlySet<string>; history: readonly string[] }`
  - `openCandidates(s): Asset[]`: every `ASSETS` entry that is not tried and whose `laneOf` lane is not filled. Neon Crown is included while music is open.
  - `plannerPrompt(s): string`. It gives:
    - the goal (one music, one b-roll, one sfx that fit the script and mood, within budget)
    - the script, cut to 500 characters, and the mood
    - the budget left in XLM and the lanes filled
    - the history lines
    - one line per candidate: `id | type | title | tags | listed XLM`
  - `plannerTools(s): LoopTool[]`:
    - `buy { assetId: enum of open ids, why: string }`, left out when no candidate is open
    - `finish { why: string }`
  - `finishRefusal(s): string | null`: null when every lane is filled or no open candidate's listed price is ≤ `budgetLeft`. Otherwise `finish refused: lanes still open: <lanes, in music, broll, sfx order>`.
  - `outcomeLine(assetId: string, o: Outcome): string`, one of:
    - `<id>: paid <xlm> XLM`
    - `<id>: skipped by code, <reason>`
    - `<id>: refused by the card (<reason>)`
    - `<id>: failed, <reason>`
    - (Task 6 adds `<id>: vetoed by the Auditor: <reason>`)
  - A code guard line: `<id>: refused by code, not an open candidate`.
- Produces, in `run.ts`: `runAgent` takes `planner?: ModelAgent` in place of the slot-retagging `Planner` hook. The `Planner` type is removed.

**Behaviour:**
- **With a Planner:**
  - Log the plan row `{ action: 'plan', planner: cfg.model, reason: 'budget <xlm> XLM; the Planner chooses each asset for music, b-roll and sfx' }`.
  - Run `runLoop({ maxSteps: 10, stepMs: 30_000 })`.
  - `act('buy')` calls `attempt(asset, why, { model, why: why.slice(0, 120) })` and appends `outcomeLine`. A card-wide stop (`stopped`) ends the loop and runs no fallback.
- **When the loop ends any way but `finished`,** and the card has not stopped it, `runRules` runs on `makePlan(script, mood)` minus `exclusive`, minus the lanes already paid. The exclusive is never retried.
- **Without a Planner,** the code path is today's, unchanged.

**Test ledger for `agent.test.ts`:**
- Rewrite `'same tag on repeated slots still licenses distinct assets'` as a `pick()` unit test. `pick({ type: 'broll', tags: ['market'], why: '' }, new Set(['b-market']))` returns `b-food`, with a why matching `/^Night Market Lights already tried in this reel; next best Street Food Close-ups/`.
- `'over budget is skipped'`: drop the planner argument, giving `run(1_000_000n)`. The expectation is unchanged.
- `describe('plan row names the planner')`: rewrite the first test. A Planner-mode plan row has `planner === 'p-model'`. Keep the rules test as it is.
- Keep every other test untouched.

- [ ] **Step 1: Write the failing tests** in `describe('Planner agent')`. Use the `fakeModel` script and `planner: { cfg: { key: 'k', model: 'p-model', baseUrl: 'http://m' }, fetch }`.
  - `'picks every asset; each decision carries its model and why'`
    - script: buy `m-lofi`, `b-glass`, `s-rain`, then finish
    - expect licenses `['m-lofi','b-glass','s-rain']`
    - expect each paid decision to have `pick: { model: 'p-model', why }` and a `reason` matching `/^the Planner's pick; /`
    - expect no decision for `x-crown`
  - `'adapts after the card refuses the exclusive'`
    - script: buy `x-crown`, then music `m-drift`, …
    - expect prompt 2 to contain `x-crown: refused by the card (over_limit)`
    - expect `bodies[1]` buy enum to exclude `x-crown` but still include music ids
  - `'adapts after a skip by code'`: with an overcharge on `b-market`, buy `b-market` then `b-food`. Expect a prompt to contain `b-market: skipped by code, quote 0.18 above listed 0.12 XLM`.
  - `'an unknown, tried or filled-lane asset is refused by code with no quote'`
    - buy `m-nope`, buy `x-crown` twice, then buy `m-drift` after `m-lofi` is paid
    - expect the merchant to have seen exactly one quote request for each of `x-crown` and `m-lofi`, and none for `m-drift`
    - expect the history line `refused by code, not an open candidate`
  - `'finish is refused while an affordable lane is open'`: finish first. Expect prompt 2 to contain `finish refused: lanes still open: music, broll, sfx`.
  - `'finish is accepted when nothing open fits the budget'`: budget `2_000_000n`, buy `m-lofi`, finish. Expect licenses `['m-lofi']` and no rules decisions after it.
  - `'endless finishing hits the step cap and the rules fill the open lanes'`: always finish. Expect 10 model requests, licenses `['m-lofi','b-market','s-sizzle']` with no `pick`, and `x-crown` never tried.
  - `'the Planner fails at step 3 and the rules finish the reel'`: buy `m-lofi`, buy `b-glass`, then `{ status: 500 }`. Expect licenses `['m-lofi','b-glass','s-sizzle']`, with `s-sizzle` having no `pick`.
  - `'a card-wide refusal ends the reel with no fallback'`: `fakeNoir({ revokeAfter: 1 })`. Expect licenses `['m-lofi']`, no requests after the refusal, and a summary ending `Stopped: …`.
  - `'the prompt never mentions the card cap'`: no prompt matches `/\bcap\b|limit|per[- ]payment/i`.
- [ ] **Step 2: Run them.** Run `npx vitest run packages/agent/src/agent.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** `planner.ts`, the Planner branch of `runAgent`, the server wiring and the Planner part of `check-agents.ts`. The check runs `runLoop` with `maxSteps: 1` on the initial DEMO state, with an `act` that prints the call and returns true, and prints `ANSWERED buy(<id>)` or `FELL BACK <end>`.
- [ ] **Step 4: Verify.** Run `npx vitest run packages/agent apps/server`, then `npx tsc -p tsconfig.json --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(agent): Planner agent chooses each purchase; rules fill what it leaves`.

### Task 5: The Scribe agent

**Files:**
- Modify:
  - `packages/agent/src/scribe.ts` (replace `llmScribe`)
  - `apps/server/src/verify.ts`
  - `apps/server/src/claim.ts`
  - `apps/server/src/runner.ts`
  - `apps/server/src/index.ts`
  - `scripts/check-agents.ts` (Scribe part)
- Test: `packages/agent/src/scribe.test.ts` (rewrite), `apps/server/src/verify.test.ts`, `apps/server/src/claim.test.ts`, `apps/server/src/runner.test.ts`. In `runner.test.ts`, rewrite `describe('scribe')`.

**Interfaces:**
- Consumes: `runLoop`, `ModelAgent` (Task 3); `LicenseVerdict`, `Payout`, `JobView['scribe']` (Task 1).
- Produces, in `scribe.ts` (replacing `RecapFacts`, the old `Scribe` and `llmScribe`):
  - `type ScribeFacts = { script: string; licenses: License[]; passed: { title?: string; reason: string }[] }`
  - `type ScribeTools = { verify: (l: License) => Promise<LicenseVerdict>; payOut: (artist: ArtistId) => Promise<Payout | null> }`
  - `type ScribeEvents = { check: (c: { hash: string; result: LicenseVerdict }) => void; payout: (p: Payout) => void }`
  - `type Scribe = (facts: ScribeFacts, on: ScribeEvents) => Promise<{ model: string; recap?: string }>`. It never rejects.
  - `llmScribe(agent: ModelAgent, tools: ScribeTools): Scribe`, running `runLoop({ maxSteps: 10, totalMs: 90_000 })`.
    - Prompt: the script, then `L1`…`Ln` as `title by artist (artist id <id>), <xlm> XLM`, the passed items, the checks so far and the payouts so far. No hashes.
    - Tools:
      - `verify { licenseId: enum L-ids }`
      - `pay_out { artistId: enum of artist ids in the reel }`
      - `finish { recap }`
    - Guard: `pay_out` is refused (`pay_out <id>: refused by code, …`), and `tools.payOut` is not called, unless that artist has at least one license in this reel, every one of them returned `verified`, and the artist was not already paid in this run.
    - A thrown `payOut` gives the line `pay_out <id>: claim failed` and the loop continues.
    - A `payOut` that returns null (the button claimed first, or nothing was pending) gives the line `pay_out <id>: nothing to claim`. Nothing is added to `payouts`, so `scribePaidAll` stays false and the button stays shown.
    - `finish` with a recap outside 1 to 400 characters is refused, which costs a step.
- Produces, in `verify.ts`: `verifyLicense(l: Pick<License, 'hash' | 'artistAddress' | 'price'>, d: { deviceHash: string; payees: Record<ArtistId, string>; operations?: FetchOperations; tries?: number; delayMs?: number }): Promise<LicenseVerdict>`.
  - `verified`: `readLicense` matches both `address === artistAddress` and `amount === price`.
  - `mismatch`: operations exist but don't match.
  - `null` operations or a throw: retry, by default `tries: 6` with `delayMs: 2500`, about 15 s. Then return `not_found`. It never throws.
- Produces, in `claim.ts`: `claimArtist(noir, artists, id: ArtistId): Promise<Payout | null>`. It returns null when nothing is pending or on `NothingToClaim`, and rethrows other errors. `payOutArtists` calls it per artist, with the same behaviour as today.
- `runJob`: `scribe?: Scribe`. The Scribe runs only when the reel licensed at least one asset.
  - Set `job.scribe = { model: d.agents?.scribe ?? '', checks: [], payouts: [] }` before it runs. The events push into those arrays as they happen.
  - Then set `job.scribe.model` to the returned model, and `job.recap = '<model>: <recap>'` when there is one. All of this happens before `status = 'done'`.
  - **No trace rows:** a row after `done` would bring AGENT WORKING back.
- `index.ts`: `payOut: async (id) => { const p = await claimArtist(noir, artists, id); clearBalances(); return p }`. This calls the reassigned `let clearBalances` at the time of the claim.

- [ ] **Step 1: Write the failing tests.**
  - `scribe.test.ts` uses `fakeModel` and fake tools.
    - `'verifies, pays out the verified artists and writes the recap'`: expect `payOut` called for each artist, events in order, and a recap returned.
    - `'pay_out of an unverified artist is refused by code'`: verify returns `not_found`. Expect `payOut` not called and the next prompt to contain `pay_out lowtide: refused by code`.
    - `'pay_out of an artist with no license in this reel is refused'`: `fern` in a reel without sfx.
    - `'an artist with one verified and one mismatched license is held back'`: two Kestrel licenses.
    - `'not_found then verified, then the payout goes through'`.
    - `'paying an artist twice is refused'`.
    - `'a payOut that returns null records nothing to claim and adds no payout'`.
    - `'a recap over 400 characters is refused and the Scribe writes it again'`.
    - `'a dead model pays nobody and returns no recap'`: `{ status: 500 }` gives `recap` undefined and no `payOut` calls.
  - `verify.test.ts`:
    - `'verifyLicense: matching payee and amount is verified'`
    - `'a wrong amount is a mismatch'`
    - `'404 then found is verified'`
    - `'Horizon 5xx is retried, then not_found'` (`tries: 3`, `delayMs: 0`, expect 3 calls)
  - `claim.test.ts`:
    - `'claimArtist claims only that artist'`
    - `'claimArtist returns null on nothing pending and on NothingToClaim'`
  - `runner.test.ts`, replacing the two old scribe tests:
    - `'the Scribe's checks and payouts land on the job live, and the recap before done'`
    - `'no Scribe, or one that returns nothing, leaves summary and status as today, with no scribe rows in the trace'`
- [ ] **Step 2: Run them.** Run `npx vitest run packages/agent/src/scribe.test.ts apps/server/src`. Expected: FAIL.
- [ ] **Step 3: Implement.** Write the code above, plus the Scribe part of `check-agents.ts`: `llmScribe` with fake tools (`verify` returns `verified`, `payOut` returns a fake payout) on one DEMO license. It prints the recap and payouts.
- [ ] **Step 4: Verify.** Run `npm test` and `npx tsc -p tsconfig.json --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: Scribe agent verifies licenses on Testnet, pays out verified artists, writes the recap`.

### Task 6: The Auditor agent (cut at 10:00 AM if not solid)

**Files:**
- Modify:
  - `packages/agent/src/auditor.ts` (replace `llmAuditor`)
  - `packages/agent/src/run.ts`
  - `packages/agent/src/client.ts` (delete `askTool` and `parse` if no caller is left)
  - `packages/shared/src/types.ts` (remove `Decision.note`)
  - `apps/server/src/runner.ts`
  - `apps/server/src/index.ts`
  - `scripts/check-agents.ts` (Auditor part)
  - `scripts/demo.ts:49-50` (`llmAuditor({ cfg: auditorCfg }, payees(artists))`; the log line prints `d.audit` instead of `d.note`)
  - `apps/web/src/ReelView.tsx:101` (delete the `d.note` line). This task owns removing `note` everywhere, so if it's cut, the old note Auditor keeps working unchanged.
- Test:
  - `packages/agent/src/auditor.test.ts` (rewrite)
  - `apps/web/src/reelview.test.ts`:
    - delete `'an Auditor note shows under its decision…'`
    - in `'model text is escaped'` and `'the receipt carries neither…'`, drop the `note` fixture and keep the recap
  - `packages/agent/src/agent.test.ts` (replace `describe('auditor')`)
  - `packages/agent/src/client.test.ts` (delete `describe('askTool')` and the askTool-only describes, keeping `agentConfig` and `runLoop`)
  - `apps/server/src/runner.test.ts` (rewrite `'an auditor given to runJob explains the merchant's overcharge'` as a veto on the job trace)

**Interfaces:**
- Consumes: `runLoop`, `ModelAgent` (Task 3); `AuditVerdict` (Task 1); `Outcome` (Task 2); `outcomeLine` (Task 4).
- Produces, in `auditor.ts` (replacing `AuditCtx`, the old `Auditor` and `llmAuditor`):
  - `type QuoteFacts = { assetId: string; title: string; quoted: string; payee: string; budgetLeft: string }`. Prices are XLM strings, and there is no listed price.
  - `type Auditor = (q: QuoteFacts) => Promise<AuditVerdict | null>`. It never rejects, and null means rules.
  - `llmAuditor(agent: ModelAgent, payees: Partial<Record<ArtistId, string>>): Auditor`, running `runLoop({ maxSteps: 4, totalMs: 20_000 })`.
    - `lookup { assetId: enum of all ASSETS ids }` answers `<id>: listed <xlm> XLM, artist <name>, account <payees[artist] ?? 'unknown'>`.
    - `approve { reason }` and `veto { reason }` end the loop. A reason outside 1 to 200 characters is refused, which costs a step.
- In `run.ts`, `Outcome.kind` gains `'veto'`. The `paidFetch` callback runs in the order quote → `p.auditor` → `decide` → card → pay.
  - **Veto:** log `skip`, with `reason: 'vetoed by the Auditor'`, plus `audit`, and return `veto`. In rules mode, a veto counts as passed, so the lane's next asset is tried. Change `runRules`'s passed test to `kind === 'skip' || kind === 'veto'`.
  - **Approve:** carry `audit` on whatever `decide`, the card or the payment logs next.
  - `outcomeLine` adds `<id>: vetoed by the Auditor: <reason>`.
- `runAgent` and `runJob` take `auditor?: Auditor`. In `index.ts`: `llmAuditor({ cfg: auditorCfg }, artistPayees)`.

- [ ] **Step 1: Write the failing tests.**
  - `agent.test.ts`, `describe('Auditor agent')`, using plain `Auditor` functions:
    - `'a veto skips the overcharge before decide.ts and the lane's next asset is bought'`: a rules run with the veto on `b-market` buys `b-food`. The `b-market` decision is `{ action: 'skip', reason: 'vetoed by the Auditor', audit: { verdict: 'veto' } }`.
    - `'an approve for an overcharge is still skipped by decide.ts'`: an always-approving Auditor. The licenses and authorizations equal a run with no Auditor, and `b-market` has reason `quote 0.18 above listed 0.12 XLM` with `audit.verdict === 'approve'`.
    - `'an approve for the exclusive is still refused by the card'`: `x-crown` is `refused`, `over_limit`.
    - `'an Auditor with no verdict changes nothing'`: `test.each` over returning null and over a fake-model Auditor that returns 500, garbage, or `lookup` forever. The result, the authorizations and every `reason` equal the base run, and no decision has `audit`.
    - `'the Planner sees the veto'`: a Planner run plus a veto. A prompt contains `b-market: vetoed by the Auditor: <reason>`.
  - `auditor.test.ts` (fake model):
    - `'lookup returns listed price, artist and account'`
    - `'veto and approve come back labelled with the routed model'`
    - `'a reason over 200 characters is refused'`
    - `'the prompt carries the quote and budget but not the listing or the cap'` (no `listed`, no `/\bcap\b|limit|per[- ]payment/i`)
    - `'step cap or dead model returns null'`
- [ ] **Step 2: Run them.** Run `npx vitest run packages/agent apps/server`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Write the code above, delete `askTool`, update `runner.ts` and `index.ts` wiring, and write the Auditor part of `check-agents.ts` (the Night Market quote, `quoted '0.18'`, `payee` = lantern's fake account in `payees`). Then run `grep -rn "\.note\b\|askTool\|AuditCtx" packages apps scripts`. Expected: no hits outside `FrameSpec.note` in `apps/web/src/reel`.
- [ ] **Step 4: Verify.** Run `npm test` and both `tsc` runs. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(agent): Auditor agent reviews each quote and can veto it`.

### Task 7: The job page shows who took each step

**Files:**
- Modify:
  - `apps/web/src/ReelView.tsx`
  - `apps/web/src/jobState.ts`
  - `apps/web/src/JobPage.tsx` (payout list fallback)
  - `apps/web/src/reel/frames.ts` (`reelFrames`)
  - `apps/web/src/styles.css`
- Test: `apps/web/src/reelview.test.ts`, `apps/web/src/jobState.test.ts`, `apps/web/src/reel/frames.test.ts`

**Interfaces:**
- Consumes: `Decision.pick`, `Decision.audit`, `JobView.agents`, `JobView.scribe`, `JobView.recap` (Task 1).
- Produces, in `jobState.ts`: `scribePaidAll(job: JobView): boolean`. True when `job.licenses` is non-empty and every license's `artist` name appears in `job.scribe?.payouts`.

**What the page must show:** layout is the builder's call within `DESIGN.md`.
- On each asset decision row:
  - `Planner · <pick.model>` with `pick.why`, or `Planner · rules`.
  - When `audit` is set, `Auditor · <model>` with `approved` or `vetoed` and its reason. When `job.agents?.auditor` is set and a quote row has no `audit`, show `Auditor · rules`.
  - The card's verdict: the existing refusal reason, or `card ok` on paid rows.
- **Caught banner:** the existing skip banner also matches `audit?.verdict === 'veto'`, and then reads `Caught by the Auditor.` with the asset and reason.
- **License sheet:** each row shows its Scribe result (`verified`, `mismatch`, `not found`) when `job.scribe` has one.
- **Payouts:** the sidebar lists `payout.payouts ?? job.scribe?.payouts`, each with the existing `Hash` (tx link).
- **Pay out artists button:** hidden when `scribePaidAll(job)`, shown otherwise.
- **Exclusive frame and plan chips:** when `job.agents?.planner` is set and the trace has no `exclusive` decision, leave out the exclusive frame and the exclusive plan chip. A finished Planner reel must not show a blank exclusive frame beside LICENSED. The Sample reel and rules mode stay as they are. `reelFrames` gains an optional third parameter, `o?: { dropUnusedExclusive?: boolean }`.
- **Legend:** shown when `job.agents` is set. One entry per agent: the model, or `off`.
**Test ledger for `reelview.test.ts`:**
- Task 6 already removed the `note` tests.
- Extend `'model text is escaped'` and `'the receipt carries neither…'` so they also put the text in `audit.reason` and `pick.why`.
- Keep the rest.

- [ ] **Step 1: Write the failing tests.**
  - `reelview.test.ts`:
    - `'a Planner pick shows its model and why, and a rules pick says rules'`
    - `'a veto shows the Auditor, its model and reason, and the caught banner'`
    - `'an approve shows next to the card refusal'`
    - `'each license shows its Scribe result and each Scribe payout its tx link'`
    - `'the legend lists each agent's model or off, and is absent on the sample'`
    - `'model text in pick.why and audit.reason is escaped'`
    - `'the receipt carries no pick, audit or recap text'`
  - `frames.test.ts`: `'a Planner reel that never tried the exclusive has three frames; rules and sample reels keep four'`.
  - `jobState.test.ts`:
    - `'scribePaidAll is true only when every artist in the reel was paid'`, covering a held-back artist, no scribe, and no licenses.
- [ ] **Step 2: Run them.** Run `npx vitest run apps/web`. Expected: FAIL.
- [ ] **Step 3: Implement** within `DESIGN.md`. No new dependencies, and no Stellar SDK import.
- [ ] **Step 4: Verify.** Run `npx vitest run apps/web`, `npx tsc -p apps/web/tsconfig.json --noEmit` and `npm -w @clippass/web run build`. Expected: PASS. Then check by eye: render the sample at `/sample` in the dev server, and a fixture job with all three agents.
- [ ] **Step 5: Commit.** Message: `feat(web): job page names the agent and model behind each step`.

### Task 8: Docs

**Files:**
- Modify:
  - `README.md`
  - `PRODUCT.md`
  - `docs/submission/write-up.md`
  - `docs/submission/demo-script.md`
  - `docs/submission/demo-script-velo-noir.md` (untracked; edit only)
  - `.env.example`
  - `packages/shared/src/catalog.ts:45` (the `MIN_JOB_BUDGET` comment only; the value stays `20_000_000n`)

- [ ] **Step 1: The owner's Auditor model.** In `.env.example`, set `AUDITOR_URL=https://openrouter.ai/api/v1` and `AUDITOR_MODEL=nvidia/nemotron-3.5-lightning:free`. In the README, say the Auditor's free route allows 50 requests a day, and that a reel past the limit falls back to the rules.
- [ ] **Step 2: README.**
  - Replace step 2, step 5's Auditor sentence and step 8's Scribe sentence.
  - Add `## What makes each model an agent`. For each agent, give its goal, tools, loop, effect and guardrails, then the code fallback and the card cap. Use the spec's definition: a goal, a choice of tool, a real effect, seeing the result, deciding when done.
  - Rewrite "Every reel also tries a 2 XLM exclusive", and give the new reason for the 2 XLM minimum budget: it makes the exclusive affordable, so if the Planner tries it, the card refuses it rather than the budget.
- [ ] **Step 3: `PRODUCT.md`.** Update the success criterion (line 15), line 19 ("refused on every run"), line 38 and principle 3. The refusal stays the hero when it happens, and the Sample reel always shows it.
- [ ] **Step 4: Submission docs.** In all three docs, rewrite the exclusive lines and the "agent tries a 2 XLM track" lines.
- [ ] **Step 5: Verify.** Run `npx vitest run scripts/readme-links.test.ts`. Expected: PASS. Then run `grep -rn "every run\|every reel" README.md PRODUCT.md docs/submission`, and expect no claim that the refusal happens on every live reel.
- [ ] **Step 6: Commit** every file except `demo-script-velo-noir.md`. Message: `docs: the three models as agents; the exclusive is the Planner's choice`.

### Task 9: Freeze checks and the live run

- [ ] **Step 1: Definition of Done.** Run the four DoD commands. Expected: all pass. Paste the tail of each output into the report.
- [ ] **Step 2: Agent check.** Run this before 8:00 AM Dec 12, because the Auditor's daily quota resets then. Run `npm run agents:check` once. Expected: each configured agent prints `ANSWERED` with a forced tool call. Record each `<Agent>: … tokens` line.
- [ ] **Step 3: One local Testnet reel with all three agents.**
  - Start the server with `DEV_ROUTES=1` (`npm run dev:server`), and start one job through the dev route with `DEMO_SCRIPT`.
  - Expected:
    - the job reaches `done`
    - the trace shows Planner picks
    - the Night Market quote is vetoed, or skipped by code
    - the Scribe verified each license and paid at least one artist
    - the server log shows one loop line per agent
  - Run this before 8:00 AM Dec 12, which is the Auditor's quota reset. A reel uses about 10 of its 50 daily requests. **No test reels after 3:00 PM Dec 12.**
- [ ] **Step 4: Record the measured numbers.** Add each agent's tokens and steps from Step 3 under the spec's Constraints, so the quota numbers are measured, not guessed. Commit with the message `docs: measured tokens per agent from one Testnet reel`.
- [ ] **Step 5: Hand the owner their TODO** from the spec:
  - set `PLANNER_*`, `AUDITOR_*` and `SCRIBE_*` on Render by 12:00 PM Dec 12
  - check the Free limits at console.groq.com/settings/limits
  - update the Judge QA PDF
  - deploy from a `git archive HEAD` export
  - make no test reels after 3:00 PM
