// Owner kill switch: revokes the agent's Noir policy, so the card refuses its next payment (no_agent).
// Signed with OWNER_SECRET from the local .env; the server never holds the owner key. Undo with npm run setup.
import { NoirAgentClient, keypairSigner } from '@noirx402/agent-sdk'
import { assertTestnetContracts, readEnv, txLink } from '@clippass/shared'
import { loadDotEnv } from './env-file'

loadDotEnv()
const env = readEnv(['OWNER_SECRET', 'DEVICE_HASH'])
const noir = new NoirAgentClient()
assertTestnetContracts(noir.contracts)

if (!await noir.getPolicy(env.DEVICE_HASH)) {
  console.log('The agent is already revoked. Run npm run setup to restore it.')
} else {
  const { hash } = await noir.execute(keypairSigner(env.OWNER_SECRET), { kind: 'revokeAgent', deviceHash: env.DEVICE_HASH })
  console.log(`revokeAgent ${txLink(hash)}\nThe card now refuses the agent's payments (no_agent). Run npm run setup to restore it.`)
}
