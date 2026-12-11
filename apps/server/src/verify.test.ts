import request from 'supertest'
import { createApp } from './app'
import { existsSync } from 'node:fs'
import { ASSETS } from '@clippass/shared'
import { MEDIA, verifyLicense, verifyRouter, type HorizonOperation } from './verify'

// Recorded from Horizon: the sample reel's Night Market Lights payment on Nov 7 (README "Testnet proof").
const HASH = 'c447ac39ac2554ea62965895dbe3f93e000aee6e94b7e7a8abd2539364ed8da5'
const DEVICE = '1c35ab411eb7db2a9749e2f0b517b98042a262c63c0915037b3e0f0a3da21fd0'
const LANTERN = 'GAGVLOURGZCBDHWT25URFH5J425LXMSCK5XZDW3P6UY64Z5BV4W3PC4C'
const PAYMENT: HorizonOperation = {
  type: 'invoke_host_function', transaction_successful: true, created_at: '2026-11-06T22:55:11Z',
  parameters: [
    'AAAAEgAAAAG+QFulakgwy/M7Oon66HHdwDsMXee1Szs9qIUQAp2+Tg==', 'AAAADwAAAAlhdXRob3JpemUAAAA=',
    'AAAAEgAAAAAAAAAAz7uwISGa8I5Ypsw6Vrzen7fPHjVgGQlBVirK5OI7+fk=', 'AAAADQAAACAcNatBHrfbKpdJ4vC1F7mAQqJixjwJFQN7Pg8KPaIf0A==',
    'AAAAEgAAAAAAAAAADVW6kTZEEZ7T12kSn6nmuruyQldvkdtv9THuZ6GvLbc=', 'AAAAEgAAAAHXkotywnA8z+r365/0701QSlWouXn8m0UOoshCtNHOYQ==',
    'AAAACgAAAAAAAAAAAAAAAAAST4A=', 'AAAABQAAAaGzEpOq',
  ].map((value) => ({ value })),
}

const app = (o: { ops?: HorizonOperation[] | null; fail?: boolean; device?: string; lantern?: string } = {}) => createApp({
  webOrigin: '*',
  routers: [verifyRouter({
    deviceHash: o.device ?? DEVICE,
    payees: { lowtide: 'GLOW', lantern: o.lantern ?? LANTERN, kestrel: 'GKES', fern: 'GFERN' },
    operations: async () => { if (o.fail) throw new Error('down'); return o.ops === undefined ? [PAYMENT] : o.ops },
  })],
})

test('a recorded license payment names its asset, artist, amount and date', async () => {
  const res = await request(app()).get(`/api/licenses/${HASH.toUpperCase()}`)
  expect(res.status).toBe(200)
  expect(res.body).toEqual({
    hash: HASH, at: '2026-11-06T22:55:11Z', amount: '1200000', address: LANTERN,
    artist: 'Paper Lantern Films', assetId: 'b-market', assetType: 'broll', title: 'Night Market Lights',
  })
})

test('a payment to a stranger keeps the payee but names no artist or asset', async () => {
  const res = await request(app({ lantern: 'GOTHER' })).get(`/api/licenses/${HASH}`)
  expect(res.body).toEqual({ hash: HASH, at: '2026-11-06T22:55:11Z', amount: '1200000', address: LANTERN })
})

test('another card, a failed transaction or an unknown hash is not a license', async () => {
  for (const o of [{ device: 'ab'.repeat(32) }, { ops: [{ ...PAYMENT, transaction_successful: false }] }, { ops: [] }]) {
    const res = await request(app(o)).get(`/api/licenses/${HASH}`)
    expect(res.status).toBe(404)
    expect(res.body.error).toMatch(/isn’t a ClipPass license payment/)
  }
  const missing = await request(app({ ops: null })).get(`/api/licenses/${HASH}`)
  expect(missing.status).toBe(404)
  expect(missing.body.error).toMatch(/no transaction/)
})

test('a malformed hash is refused before any lookup, and an outage says so', async () => {
  expect((await request(app()).get('/api/licenses/xyz')).status).toBe(400)
  const down = await request(app({ fail: true })).get(`/api/licenses/${HASH}`)
  expect(down.status).toBe(502)
  expect(down.body.error).toMatch(/isn’t answering/)
})

test('a paid license downloads its file; a payment with no catalog asset has none', async () => {
  const res = await request(app()).get(`/api/licenses/${HASH}/download`)
  expect(res.status).toBe(200)
  expect(res.headers['content-type']).toBe('video/mp4')
  expect(res.headers['content-disposition']).toContain('filename=Night-Market-Lights.mp4')
  expect((await request(app({ lantern: 'GOTHER' })).get(`/api/licenses/${HASH}/download`)).status).toBe(404)
  expect((await request(app({ ops: null })).get(`/api/licenses/${HASH}/download`)).status).toBe(404)
})

test('every catalog asset has a rendered media file', () => {
  for (const a of ASSETS) expect(existsSync(`${MEDIA}${a.id}.${a.type === 'broll' ? 'mp4' : 'mp3'}`), a.id).toBe(true)
})

describe('verifyLicense', () => {
  const payees = { lowtide: 'GLOW', lantern: LANTERN, kestrel: 'GKES', fern: 'GFERN' }
  const license = { hash: HASH, artistAddress: LANTERN, price: '1200000' }
  const check = async (ops: (call: number) => Promise<HorizonOperation[] | null>, l = license) => {
    let calls = 0
    const r = await verifyLicense(l, { deviceHash: DEVICE, payees, operations: () => ops(++calls), tries: 3, delayMs: 0 })
    return { r, calls }
  }

  test('matching payee and amount is verified', async () => {
    expect(await check(async () => [PAYMENT])).toEqual({ r: 'verified', calls: 1 })
  })

  test('a wrong amount, a wrong payee or a non-license transaction is a mismatch, without retrying', async () => {
    expect(await check(async () => [PAYMENT], { ...license, price: '1800000' })).toEqual({ r: 'mismatch', calls: 1 })
    expect(await check(async () => [PAYMENT], { ...license, artistAddress: 'GOTHER' })).toEqual({ r: 'mismatch', calls: 1 })
    expect(await check(async () => [])).toEqual({ r: 'mismatch', calls: 1 })
  })

  test('404 then found is verified', async () => {
    expect(await check(async (n) => (n === 1 ? null : [PAYMENT]))).toEqual({ r: 'verified', calls: 2 })
  })

  test('Horizon 5xx is retried, then not_found', async () => {
    expect(await check(async () => { throw new Error('Horizon answered 503') })).toEqual({ r: 'not_found', calls: 3 })
  })
})
