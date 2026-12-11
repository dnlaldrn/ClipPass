import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Velo } from '@carts1024/velo-sdk'
import { NoirAgentClient, keypairSigner, toStroops } from '@noirx402/agent-sdk'
import { assertTestnetContracts, readEnv, XLM_SAC } from '@clippass/shared'
import { createApp } from './app'
import { JobStore } from './jobs'
import { veloRouter, type CardCheck } from './velo'
import { QuoteStore } from './quotes'
import { createVerifier } from './verifier'
import { merchantRouter } from './merchant'
import { startPaymentWatch } from './noirWatch'
import { runJob, createJobQueue } from './runner'
import { agentConfig, llmAuditor, llmScribe } from '@clippass/agent'
import { devRouter, devRoutesEnabled } from './dev'
import { claimArtist, claimRouter } from './claim'
import { restoreSuccessFlag } from './rpcShim'
import { loadArtists, payees } from './artists'
import { catalogRouter } from './catalog'
import { ActivityLog, activityRouter } from './activity'
import { ownerRouter } from './owner'
import { verifyLicense, verifyRouter } from './verify'

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url))
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv) // local dev only; Render sets real env vars

const env = readEnv(['VELO_API_KEY', 'VELO_WEBHOOK_SECRET', 'WEB_ORIGIN', 'AGENT_SECRET', 'DEVICE_HASH'])
const artists = loadArtists()

// Startup assertions: the SDK must point at the deployed Testnet contracts, and the escrow must hold XLM
// (payment.authorized events carry no asset, so this is where the asset check lives).
const noir = restoreSuccessFlag(new NoirAgentClient()) // see rpcShim.ts: SDK 0.3.0 drops RPC v30 events
assertTestnetContracts(noir.contracts)
if ((await noir.getEscrowToken(env.DEVICE_HASH)) !== XLM_SAC) {
  throw new Error('escrow not bound to XLM SAC; run npm run setup')
}

const velo = new Velo({ apiKey: env.VELO_API_KEY, environment: 'testnet' })
const jobs = new JobStore()
const quotes = new QuoteStore()
const verifier = createVerifier({ quotes, deviceHash: env.DEVICE_HASH })
const activity = new ActivityLog()
const artistPayees = payees(artists)
let clearBalances = () => {}
startPaymentWatch(noir, verifier, env.DEVICE_HASH, (event) => { activity.recordPayment(event, artistPayees); clearBalances() })
// A revoked agent (npm run revoke) would take the Velo fee and then be refused every payment, so it blocks checkout too.
const canStart = async (): Promise<CardCheck> => {
  if (!await noir.getPolicy(env.DEVICE_HASH)) return 'agent_off'
  return await noir.getEscrowBalance(env.DEVICE_HASH) >= toStroops('2') ? 'ok' : 'no_funds'
}

const port = Number(process.env.PORT ?? 8787)
const agent = keypairSigner(env.AGENT_SECRET) // the agent key lives only on the server
// Three optional model agents, each with its own URL, key and model (a provider directly, or a local router). A bad model id throws here and stops the server.
const plannerCfg = agentConfig('PLANNER', process.env)
const auditorCfg = agentConfig('AUDITOR', process.env)
const scribeCfg = agentConfig('SCRIBE', process.env)
const planner = plannerCfg ? { cfg: plannerCfg } : undefined
const auditor = auditorCfg ? llmAuditor({ cfg: auditorCfg }, artistPayees) : undefined
// The Scribe's tools: read a license back from Horizon, and one artist's claim with that artist's key.
// clearBalances is reassigned when the claim router mounts, so it is looked up at claim time.
const scribe = scribeCfg ? llmScribe({ cfg: scribeCfg }, {
  verify: (l) => verifyLicense(l, { deviceHash: env.DEVICE_HASH, payees: artistPayees }),
  payOut: async (id) => { const p = await claimArtist(noir, artists, id); if (p) clearBalances(); return p },
}) : undefined
for (const [name, cfg] of [['Planner', plannerCfg], ['Auditor', auditorCfg], ['Scribe', scribeCfg]] as const) console.log(`${name}: ${cfg ? cfg.model : 'off (rules / plain text)'}`)
// The agent buys from our own merchant API over real HTTP, so the full 402 path runs.
const agents = { planner: plannerCfg?.model ?? null, auditor: auditorCfg?.model ?? null, scribe: scribeCfg?.model ?? null }
const enqueue = createJobQueue((id) => runJob(id, { jobs, noir, agent, deviceHash: env.DEVICE_HASH, baseUrl: `http://127.0.0.1:${port}`, planner, auditor, scribe, activity, agents }))
const startAgent = (id: string) => void enqueue(id)

const routers = [
  veloRouter({ velo, jobs, webOrigin: env.WEB_ORIGIN, secret: env.VELO_WEBHOOK_SECRET, onPaid: startAgent, canStart }),
  merchantRouter({ quotes, verifier, payees: artistPayees }),
  claimRouter({ noir, artists, deviceHash: env.DEVICE_HASH, exposeInvalidate: (clear) => { clearBalances = clear } }),
  catalogRouter({ payees: artistPayees }),
  activityRouter({ activity }),
  verifyRouter({ deviceHash: env.DEVICE_HASH, payees: artistPayees }),
  ownerRouter({ noir, deviceHash: env.DEVICE_HASH, agent: agent.publicKey, networkPassphrase: noir.config.networkPassphrase }),
]
if (devRoutesEnabled(process.env)) {
  // Local dev only (DEV_ROUTES=1): create and start a job without a Velo checkout. Never set it on Render.
  routers.push(devRouter({ jobs, canStart, onPaid: startAgent }))
}

const app = createApp({
  webOrigin: env.WEB_ORIGIN,
  routers,
})

app.listen(port, () => console.log(`clippass server on :${port}`))
