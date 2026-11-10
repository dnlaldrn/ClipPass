import type { OwnerAction, OwnerTx } from './api'

type WalletError = { error?: { message: string } }

/** The slice of Freighter the owner flow needs. Freighter reports problems in `error` instead of throwing. */
export type Wallet = {
  isConnected(): Promise<{ isConnected: boolean } & WalletError>
  requestAccess(): Promise<{ address: string } & WalletError>
  signTransaction(xdr: string, o: { networkPassphrase: string; address: string }): Promise<{ signedTxXdr: string } & WalletError>
}

const short = (a: string) => `${a.slice(0, 5)}…${a.slice(-5)}`

/** Server prepares, the owner's wallet signs, server submits. Resolves with the tx hash; throws a sentence the page can show. */
export async function runOwnerAction(action: OwnerAction, d: {
  wallet: Wallet
  prepare: (action: OwnerAction) => Promise<OwnerTx>
  submit: (id: string, signedXdr: string) => Promise<{ hash: string }>
}): Promise<string> {
  if (!(await d.wallet.isConnected()).isConnected) throw new Error('Freighter isn’t installed in this browser.')
  const tx = await d.prepare(action) // first, so "already revoked" shows before any wallet popup
  const access = await d.wallet.requestAccess()
  if (access.error || !access.address) throw new Error(`Freighter didn’t share an account: ${access.error?.message ?? 'none selected'}.`)
  if (access.address !== tx.owner) throw new Error(`Freighter is on ${short(access.address)}. Switch it to the card owner, ${short(tx.owner)}.`)
  const signed = await d.wallet.signTransaction(tx.xdr, { networkPassphrase: tx.networkPassphrase, address: tx.owner })
  if (signed.error || !signed.signedTxXdr) throw new Error(`Not signed: ${signed.error?.message ?? 'Freighter returned nothing'}`)
  return (await d.submit(tx.id, signed.signedTxXdr)).hash
}
