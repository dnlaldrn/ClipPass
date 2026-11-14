# Feature ideas for the live pitch

Brainstormed on Nov 9, after submissions closed, for the live pitch (5 minutes plus 3 of Q&A). Check the finals rules before demoing anything built after the Nov 7 deadline: some events judge only the submitted commit.

Ranked by what they add on stage. Effort is a rough estimate for one developer.

| # | Feature | What judges see | Effort | Status |
|---|---|---|---|---|
| 1 | Agent catches an overcharge | A library quotes above its listed price. The agent refuses on its own and buys the next-best asset. | ~½ day | Built Nov 10 |
| 2 | Owner kill switch | Mid-reel, the owner revokes the agent. The next payment is refused by the Noir contract. | ~1 day | Built Nov 10 |
| 3 | Hosted model plans the reel | A real model reads the script on the live site and writes the reasons. | ~½ day | Idea |
| 4 | Artist's phone lights up | A judge scans a QR code to open a studio page that chimes when that studio is paid. | ~½ day | Built Nov 14 |
| 5 | Play the reel | A short preview built from the three licensed assets at the end. | ~1 day | Built Nov 14 |
| 6 | Verify a license | Paste a transaction hash and see which asset it licensed and which artist was paid. | ~1 day | Built Nov 14 |

Ideas 1 and 2 together tell one story, three layers of control: the agent's own judgment, the card's hard cap and the owner's kill switch.

## 1. Agent catches an overcharge

- **Gap today:** `decide.ts` already skips a quote above the catalog's listed price, but `merchant.ts` always quotes the listed price, so that check never fires. The only refusal a judge sees is the scripted 2 XLM exclusive, and the contract makes it, not the agent.
- **What it adds:** a second kind of "no", made by the agent's own rule. A skipped quote sends no transaction, so the reel takes no longer.
- **Note:** after a skip the run loop moves on to the next slot, so the agent must also try the next asset in the same lane, or the reel ends with two licenses instead of three.

**Built on Nov 10:**

- The library quotes Night Market Lights at 0.18 XLM against its 0.12 listing, on purpose (`apps/server/src/merchant.ts`). The catalog and the Library page keep the listed price.
- After its own skip (a quote above the listed price, or over budget), the agent tries the next unused asset in the same lane (`packages/agent/src/run.ts`). A card refusal or a failed payment still ends the lane.
- With the demo script, the agent skips Night Market Lights and buys Street Food Close-ups from Kestrel Studio instead, so the reel still licenses 3 assets from 3 artists.
- The job page adds "Caught by the agent. Night Market Lights: quote 0.18 above listed 0.12 XLM. The agent passed on it." The reel shows each lane's purchase, not its first decision (`apps/web/src/reel/frames.ts`).
- The pick reason now says "already tried in this reel", which stays true for an asset the agent skipped.
- The recorded sample reel is unchanged. It still shows the Nov 7 run, which bought Night Market Lights.

## 2. Owner kill switch

- **How:** the Noir SDK (`@noirx402/agent-sdk`) has an owner operation `revokeAgent({ deviceHash })`, run through `noir.execute(owner, ...)` like `registerAgent` in `scripts/setup.ts`. It also has `sweepOnRevoke` and an `agent.revoked` event.
- **What judges see:** the agent asks `checkPayment` before each payment. After a revoke, the contract refuses. The SDK's refusal reasons are `no_agent`, `wrong_agent`, `wrong_asset`, `invalid_amount`, `over_limit`, `expired` and `insufficient_escrow`. `no_agent` is the expected one, not yet tested.
- **Open checks (answered Nov 10):** which reason a revoked agent actually gets, whether running `registerAgent` again restores the agent so the demo can be reset, and keeping the revoke in the owner's hands only. A public button would let any visitor stop the agent.
  - A revoked card has no agent policy, so `checkPayment` answers `no_agent` (the SDK's `refusalReason`).
  - Re-registering restores the agent. Testnet shows `agent.revoked` at 11:23:42, `agent.registered` at 11:27:42 and `agent.revoked` at 11:28:27 on Nov 10 (UTC+8).
  - The revoke stays with the owner because the Noir contract accepts it only with the card owner's signature. The server never holds the owner key.

**Built on Nov 10:**

- **Terminal:** `npm run revoke` (`scripts/revoke.ts`) revokes with `OWNER_SECRET` from the local `.env` and prints the transaction link. `npm run setup` restores the agent, and also tops up the escrow when it holds less than 10 XLM.
- **Card owner box:** Revoke agent and Restore agent buttons, signed in Freighter. The box shows only when the address ends in `?owner`: on the start page (`/?owner`), in the job page sidebar and on the "reel not found" page. Hiding it keeps visitors' pages clean; the owner's signature is the security.
- **How the buttons work:** the server builds the transaction for the card owner's account, which it reads on-chain (`apps/server/src/owner.ts`). Freighter signs it, and the page checks first that Freighter is on the owner's account. The server then sends only a signed copy of a transaction it prepared, once, within 5 minutes, and keeps at most 20 unsigned requests. Restore re-registers the same agent: XLM only, 1 XLM per payment, valid for 30 days.
- **The agent stops:** a card refusal other than `over_limit` (such as `no_agent` or `expired`) applies to the whole card, so the agent ends the reel. The summary ends "Stopped: the card refused the agent (no_agent), so it made no more purchases." The job page adds "Stopped by the owner."
- **No paid dead reels:** while the agent is revoked, checkout refuses with "The card's agent is switched off right now, so no checkout opened. You were not charged." Low escrow (under 2 XLM) has its own message: "The card is out of funds right now".
- **Web dependency:** `@stellar/freighter-api` 6.0.1. It does not bring the Stellar SDK into the web bundle.

**Before demoing 1 and 2:**

- Deploy the server to Render and the site to Vercel. The live site has none of this until then.
- Import `OWNER_SECRET` into Freighter (the card owner's account starts with GAY4) and set Freighter to Testnet.
- Velo's return link drops `?owner`, so add it to the job page address by hand.
- Render's free plan sleeps after about 15 idle minutes and forgets every reel. If the agent is off when that happens, restore it from `/?owner` or with `npm run setup`.
- Not yet seen end to end: a live reel stopped by a revoke mid-run, with the "Stopped by the owner" line on screen.

## 3. Hosted model plans the reel

- **Gap today:** the live site plans with rules (`makePlan` in `packages/agent/src/plan.ts`), which match script words to tags. The optional model planner (`ollamaPlanner` in `packages/agent/src/llm.ts`) calls Ollama on `localhost`, so it only runs on a laptop. On stage, "which model reads the script?" has no good answer for the live site.
- **What it adds:** a second planner beside `ollamaPlanner` that calls a hosted model from the Render server. Same limits: tags only from each lane's list, music keeps the mood, the exclusive is never sent, and any failure falls back to the rules.
- **Cost (list prices, Oct 2026):** Claude Haiku 5.5 is $0.10 in and $0.50 out per million tokens, so well under 0.1¢ per reel. Claude Opus 5.5 is up to about 2¢ per reel. Prepaid credits with auto-reload off cap the spend.
- **Free option:** point `OLLAMA_URL` on Render at the laptop's Ollama through a tunnel. No code change, but the laptop must be on and the tunnel exposes Ollama publicly with no password.

## 4. Artist's phone lights up

- A studio page that polls that studio's pending earnings and plays a sound when they rise. Opened from a QR code on a slide, so a judge holds the artist's side of the story.

**Built on Nov 14:**

- `/artists/<id>` (`lowtide`, `lantern`, `kestrel`, `fern`), linked from each row on the Artists page (`apps/web/src/pages/Studio.tsx`). It shows the studio's pending earnings and its payments, and polls every 3 seconds.
- A payment to the studio's account that the page hasn't seen before plays the "paid" cue, vibrates the phone where supported, flashes the screen and shows "+0.12 XLM for Night Market Lights" for 4 seconds. The first load never chimes.
- "Listen for payments" unlocks sound and asks the phone to keep its screen on, because a locked phone stops polling.
- Not done: the QR codes. Make one per studio URL, such as `https://clippass.vercel.app/artists/kestrel`. With the demo script, Kestrel Studio is paid for Street Food Close-ups after the agent passes on the overcharged Night Market Lights, so its phone lights up.

## 5. Play the reel

- At the end of a reel, a short preview built from the three licensed assets, using the site's existing synthesized sound. The media stays mocked, and the page says so.

**Built on Nov 14:**

- "Play reel" sits beside the reel's headline once it is done, on the job page and on the sample reel (`apps/web/src/ReelPreview.tsx`). It opens a 9-second, 9:16 clip in a dialog.
- The picture comes from the licensed b-roll (rain, night lights, steam or a sunset, by asset id in `apps/web/src/reel/preview.ts`). The script runs as captions, and each licensed asset gets a lower third with its artist and price. Credits close the clip with the total paid.
- The sound is synthesized: a bed for the reel's mood, and the licensed effect (rain, whoosh, sizzle or crowd) when its lower third appears (`sound.score` in `apps/web/src/sound.ts`).
- The dialog lists every asset in the DOM and says the media is mocked. Under reduced motion the clip still steps through its cards, without movement.

## 6. Verify a license

- Paste a transaction hash. The page reads the transaction from Testnet and matches the payee and amount to the catalog, then shows which asset it licensed and who was paid. This answers the music-claim problem from the pitch.

**Built on Nov 14:**

- `/verify` (in the nav), with `?tx=<hash>` for a shareable link and a button that tries a sample reel payment (`apps/web/src/pages/Verify.tsx`).
- The server reads the transaction's operations from Horizon (`GET /api/licenses/:hash`, `apps/server/src/verify.ts`). Stellar RPC keeps only about 7 days, so the Nov 7 sample payments would no longer verify through it.
- A license payment is a successful call to the Noir escrow's `authorize` from this card, in XLM. The payee names the artist, and artist plus amount names the asset, the same match the Activity page uses.
- Anything else gets a plain answer: no such transaction on Testnet, or on Testnet but not a ClipPass license payment.
- The local `.env` holds a Foley Fern key (GC2B…) other than the README's (GB6V…). So locally, the Nov 7 Wok Sizzle payment verifies as a payment to an account that is not a ClipPass studio. Check which key Render uses before demoing that hash.

## Not before a pitch

- **Negotiating agents** (the library counter-offers through 402 quotes): new protocol work on the payment path.
- **Parallel agent keys** (several agents on one card to cut reel time): reworks how payments are sent.
