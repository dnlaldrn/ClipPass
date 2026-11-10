import { runOwnerAction, type Wallet } from './ownerAction'

const OWNER = 'GOWNERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOWN'
const TX = { id: 'p1', xdr: 'unsigned', owner: OWNER, networkPassphrase: 'Test SDF Network ; September 2015' }

function setup(w: Partial<Wallet> = {}) {
  const calls: string[] = []
  const wallet: Wallet = {
    isConnected: async () => ({ isConnected: true }),
    requestAccess: async () => ({ address: OWNER }),
    signTransaction: async (xdr, o) => { calls.push(`sign ${xdr} as ${o.address} on ${o.networkPassphrase}`); return { signedTxXdr: 'signed' } },
    ...w,
  }
  const prepare = async (action: string) => { calls.push(`prepare ${action}`); return TX }
  const submit = async (id: string, xdr: string) => { calls.push(`submit ${id} ${xdr}`); return { hash: 'h1' } }
  return { run: (action: 'revoke' | 'restore') => runOwnerAction(action, { wallet, prepare, submit }), calls }
}

test('prepares, has the owner sign on Testnet, then submits', async () => {
  const s = setup()
  expect(await s.run('revoke')).toBe('h1')
  expect(s.calls).toEqual(['prepare revoke', `sign unsigned as ${OWNER} on ${TX.networkPassphrase}`, 'submit p1 signed'])
})

test('without Freighter nothing is prepared', async () => {
  const s = setup({ isConnected: async () => ({ isConnected: false }) })
  await expect(s.run('revoke')).rejects.toThrow('Freighter isn’t installed in this browser.')
  expect(s.calls).toEqual([])
})

test('the wrong Freighter account is caught before anything is signed', async () => {
  const s = setup({ requestAccess: async () => ({ address: 'GVISITORBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBVIS' }) })
  await expect(s.run('revoke')).rejects.toThrow('Freighter is on GVISI…BBVIS. Switch it to the card owner, GOWNE…AAOWN.')
  expect(s.calls).toEqual(['prepare revoke'])
})

test('a refused signature submits nothing', async () => {
  const s = setup({ signTransaction: async () => ({ signedTxXdr: '', error: { message: 'The user rejected this request.' } }) })
  await expect(s.run('restore')).rejects.toThrow('Not signed: The user rejected this request.')
  expect(s.calls).toEqual(['prepare restore'])
})
