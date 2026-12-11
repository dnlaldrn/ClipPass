<div align="center">

<img src="docs/screenshots/start.png" alt="ClipPass" width="820"/>

![Stellar Testnet](https://img.shields.io/badge/Stellar-Testnet-7D00FF?style=for-the-badge&logo=stellar&logoColor=white)
![x402](https://img.shields.io/badge/pattern-x402-F5A25D?style=for-the-badge)
![Noir](https://img.shields.io/badge/Noir-agent--sdk_0.3.0-1E1A17?style=for-the-badge)
![Velo](https://img.shields.io/badge/Velo-checkout-1E1A17?style=for-the-badge)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white)

</div>

# 🎬 ClipPass

An AI agent for short-form creators that licenses stock media for each reel and pays every artist per use on Stellar Testnet, inside a card limit it cannot exceed.

**Live website:** https://clippass.vercel.app

**Demo video (2 min):** https://drive.google.com/file/d/1mu6MamAPaJziIpwkmjhGZtsRPoO5Isff/view?usp=drive_link

**Pitch deck:** https://canva.link/57e2wzvuxz13ape

**Team:** Daniel Aldreen Manjares (dnlaldrn), Gadiel Manalo (mvpwin)

---

## 😩 Problem

Short-form creators pay monthly stock media subscriptions, but many need only two or three assets a month. When a reel gets muted or demonetized over a music claim, they rarely have clean proof of what they paid for and when. Small artists earn tiny pooled royalties instead of being paid for each use.

## 💡 Solution

ClipPass gives an agent a constrained key on a Noir card. The owner sets the policy once: which key may spend, which asset, a cap per payment (1 XLM) and an expiry, all backed by an escrow. The creator pays a flat 1 XLM reel project fee through a Velo checkout, then the agent does the rest. It reads the script, plans one music track, one b-roll clip and one sound effect, and buys each one from a stock library that answers `402 Payment Required` with that asset's price. Each payment is made out to the artist's own Stellar account, and the transaction is the license receipt.

Every reel offers the agent a 2 XLM exclusive-rights track as a music option. That is above the card's 1 XLM cap, so if the agent tries it, you watch the card refuse it, and the agent buys a cheaper track instead. With the Planner model on, buying it is the model's own choice, so a live reel may skip it; the recorded Sample reel always shows the refusal. The minimum budget is 2 XLM so the exclusive stays affordable: if the agent tries it, the card refuses it, not the budget.

The agent also checks prices itself. The stock library deliberately quotes Night Market Lights at 0.18 XLM against its 0.12 XLM listing, and the agent catches it: the Auditor model vetoes it, or the code skips it. The card owner can switch the agent off at any time from the site with their own wallet ([Owner kill switch](#-owner-kill-switch)).

The demo in one line: "This reel uses 3 assets from 3 artists. Here is the payment proof for every one. When the agent tried an exclusive track, the card said no."

---

## 🤖 How the agentic payment works

1. **A human pays for the project, not the media.** `POST /api/jobs` checks the script (1 to 500 characters), the mood and the budget, then creates a Velo checkout session for the 1 XLM fee. When Velo's signed `payment.succeeded` webhook arrives, the server starts the agent. No human click ever triggers a Noir payment.
2. **The Planner chooses what to buy.** With `PLANNER_KEY` and `PLANNER_MODEL` set, a model is shown the script, the mood, the budget left, what has happened so far and every open candidate with its listed price. It calls `buy` for one asset or `finish`, sees the result (paid, skipped, vetoed, refused by the card) and chooses again ([planner.ts](packages/agent/src/planner.ts)). Code lets it buy only an open candidate, one license per lane, and refuses `finish` while a lane it can afford is still open. Without the Planner, or when it fails or runs out of steps, the rules fill the open lanes: the exclusive first (rules mode only), then music, one b-roll and one SFX, with script words matched to each lane's tags, so "rainy" matches `rain` ([plan.ts](packages/agent/src/plan.ts#L14)). Three paid lanes keep a reel to three on-chain payments, since each one waits for Stellar to confirm.
3. **The agent picks the cheapest match.** For each slot it ranks the unused assets by matching tags, then by price, and writes down why: "picked Wok Sizzle over Market Crowd: same match, 0.02 cheaper". It never licenses the same asset twice in one reel ([pick.ts](packages/agent/src/pick.ts#L6)).
4. **Each asset starts with a 402.** `GET /api/assets/:id` answers `{ quoteId, price, asset, merchant, network, expiresAt }`, where `merchant` is that artist's address. The quote is random, single use and valid for 2 minutes ([merchant.ts](apps/server/src/merchant.ts#L14)).
5. **The agent decides.** It skips anything over the remaining budget, or quoted above the catalog's listed price ([decide.ts](packages/agent/src/decide.ts#L5)), and tries the lane's next asset instead. Otherwise it asks Noir `checkPayment`. If the card would refuse (`over_limit`, `expired`, `insufficient_escrow`, ...), it logs the reason and does not pay. With `AUDITOR_KEY` and `AUDITOR_MODEL` set, the Auditor model sees each quote first. It can look the asset up in the catalog, then approve or veto. A veto skips the asset, and the lane's next asset is tried. An approve only lets the quote go on to these checks and the card, which can still refuse it ([auditor.ts](packages/agent/src/auditor.ts)).
6. **The agent pays the artist with its own key.** It calls `authorizePayment` to the artist's address with `keypairSigner(AGENT_SECRET)` and retries the request with `X-Payment: <tx hash>` and `X-Quote-Id` ([run.ts](packages/agent/src/run.ts#L80)).
7. **The library verifies through Noir.** The server watches `payment.authorized` events for our device. It accepts a proof only if the payment went to the artist named on the quote, the device matches, the amount is at least the quoted price, the event came from the payment_escrow contract, and both the tx hash and the quote are unused and unexpired ([verifier.ts](apps/server/src/verifier.ts#L32)). Then it returns the license.
8. **Artists collect.** An agent payment moves XLM from the card's escrow into the artist's pending balance inside the Noir contract. "Pay out artists" then claims each artist's pending balance with that artist's own key ([claim.ts](apps/server/src/claim.ts#L23)). With `SCRIBE_KEY` and `SCRIBE_MODEL` set, the Scribe model does this after the purchases: it reads each license payment back from Stellar Testnet, pays out each artist whose licenses in this reel all verified, and writes the recap from what it checked and paid ([scribe.ts](packages/agent/src/scribe.ts)). Code refuses a payout to any artist with a license that did not verify. The button stays for anything the Scribe did not pay out. The job page shows the license sheet (asset, artist, price, tx link and the Scribe's check), every step with the agent and model that took it, or "rules" where code did, and the recap. A finished reel also plays a 9-second vertical preview ([ReelPreview.tsx](apps/web/src/ReelPreview.tsx)) drawn from the clips it licensed.
9. **Anyone can verify a license.** The receipt page downloads each licensed file, and the Verify page takes any transaction hash. `GET /api/licenses/:hash` reads that transaction from Stellar Testnet (Horizon) and answers only if it is a successful Noir `authorize` call from this card in XLM. It names the artist and asset when payee and amount match one catalog listing ([verify.ts](apps/server/src/verify.ts#L30)). `GET /api/licenses/:hash/download` sends the demo file for that asset. The hash is the key, and hashes are public on-chain, so anyone who finds one can download. That is fine for mocked media and would need a buyer sign-in before real media.

All amounts are `bigint` stroops, converted only with the SDK's `toStroops` and `fromStroops`. Media is mocked by design. The catalog is 14 assets from 4 fictional studios ([catalog.ts](packages/shared/src/catalog.ts#L20)), each with a small demo file that ClipPass rendered itself; a paid license downloads it. Preview links use the reserved `clippass.example` domain. The payments are real Testnet payments.

---

## 🧠 What makes each model an agent

Here a model counts as an agent when it has a goal, chooses its next action from a set of tools, the action has a real effect, it sees the result, and that result shapes its next choice until it decides it is done. Each step's prompt is rebuilt from the reel's current state; the chat history is not re-sent. Each model must answer with a tool call ([client.ts](packages/agent/src/client.ts)).

| Agent | Goal | Tools | Effect | Guardrails in code |
|---|---|---|---|---|
| Planner | License one music track, one b-roll clip and one sound effect that fit the script and mood, within budget | `buy(assetId, why)`, `finish(why)` | Each `buy` starts a real 402 purchase. The Planner sees paid, skipped, vetoed or refused, and picks again | Only open candidates, one license per lane (the exclusive counts as music), `finish` refused while an affordable lane is open, 10 steps, 30 s per step |
| Auditor | Catch a bad quote before it is paid | `lookup(assetId)`, `approve(reason)`, `veto(reason)` | A veto skips the asset, and the Planner sees why | It can only block: an approve still goes through `decide.ts` and the card. 4 steps and 20 s per quote, well inside the 2-minute quote |
| Scribe | Close out the reel: check every license, pay the artists, tell the creator what happened | `verify(licenseId)`, `pay_out(artistId)`, `finish(recap)` | Reads each payment from Horizon, claims an artist's earnings on Testnet with that artist's own key, writes the recap | `pay_out` refused unless every license of that artist in this reel verified, never twice; 10 steps and 90 s in total |

**The card has the final say.** Neither the Planner nor the Auditor is told about the card's 1 XLM cap. The Planner learns it the way a real agent would: it tries the 2 XLM exclusive, Noir refuses `over_limit`, and the Planner sees that and buys something else.

**Code is the fallback.** On any model failure (an error, a malformed reply three times, a rate limit past the deadline, the step cap), that agent's step goes to the rules and the reel still finishes. With no keys at all, the reel runs exactly as the rules alone would run it.

---

## 🏗️ Architecture

```mermaid
flowchart LR
  user([Creator]) -->|script, mood, budget| web[apps/web: Vite + React]
  web -->|redirect| velo[(Velo checkout)]
  velo -->|signed webhook| server
  web -->|poll reel, balances| server
  subgraph server[apps/server: Express]
    jobs[Velo routes + job store]
    runner[Agent runner]
    library[Stock library API + verifier]
    watch[Noir watch, by device]
    payout[Balances + artist payouts]
  end
  jobs --> runner --> agent[packages/agent]
  agent -->|402 + X-Payment| library
  agent -->|checkPayment / authorizePayment to artist| noir[(Noir contracts, Stellar Testnet)]
  noir -->|payment.authorized| watch --> library
  payout -->|claim, one per artist| noir
```

There's a sequence diagram of one licensed asset in [docs/architecture.md](docs/architecture.md).

---

## 🔐 Noir integration

- **SDK:** `@noirx402/agent-sdk` 0.3.0, constructed as `new NoirAgentClient()` with no overrides.
- **Contracts:** the deployed 2026-10-24 Testnet contracts, which are the SDK's built-in defaults. The server and every script assert this at startup ([contracts.ts](packages/shared/src/contracts.ts#L10), [index.ts](apps/server/src/index.ts#L33)).
  - device_registry `CAC4KOLHDLDYDWBOKXNKRN5KVHO56PLOIFXDLTBUWGVN6GVDEB7FQHU5`
  - agent_registry `CCMZDSPTLX7IIJWCYEUM5DJUHOSOYSTHGK777S2TXZWEMC5ZZGPJ3EBV`
  - payment_escrow `CC7EAW5FNJEDBS7THM5IT6XIOHO4AOYMLXT3KSZ3HWUIKEACTW7E5BFS`

| SDK call | Where |
|---|---|
| `execute` → `registerDevice` | [scripts/setup.ts:55](scripts/setup.ts#L55) |
| `execute` → `registerAgent` (XLM SAC, 1 XLM cap, 30-day expiry) | [scripts/setup.ts:69](scripts/setup.ts#L69) |
| `execute` → `fundEscrow` | [scripts/setup.ts:77](scripts/setup.ts#L77) |
| `checkPayment` | [packages/agent/src/run.ts:72](packages/agent/src/run.ts#L72) |
| `authorizePayment` (payee = the quote's artist) | [packages/agent/src/run.ts:80](packages/agent/src/run.ts#L80) |
| `claim` (one per artist, signed by that artist) | [apps/server/src/claim.ts:14](apps/server/src/claim.ts#L14), used by [scripts/claim.ts:13](scripts/claim.ts#L13) and `scripts/demo.ts` |
| `getEscrowToken` (startup asset check) | [apps/server/src/index.ts:34](apps/server/src/index.ts#L34) |
| `getPendingBalance`, `getEscrowBalance` | [apps/server/src/claim.ts:62](apps/server/src/claim.ts#L62) |
| `watch` (`payment.authorized`, filtered by `deviceHash`) | [apps/server/src/noirWatch.ts:19](apps/server/src/noirWatch.ts#L19) |
| `getPolicy`, `getDeviceOwner` (is the agent switched on, who owns the card) | [apps/server/src/owner.ts:28](apps/server/src/owner.ts#L28), [apps/server/src/index.ts:48](apps/server/src/index.ts#L48) |
| `prepare`, `submit` (the owner's wallet signs `revokeAgent` or `registerAgent`) | [apps/server/src/owner.ts:35](apps/server/src/owner.ts#L35), [apps/server/src/owner.ts:52](apps/server/src/owner.ts#L52) |
| `execute` → `revokeAgent` (terminal version of the kill switch) | [scripts/revoke.ts:15](scripts/revoke.ts#L15) |

We use `watch`, so `startWebhookRelay` and `verifyWebhookSignature` aren't needed.

**SDK compatibility note.** SDK 0.3.0 throws away any RPC event without `inSuccessfulContractCall`. Stellar RPC v23 and later (Testnet runs v30) no longer send that field and only return events from successful calls. Without a fix, `watch`, `getEvents` and `startWebhookRelay` see nothing on Testnet today. [rpcShim.ts](apps/server/src/rpcShim.ts#L10) puts the flag back on the RPC response so the SDK's own decoder and `watch` work unchanged. Its test replays a real Testnet event to show both the bug and the fix ([rpcShim.test.ts](apps/server/src/rpcShim.test.ts#L1)).

---

## 🛑 Owner kill switch

The card owner can switch the agent off, and on again, from the site. Open the start page or a job page with `?owner` on the end (for example `https://clippass.vercel.app/?owner`) and a "Card owner" box appears with **Revoke agent** and **Restore agent**.

1. The server builds the `revokeAgent` or `registerAgent` transaction for the card owner's account (`POST /api/owner/prepare`).
2. The owner's Freighter wallet signs it. No owner key lives on the server.
3. The server checks that what came back is the same transaction it prepared, then submits it (`POST /api/owner/submit`).

`?owner` only decides whether the box is shown. The security is the signature: anyone can press the buttons, but only the owner's wallet can sign, and the Noir contract checks that signature. While the agent is revoked the card refuses its next payment, and checkout refuses to open, so a visitor is not charged the Velo fee for a reel that cannot run. The same switch from a terminal is `npm run revoke`; `npm run setup` restores the agent.

---

## 💳 Velo integration

- **SDK:** `@carts1024/velo-sdk` pinned to exactly `0.1.0-alpha.4`, server side only.
- **What Velo does:** it takes the human's 1 XLM reel project fee and tells the server when it is paid. It never touches the agent's license payments.
- **Checkout:** `velo.checkout.sessions.create` for the 1 XLM reel project fee, with an idempotency key per reel ([velo.ts:78](apps/server/src/velo.ts#L78)).
- **Status:** `velo.paymentIntents.retrieve`, used as a fallback when the webhook is late ([velo.ts:107](apps/server/src/velo.ts#L107)).
- **Webhooks:** `Velo.webhooks.verify` on the raw body. Bad signatures get a 400, and duplicates are dropped by `x-velo-delivery` and by event id ([velo.ts:120](apps/server/src/velo.ts#L120)). The client is constructed in [index.ts:38](apps/server/src/index.ts#L38).

---

## ⛓️ Testnet proof

One reel from `npm run demo` (script "Rain at a night market in Manila, street food sizzle, crowd chatter", mood chill, budget 2.5 XLM), recorded on Nov 7 with the rules planner. It predates the deliberate Night Market Lights overcharge (Nov 10): a fresh run now skips that clip at its 0.18 XLM quote and licenses the next b-roll instead.

License sheet, 3 assets from 3 artists, 0.35 XLM:

| Asset | Artist | Price | License tx |
|---|---|---|---|
| Low Tide Lo-fi (music) | Lowtide Loops | 0.18 XLM | [70bbd504…](https://stellar.expert/explorer/testnet/tx/70bbd5046ad853e82ec58cfec9d9eb739caa67e30244c3f1c82af9ec73823b29) |
| Night Market Lights (b-roll) | Paper Lantern Films | 0.12 XLM | [c447ac39…](https://stellar.expert/explorer/testnet/tx/c447ac39ac2554ea62965895dbe3f93e000aee6e94b7e7a8abd2539364ed8da5) |
| Wok Sizzle (SFX) | Foley Fern | 0.05 XLM | [ebe9a228…](https://stellar.expert/explorer/testnet/tx/ebe9a228a72ac51437f3f60957b3536b6d8f7bcabf6ba8d6b80b75e1c6a119ba) |

Neon Crown (exclusive rights, 2 XLM) was refused by the card policy (`over_limit`), so no transaction exists for it.

Artist payouts, each signed by the artist's own key. Each claim also collected earnings from earlier reels, so the amounts are larger than this reel's licenses:

- Lowtide Loops, 0.9 XLM: https://stellar.expert/explorer/testnet/tx/73afc85ed40164a9b658fa0fa4b6dd59460411b9cb8c86b9cfdad48489060683
- Paper Lantern Films, 0.45 XLM: https://stellar.expert/explorer/testnet/tx/7815d7e87fcc188b0833764309b35d254f9b8450d8c19e52c19959cd2b94fbb0
- Kestrel Studio, 0.08 XLM: https://stellar.expert/explorer/testnet/tx/ed06740e1436dab9a7584819167b34eb1489bd29b1bebeaf0da4900c14410292
- Foley Fern, 0.13 XLM: https://stellar.expert/explorer/testnet/tx/96029a4bd6285aab0ad390244d43613b0c0918630f69ccf897f66892ea8b5286

Artist accounts:

- Lowtide Loops: https://stellar.expert/explorer/testnet/account/GBLSA47JDN23GF6TGNQQLNOAQOWU7Y43EXGHNLPZY6MALYTCNLK2BQVK
- Paper Lantern Films: https://stellar.expert/explorer/testnet/account/GAGVLOURGZCBDHWT25URFH5J425LXMSCK5XZDW3P6UY64Z5BV4W3PC4C
- Kestrel Studio: https://stellar.expert/explorer/testnet/account/GA6ZWR7MMMXYRXO7YVFOZP4Z7BUM4ILLZFUGLFQDJEJGRXTWZTTQR4TA
- Foley Fern: https://stellar.expert/explorer/testnet/account/GB6VFK2RH5SKE4W4TBU5YM2UAARLUR676XOJ22LL3X5ITH4KSBVZFHLI

Card setup:

- registerDevice: https://stellar.expert/explorer/testnet/tx/3815d6413d3be7c49db9a11f92212c5ad1c49e50071cccbbf44d82b10d7d7b8c
- registerAgent: https://stellar.expert/explorer/testnet/tx/bb89266fe7e566a35e84f120434a9d38ddeeef571083f52b2f4dd0dda6e57e18
- fundEscrow: https://stellar.expert/explorer/testnet/tx/633ce0b13008c537086cd8b1b460772cd71d60bdba8d0b99b42d855d717d7007
- agent account: https://stellar.expert/explorer/testnet/account/GDH3XMBBEGNPBDSYU3GDUVV432P3PTY6GVQBSCKBKYVMVZHCHP47T2A5

---

## 📁 Repo structure

```
apps/web/        Vite + React site: start a reel, Library, Artists and per-studio pages, Activity, Verify, Sample reel, job page with reel preview, license sheet, receipts and downloads, artist payouts, owner kill switch
apps/server/     Express: stock library 402 API, Velo checkout + webhook, Noir watch, agent runner, artist payouts, catalog and activity feeds, license verify + download, owner kill switch; demo media in media/
packages/agent/  plan, pick, decide, paidFetch, runAgent (all Noir payment calls), optional Planner, Auditor and Scribe model agents (client, planner, auditor, scribe)
packages/shared/ asset catalog, artists, moods, contract IDs + assertion, XLM SAC, types, env reader
scripts/         setup.ts (rebuild Testnet state), claim.ts (pay out artists), revoke.ts (owner kill switch), demo.ts, check-agents.ts, render-media.ts
docs/            architecture, deploy, screenshots, design specs and plans
```

---

## 🚀 Run it locally

1. **Prerequisites.**
   - Node 24.22.1 or a later 24.x (`.nvmrc`).
   - Wallet: none to install. `npm run setup` creates the owner, agent and artist keys. To pay a real Velo checkout, you also need a Stellar Testnet wallet that holds the 1 XLM fee.
   - Testnet XLM: `npm run setup` gets it from friendbot.

2. **Install at the root.**

   ```bash
   npm install
   ```

3. **Copy `.env.example` to `.env` and fill it in.**

   ```bash
   cp .env.example .env
   npm run setup        # creates and funds the owner, agent and 4 artist accounts, registers the card, funds escrow; writes .env
   ```

   Then set `WEB_ORIGIN=http://localhost:5173` and add `VELO_API_KEY` and `VELO_WEBHOOK_SECRET`. The table below says where each value comes from. `npm run setup` is idempotent. Rerun it after a Testnet reset.

4. **Start it.**

   ```bash
   npm run dev:server   # API on :8787 (needs VELO_* and WEB_ORIGIN in .env)
   npm run dev:web      # site on :5173 (calls http://localhost:8787 unless VITE_API_URL is set)
   ```

   Other commands:

   ```bash
   npm test             # 259 unit tests in 43 files
   npm run demo         # one reel end to end on Testnet, then artist payouts; prints every link
   npm run claim        # pay out every artist with pending earnings
   npm run revoke       # owner kill switch from the terminal; npm run setup restores the agent
   npm run agents:check # ask each configured model agent one question and print whether it answered
   npm run media        # re-render the demo media in apps/server/media (needs ffmpeg; the files are committed)
   ```

   To try the site locally without a Velo checkout, set `DEV_ROUTES=1` in `.env`, give `VELO_API_KEY` and `VELO_WEBHOOK_SECRET` any placeholder value (the server won't start without them, and only the Velo checkout needs real ones), and open **Local testing** on the start page and click **Run Testnet reel without Velo**. That button exists only in the `npm run dev:web` build, never in production. You can also start a reel with `curl -X POST localhost:8787/api/dev/jobs -H 'content-type: application/json' -d '{"mood":"chill","budget":"2.5"}'` (the script defaults to the demo script). Reels run one at a time because they all pay with the same agent key.

---

## ⚙️ Environment variables

| Name | What it is | Where to get it |
|---|---|---|
| `OWNER_SECRET` | Card owner's Testnet secret key | Written by `npm run setup` |
| `AGENT_SECRET` | The agent's constrained key (server only) | Written by `npm run setup` |
| `ARTIST_LOWTIDE_SECRET`, `ARTIST_LANTERN_SECRET`, `ARTIST_KESTREL_SECRET`, `ARTIST_FERN_SECRET` | Each artist's account, which receives license payments and claims them (server only) | Written by `npm run setup` |
| `DEVICE_UID` | Demo card UID (no NFC hardware) | `npm run setup` picks one on a fresh clone and writes it to `.env` |
| `DEVICE_HASH` | SHA-256 of `DEVICE_UID`, the card's Noir ID | Written by `npm run setup` |
| `VELO_API_KEY` | Velo API key (server only) | Velo dashboard |
| `VELO_WEBHOOK_SECRET` | Velo webhook signing secret (server only) | Velo dashboard, webhook settings |
| `WEB_ORIGIN` | Public URL of the site (CORS, checkout return URLs) | `http://localhost:5173` locally, your Vercel URL when deployed |
| `VITE_API_URL` | API URL baked into the site at build time | Your Render URL. Without it the site calls `http://localhost:8787` |
| `DEV_ROUTES` | `1` turns on `POST /api/dev/jobs`, which starts a reel without a Velo checkout. Local only. Never set it on Render, because anyone could spend the card's escrow | Set it yourself in your local `.env` |
| `PORT` | Port the API listens on | Defaults to `8787` |
| `NODE_ENV` | Set to `production` on Render so error responses don't include stack traces | Render environment settings |
| `PLANNER_URL`, `AUDITOR_URL`, `SCRIBE_URL` | Base URL of each model agent's OpenAI-compatible endpoint. Overrides `FREELLMAPI_URL` | `.env.example` points the Planner and Scribe at Groq (`https://api.groq.com/openai/v1`) and the Auditor at OpenRouter (`https://openrouter.ai/api/v1`) |
| `FREELLMAPI_URL` | Address of a local freellmapi router, used when an agent has no `<NAME>_URL` | Defaults to `http://localhost:3001/v1` |
| `PLANNER_KEY`, `PLANNER_MODEL` | Planner agent: chooses each asset to buy (`.env.example`: `openai/gpt-oss-20b`). Either one empty: rules only. If it fails partway, the rules fill the open lanes | The provider's own key and a pinned model id |
| `AUDITOR_KEY`, `AUDITOR_MODEL` | Auditor agent: reviews each quote before payment and can veto it (`.env.example`: `nvidia/nemotron-3.5-lightning:free` on OpenRouter, which allows 50 requests a day; past that, each quote falls back to the rules) | Same |
| `SCRIBE_KEY`, `SCRIBE_MODEL` | Scribe agent: verifies each license on Testnet, pays out verified artists and writes the recap (`.env.example`: `openai/gpt-oss-120b`) | Same |

Each agent talks to an OpenAI-compatible endpoint: a provider directly (set `<NAME>_URL`, `<NAME>_KEY` and `<NAME>_MODEL`), or a freellmapi router on your machine. With no keys set, the reel runs on the rules alone. The script you type is sent to the Planner and Scribe's provider when those keys are set. `npm run agents:check` calls each configured agent once and prints whether it answered, without printing any key. A model id of `auto` or any Gemini or Gemma model is refused at startup. No model can approve a payment or raise a price: every payment still passes the code's checks and the card, and the Auditor can only block (see [What makes each model an agent](#-what-makes-each-model-an-agent)).

**Deploying:** see [docs/deploy.md](docs/deploy.md).

---

## 📸 Screenshots

Start page: the lane board shows each lane's top price against the card's 1 XLM limit.

![Start page](docs/screenshots/start.png)

A finished reel, started locally with the dev trigger: the license sheet with Testnet links, the exclusive refused by the card, and the agent's decisions.

![Job page](docs/screenshots/job.png)

---

## 🔭 What's next

- Real catalogs: let artists upload media and set their own per-use price.
- Several libraries competing on price for the same mood and scene.
- Persistent reels, so a server restart doesn't clear them.
- Upstream the RPC v23+ event fix to `@noirx402/agent-sdk`.

## 🙏 Credits

Built on [Noir](https://github.com/noirx402/noir) (`@noirx402/agent-sdk`), Velo (`@carts1024/velo-sdk`), the Stellar SDK (`@stellar/stellar-sdk`) and Stellar Testnet. x402 is the payment pattern. The site uses React, Vite and three.js, with Archivo and DotGothic16 from Fontsource. The server uses Express. Tooling: tsx and Vitest. The repo began as Tollbooth, a pay-per-call data agent; the demo card's `DEVICE_UID` keeps that name on purpose, because changing it would register a new device and escrow.
