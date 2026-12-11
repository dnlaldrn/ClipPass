# Planner, Auditor and Scribe become agents

Status: draft for the owner's approval, 2026-12-11. Nothing is built.
Supersedes the anti-goals and safety properties of `2026-12-09-llm-agents-design.md`. Its client, config and fail-soft rules still apply.

## Deadline, build order and cut lines

Judges look at **Sat Dec 12, 7:00 PM (UTC+8)**. Each agent ships on its own, behind its own key, with the code fallback. Whatever is finished at freeze is what gets demoed.

| When | What |
|---|---|
| Dec 11, evening | Shared loop client, then the **Planner** agent (the agentic payment itself). Tests. |
| Dec 12, by 9:00 AM | **Scribe** agent (verify, pay out, recap). |
| Dec 12, by 11:00 AM | **Auditor** agent (veto). Job page and docs. |
| **Dec 12, 12:00 PM** | **Code freeze.** Definition of Done passes. Merge. |
| 12:00 to 3:00 PM | Owner sets the agent env vars on Render. Deploy Render and Vercel from a `git archive HEAD` export. One live Testnet reel on the live site. |
| 3:00 to 7:00 PM | No more heavy model testing, so the quotas are full for the judges. |

**Cut lines.** If the Auditor isn't solid by 10:00 AM, ship without it: `decide.ts` still catches the overcharge and the Planner adapts to the skip. If the Scribe's payout isn't solid by 9:00 AM, ship the Scribe with verify and recap only and keep the "Pay out artists" button.

## Intent

The judges are judging agentic payment. Today the three models fill blanks: the Planner picks two tags once, the Auditor writes a sentence, the Scribe writes a recap, and code makes every money decision. The owner wants judges to see real agentic payment: models that choose what to buy, block a bad payment and pay the artists, with code and the Noir card as guardrails and code as the fallback.

A model counts as an agent here when it has a goal, chooses its next action from tools, the action has a real effect, it sees the result, and the result shapes its next choice until it decides it is done. The README must say this for each agent (see Write-up).

## Goals

- **Planner:** chooses each asset to buy, sees each outcome (paid, skipped, vetoed, refused by the card) and decides the next move or to finish.
- **Auditor:** reviews each quote before payment and may veto it.
- **Scribe:** verifies each license payment on Stellar Testnet, pays out the artists whose licenses verified, and writes the recap from what it checked and paid.
- Each step on the job page names the agent and model that took it, and says "rules" where code took it.
- With no key, or on any model failure, the reel still finishes on the code rules.

## Non-goals

- No model approves a payment on its own. Code and the card still decide every payment (see Safety).
- No change to `decide.ts`, `paidFetch.ts`, the merchant, the verifier, the Noir policy or the catalog.
- No new model provider or paid API.
- No per-agent UI redesign beyond what's needed to show the steps (`DESIGN.md` governs).
- Jobs stay in memory, as today.

## Anti-goals (a failure even if it works)

- A model gets money past `decide.ts`, the card check or the Scribe's verify guard.
- A model call between a quote and its payment runs long enough to expire the 2-minute quote.
- Testing on Dec 12 uses up a quota the judges' runs need.
- A key appears in the repo, a log line, a test fixture or the web bundle. Gemini, Gemma, `auto` or fusion routes are used anywhere.

## Decisions made by the owner

1. **Approach:** a model picks the asset (option 2). Code checks and the card cap still have the final say. Code-based picking stays as the fallback.
2. **The exclusive (option b):** the Planner sees Neon Crown (exclusive rights, 2 XLM) as a music option and decides whether to try it. If it tries, the card refuses `over_limit` and the Planner sees that. If it doesn't, the live reel shows no refusal. The recorded Sample reel still shows it. This changes `PRODUCT.md` principle 3 and the success criterion (see Docs).
3. **All three become agents.** No helper-only roles.
4. **The Scribe both verifies and pays out**, and the button stays as the fallback.
5. **The Auditor runs on Nemotron on OpenRouter, free** (`nvidia/nemotron-3.5-lightning:free`, decided Dec 11). That allows 50 requests a day, about 5 reels, and the counter resets at 8:00 AM UTC+8. All Auditor live testing happens before 8:00 AM Dec 12. After that, the day's quota is for the one live-site reel and the judges. Once the quota runs out, the Auditor answers 429 with a reset hours away, so it gives up at once and the rules decide.

## Constraints

- Everything in `AGENTS.md`: testnet only, no secrets, web bundle without the Stellar SDK, Definition of Done (`npm test`, both `tsc` runs, web build).
- **Measured on Dec 11** (spike: 5 Scribe loop runs on `openai/gpt-oss-120b`, Groq, fake tools):
  - 5 of 5 made the right decisions, including holding back an unverified artist.
  - 7,300 to 8,800 tokens per run when the full conversation is re-sent each step, which is about one model's whole per-minute token budget.
  - Back-to-back runs waited 16 to 51 s on 429s. A fresh run took 7 s.
  - Run 4 had 3 malformed tool calls (`400 tool_use_failed`) before it worked.
- **Measured on Dec 11, one local Testnet reel with all three agents** (job cb0c09b0, demo script, 2.5 XLM). It licensed 3 assets from 3 artists for 0.31 XLM, the Auditor vetoed Night Market Lights, and the Scribe verified 3 of 3 and paid all 3 artists. The purchases took 36 s.
  - Planner (`gpt-oss-20b`): 5 steps (4 buys, then finish), 3,103 tokens.
  - Auditor (`nemotron-3.5-lightning:free`): 4 quotes × 2 steps, 6,468 tokens. **8 of the 50 daily requests per reel**, so about 6 reels a day.
  - Scribe (`gpt-oss-120b`): 7 steps (3 verify, 3 pay_out, finish), 3,200 tokens.
  - Each Groq model uses well under its 8,000 tokens a minute per reel.
- **Found on the first live check (Dec 11) and fixed:**
  - At their default reasoning effort, the gpt-oss models reasoned past 4,096 tokens on the Planner's prompt and never called a tool, so they are asked for `reasoning_effort: low`.
  - Shown their own results again in the rebuilt prompt, the Auditor and Scribe repeated their first tool, so each tool is offered only while there is something left to do.
- **Groq** (public table, may show the Developer plan; exact Free numbers are at console.groq.com/settings/limits). `gpt-oss-20b` and `gpt-oss-120b`: 30 requests/min, 1,000/day, 8,000 tokens/min, 200,000 tokens/day each. Limits are per organization **per model**. The daily request bucket refills continuously (`x-ratelimit-reset-requests` showed 1m26s for one request, which is 86,400 s / 1,000), so use tonight is mostly back by 7 PM tomorrow, but use on Dec 12 is not. `tool_choice: "required"` works on both gpt-oss models. `qwen/qwen3.8-27b` on Groq answered a forced tool call with `400 tool_use_failed` in one try, so it is not used.
- **OpenRouter free models** (today's Auditor: `nvidia/nemotron-3.5-lightning:free`): 20 requests/min, and **50 requests/day** for accounts with under 10 credits purchased. The owner's key reports `limit 50, remaining 47`. Forced tool calls work.
- Quotes expire after 2 minutes. Jobs run one at a time.
- Horizon may not have a payment for a few seconds after it confirms.

## Approaches considered

- **Write-up only.** Rejected: a judge asking where the AI decides gets "it picks a tag".
- **A model picks the asset, code and card guard it.** Chosen.
- **One model runs the whole reel with a pay tool.** Rejected: a model would approve payments, and free-route reliability is a live-demo risk.

For token cost:
- **Keep appending the chat history (spike).** Rejected: the cost per step grows, and one run fills the per-minute budget.
- **Build each step's prompt fresh from the current state.** Chosen: goal, budget left, what's done, a one-line history of outcomes, and the open choices. The cost per step stays roughly flat. It is still an agent: it sees every result through the state and picks the next move.

## Design

### Model per agent (my call; flag if wrong)

| Agent | Model | Why |
|---|---|---|
| Planner | `openai/gpt-oss-20b`, Groq (as today) | Runs during purchases. Its own bucket. |
| Auditor | `nvidia/nemotron-3.5-lightning:free`, OpenRouter (owner's choice, decision 5) | Its own bucket, 50 requests a day. |
| Scribe | `openai/gpt-oss-120b`, Groq (as today) | Proven by the spike. |

Today's local `.env` has the Auditor on OpenRouter `nvidia/nemotron-3.5-lightning:free`. `.env.example` still shows Groq `gpt-oss-20b`. The options for the Auditor:
- **Nemotron on OpenRouter, plus 10 purchased credits:** its own bucket, 1,000 requests/day. Costs the owner $10.
- **Nemotron on OpenRouter, free:** its own bucket, but 50 requests/day, which is about 5 reels. The counter resets at 00:00 UTC (8:00 AM UTC+8).
- **`gpt-oss-120b` on Groq:** free, but it shares the Scribe's 8,000 tokens a minute. The Auditor's last call and the Scribe's first call land in the same minute, and so do one reel's Scribe and the next reel's Auditor. Expect 429 waits, and some Auditor steps falling back to rules on back-to-back reels.

Nothing in the code depends on which one is chosen.

### Shared loop client (`packages/agent/src/client.ts`)

A new `runLoop` next to `askTool`. Each step: build the prompt from the current state, call the model with the agent's tools and `tool_choice: "required"`, run the chosen tool through the caller's code, and feed the result into the next state. It stops when the model calls its finishing tool, at the step cap, or at the deadline.

- 429: wait the time the provider sends back (`retry-after` on Groq; `Retry-After` or `X-RateLimit-Reset` on OpenRouter), but only inside the agent's deadline. Otherwise give up.
- `400 tool_use_failed` and unparseable arguments: retry, up to 3 per loop. The spike needed exactly 3.
- Everything `askTool` already does carries over: banned-route check, `<think>` stripping, key-free errors, routed model name for labels.
- Every outcome the loop returns says how it ended (finished, step cap, deadline, error), so the caller can fall back to rules from that point.

### Planner agent (purchase loop in `packages/agent/src/run.ts`)

- **Goal in the prompt:** license one music track, one b-roll clip and one sound effect that fit the script and mood, within the budget. The prompt **does not mention the card's 1 XLM cap** (my call). The agent learns the cap the way a real agent would, from the card refusing it.
- **State each step:** script, mood, budget left, lanes filled, one line per earlier step (for example `b-market: skipped by code, quoted 0.18 above listed 0.12`), and the open candidates: every unused asset in an unfilled lane, with id, type, title, tags and listed price. Neon Crown is a music candidate.
- **Tools:** `buy(assetId, why)` and `finish(why)`. `assetId` is an enum of the open candidates.
- **Finishing early (my call):** `finish` is accepted only when every lane is filled, or when no open candidate fits the budget left. Otherwise the tool answers `lanes still open: …`, and that counts as a step. If the step cap is hit, the rules fill the open lanes. This keeps the "3 assets from 3 artists" success criterion.
- **Code guards (cannot be talked past):** the id must be an open candidate. One paid license per lane, and the exclusive counts as music. Every buy goes quote → Auditor → `decide.ts` → card check → pay. A card refusal other than `over_limit` stops the reel, as today. **Step cap: 10 model calls.**
- **Deadline:** 30 s per step, including 429 waits. The model picks before the quote is requested, so it can't expire a quote.
- **Fallback:** with no Planner, the reel runs today's rule plan unchanged (exclusive first, then `pick()`). If the Planner fails mid-reel (error, deadline, step cap), the remaining unfilled lanes run on `pick()` in rule order, and the exclusive is not retried. Each step after that shows "rules".

### Auditor agent (gate inside the `paidFetch` callback)

- **Order:** quote → **Auditor** → `decide.ts` → card check → pay. The Auditor must see the Night Market Lights overcharge before `decide.ts` does, or the veto never happens in the demo.
- **State:** the quote (asset id, title, quoted price, payee account) and the budget left. The listing is not in the prompt.
- **Tools:** `lookup(assetId)` returns the catalog's listed price, artist name and the artist's account. Then `approve(reason)` or `veto(reason)`. A run is normally 2 calls.
- **Effect:** a veto skips the asset, and the Planner sees `vetoed by the Auditor: <reason>`. An approval only lets the payment continue to `decide.ts` and the card, which can still refuse. **The Auditor can only block.**
- **Deadline:** 20 s per quote, including 429 waits, well under the 2-minute quote life. Step cap: 4 calls. With no verdict, code continues as today and the trace says "rules".
- The prompt doesn't mention the card cap, so it will likely approve Neon Crown at its listed 2 XLM, and the card refuses it.
- The Dec 9 one-sentence `note` on skips and refusals is replaced by the veto or approval reason.

### Scribe agent (after the purchases, in `apps/server/src/runner.ts`)

- **State:** the script, each license as a short id (`L1`, `L2`, `L3`: title, artist, price), the skips and refusals, verification results so far, and payouts so far. No 64-character hashes in the prompt. Code maps the ids to hashes.
- **Tools:**
  - `verify(licenseId)`: server code reads the transaction from Horizon with the existing `horizonOperations` and `readLicense`, and returns `verified`, `mismatch` or `not_found`. Code retries `not_found` for up to about 15 s before returning it, so Horizon lag isn't reported as a failure.
  - `pay_out(artistId)`: a new single-artist claim, split out of `payOutArtists`. **Guard in code:** refused unless that artist has at least one license in this reel and every one of them returned `verified`. It claims that artist's whole pending balance, including earlier reels, because the contract claims per artist.
  - `finish(recap)`: 2 to 3 sentences, at most 400 characters.
- **Deadline:** 90 s and 10 calls in total, including 429 waits, Horizon retries and up to 3 Testnet claims.
- **Effect and fallback:** payouts are recorded on the job and the balance cache is cleared. The "Pay out artists" button is hidden once the Scribe has paid out every artist in the reel, and shown in every other case (no key, failure, a held-back artist). `job.summary`, the plain code text, is unchanged and always shown.

### What the job page shows

The builder decides the layout within `DESIGN.md`. A judge must be able to see:
- which agent and model took each step, or "rules";
- the Planner's `why` for each pick;
- the Auditor's approve or veto with its reason;
- the card's verdict;
- the Scribe's verify result per license and each payout with its transaction link.

A small legend lists the three agents with their model, or "off".

### Safety (replaces the Dec 9 safety properties; tests must pin each one)

1. Every payment passes `decide.ts` and the Noir card check, whatever the Auditor says. A model can't name an asset outside the open candidates, buy a second asset in a filled lane, or run past the step cap.
2. The Auditor can only block. An "approve" for a quote `decide.ts` rejects is still skipped.
3. The Scribe can pay out only artists whose licenses in this reel all verified. Claims go to the artist's own account (contract-enforced, signed with that artist's key).
4. Any model failure (error, garbage, timeout, 429 beyond the deadline) moves that step to the rules, and the reel finishes.
5. No key in logs, errors, tests or the bundle. Config still rejects Gemini, Gemma, `auto` and fusion ids.

### Tests

All use fake `fetch` and scripted fake models. No live model calls in `npm test`.
- **Cheating models:** an unknown asset id, a second buy in a filled lane, endless steps, an Auditor approving an overcharge, a Scribe paying out an unverified artist. Code refuses each one.
- **Happy paths:** Planner adapts after a skip, a veto and an `over_limit` refusal. Auditor vetoes the overcharge. Scribe handles `not_found` then `verified`.
- **Fallback:** Planner fails at step 3 and the rules finish the reel. No keys means today's behavior, byte for byte, on the rule-mode tests.
- **429:** waits within the deadline, and gives up past it.
- Existing tests that assume the exclusive comes first or that `over_limit` appears stay valid for rules mode. Agent-mode tests must not assume either.

### Live checks before freeze (small, on Dec 11 evening where possible)

One `npm run agents:check`-style call per agent with forced tools. One full Testnet reel locally with all three agents. Record its tokens per agent so the quota numbers above are measured, not guessed. One reel on the live site after deploy.

### Write-up and docs

- README: replace step 2, step 5's Auditor sentence and step 8's Scribe sentence. Add a section **"What makes each model an agent"**: for each agent, its goal, tools, loop, effect and guardrails, plus the fallback and the card cap. Rewrite "Every reel also tries a 2 XLM exclusive" and the reason for the 2 XLM minimum budget.
- `PRODUCT.md`: the success criterion (line 15), line 19 ("refused on every run"), line 38, and principle 3. The refusal stays the hero when it happens and always shows in the Sample reel.
- `docs/submission/write-up.md`, `demo-script.md` and `demo-script-velo-noir.md` (untracked; owner's): change the exclusive and the "agent tries a 2 XLM track" lines.
- `.env.example`: the Auditor model line.
- The Judge QA PDF is the owner's file and can't be edited here. It goes on the owner's list.

### Owner's TODO (can't be done from here)

- By 12:00 PM Dec 12: set `PLANNER_*`, `AUDITOR_*` and `SCRIBE_*` (URL, KEY, MODEL) on Render. Change the Auditor in `.env` if the model choice above stands.
- Check the real Free limits at console.groq.com/settings/limits.
- Update the Judge QA PDF.
- No more test reels after 3:00 PM Dec 12.

## Left to the builder

The prompt wording. The exact state format. The `Decision` fields that carry agent, model and reason (keep `reason` as the code's reason). The job page layout within `DESIGN.md`. How `runLoop` is shaped inside `client.ts`. Whether the Scribe's tools live in `apps/server` (likely, since it holds the Noir client and artist signers) and get injected into the agent.

## My calls (flag if wrong)

- The Planner and Auditor prompts don't mention the card cap.
- Each step's prompt is built fresh from the state; the chat history isn't appended.
- Deadlines: Planner 30 s per step, Auditor 20 s per quote, Scribe 90 s in total. Step caps of 10, 4 and 10.
- `finish` is refused while lanes are open and affordable.
- One license per lane, and the exclusive counts as music.
- The Auditor replaces the Dec 9 note.
- Build order Planner, Scribe, Auditor, with the cut lines above.
