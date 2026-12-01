// The wallet step every sealed rental starts with: connect the injected wallet (switching it to
// Sepolia) and, once, link its address to the account with a signed message. The api names owners
// and renters by that link, so a pass lands on the right account.
import type { ApiClient } from '@/lib/api/client';
import { trackStep } from '@/lib/zama/steps';
import { connectEvmWallet, type EvmConnection } from '@/lib/zama/wallet';
import { linkMessage } from '@/features/zama/auctions/auctions';

export async function connectAndLink(client: Pick<ApiClient, 'evmLink' | 'linkEvm'>, accountId: string): Promise<EvmConnection & { me: string }> {
  const conn = await connectEvmWallet();
  const me = conn.address.toLowerCase();
  const linked = await client.evmLink();
  if (linked.address !== me) {
    const signature = await trackStep('sign', () => conn.signer.signMessage(linkMessage(accountId, me)));
    await client.linkEvm({ address: me, signature });
  }
  return { ...conn, me };
}
