import request from 'supertest'
import { Account, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk'
import type { NoirOperation } from '@noirx402/agent-sdk'
import { POLICY_MAX, XLM_SAC } from '@clippass/shared'
import { createApp } from './app'
import { ownerRouter, type OwnerNoir } from './owner'

const DEVICE = 'ab'.repeat(32)
const ownerKey = Keypair.random()
const OWNER = ownerKey.publicKey()

/** A real transaction XDR, so the hash check runs on genuine Stellar data. */
const tx = (memo: string) => new TransactionBuilder(new Account(OWNER, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.manageData({ name: memo, value: 'x' })).setTimeout(300).build()

function setup(o: { policy?: boolean; now?: () => number } = {}) {
  const prepared: { source: string; op: NoirOperation }[] = []
  const submitted: { xdr: string; op?: NoirOperation }[] = []
  let n = 0
  const noir: OwnerNoir = {
    getDeviceOwner: async () => OWNER,
    getPolicy: async () => (o.policy === false ? null : { agent: 'GAGENT', maxAmount: POLICY_MAX, asset: XLM_SAC, expiresAt: null }),
    prepare: async (source, op) => { prepared.push({ source, op }); return tx(`op${++n}`).toXDR() },
    submit: async (xdr, op) => { submitted.push({ xdr, op }); return 'txhash' },
  }
  const app = createApp({ webOrigin: '*', routers: [ownerRouter({ noir, deviceHash: DEVICE, agent: 'GAGENT', networkPassphrase: Networks.TESTNET, now: o.now })] })
  const sign = (xdr: string) => { const t = TransactionBuilder.fromXDR(xdr, Networks.TESTNET); t.sign(ownerKey); return t.toXDR() }
  return { app, prepared, submitted, sign }
}

test('revoke is prepared for the card owner and needs no key on the server', async () => {
  const s = setup()
  const res = await request(s.app).post('/api/owner/prepare').send({ action: 'revoke' })
  expect(res.status).toBe(200)
  expect(res.body).toMatchObject({ owner: OWNER, networkPassphrase: Networks.TESTNET })
  expect(s.prepared).toEqual([{ source: OWNER, op: { kind: 'revokeAgent', deviceHash: DEVICE } }])
})

test('restore re-registers the same agent with the 1 XLM cap for 30 days', async () => {
  const s = setup({ policy: false, now: () => Date.UTC(2026, 10, 10) })
  expect((await request(s.app).post('/api/owner/prepare').send({ action: 'restore' })).status).toBe(200)
  expect(s.prepared[0].op).toEqual({
    kind: 'registerAgent', deviceHash: DEVICE, agent: 'GAGENT', asset: XLM_SAC, maxAmount: POLICY_MAX, expiresAt: new Date(Date.UTC(2026, 11, 10)),
  })
})

test('an action that would change nothing is refused before any transaction is built', async () => {
  expect((await request(setup({ policy: false }).app).post('/api/owner/prepare').send({ action: 'revoke' })).body).toEqual({ error: 'The agent is already revoked.' })
  expect((await request(setup().app).post('/api/owner/prepare').send({ action: 'restore' })).body).toEqual({ error: 'The agent is already active.' })
  expect((await request(setup().app).post('/api/owner/prepare').send({ action: 'drain' })).status).toBe(400)
})

test('the signed copy of the prepared transaction is submitted once', async () => {
  const s = setup()
  const { body: p } = await request(s.app).post('/api/owner/prepare').send({ action: 'revoke' })
  const signedXdr = s.sign(p.xdr)
  const res = await request(s.app).post('/api/owner/submit').send({ id: p.id, signedXdr })
  expect(res.body).toEqual({ hash: 'txhash' })
  expect(s.submitted).toEqual([{ xdr: signedXdr, op: { kind: 'revokeAgent', deviceHash: DEVICE } }])
  expect((await request(s.app).post('/api/owner/submit').send({ id: p.id, signedXdr })).status).toBe(409)
  expect(s.submitted).toHaveLength(1)
})

test('any other transaction is refused, so the server relays nothing else', async () => {
  const s = setup()
  const { body: p } = await request(s.app).post('/api/owner/prepare').send({ action: 'revoke' })
  const other = await request(s.app).post('/api/owner/submit').send({ id: p.id, signedXdr: s.sign(tx('other').toXDR()) })
  expect(other.status).toBe(400)
  expect((await request(s.app).post('/api/owner/submit').send({ id: p.id, signedXdr: 'junk' })).status).toBe(400)
  expect(s.submitted).toEqual([])
})

test('a prepared transaction expires after 5 minutes', async () => {
  let now = 0
  const s = setup({ now: () => now })
  const { body: p } = await request(s.app).post('/api/owner/prepare').send({ action: 'revoke' })
  now = 5 * 60_000 + 1
  expect((await request(s.app).post('/api/owner/submit').send({ id: p.id, signedXdr: s.sign(p.xdr) })).status).toBe(409)
  expect(s.submitted).toEqual([])
})

test('open prepares are capped, so a public route cannot grow memory without limit', async () => {
  const s = setup()
  for (let i = 0; i < 20; i++) expect((await request(s.app).post('/api/owner/prepare').send({ action: 'revoke' })).status).toBe(200)
  expect((await request(s.app).post('/api/owner/prepare').send({ action: 'revoke' })).status).toBe(429)
})
