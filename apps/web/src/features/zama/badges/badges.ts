// SkirmBadges (soulbound achievement badges with an encrypted stat) as the achievements card uses
// it: the badge id, the stat handle read and the explorer link. Minting is the server's (the
// operator); the holder only reads and decrypts.
import { SkirmBadgesAbi } from '@skirm/fhevm/generated';
import { badgeIdPreimage } from '@skirm/shared';
import { Contract, id, type ContractRunner } from 'ethers';
import { zamaConfig, type HexAddress } from '@/lib/zama/config';
import type { Handle } from '@/lib/zama/fhe';
import { ZamaWalletError } from '@/lib/zama/wallet';

/** The deployed SkirmBadges address, or a `not_deployed` error. */
export function badgesAddress(): HexAddress {
  const address = zamaConfig.contracts.badges;
  if (!address) {
    throw new ZamaWalletError('not_deployed', 'SkirmBadges is not deployed yet: deploy packages/fhevm to Sepolia or set NEXT_PUBLIC_ZAMA_BADGES_ADDRESS.');
  }
  return address;
}

/** An achievement's on-chain badge id: keccak256("skirm-badge:<achievementId>") (the server computes the same). */
export function badgeIdOf(achievementId: string): string {
  return id(badgeIdPreimage(achievementId));
}

/** The encrypted stat's handle for `player`'s badge (all zeros when there is none). */
export async function readStatHandle(runner: ContractRunner, player: string, achievementId: string): Promise<Handle> {
  const c = new Contract(badgesAddress(), SkirmBadgesAbi, runner);
  return (await c.getFunction('statHandle')(player, badgeIdOf(achievementId))) as Handle;
}

/** The mint transaction on the explorer, else the holder's badges on the token page. */
export function badgeExplorerUrl(badge: { txHash: string | null; owner: string | null }, cfg = zamaConfig): string | null {
  if (badge.txHash && /^0x[0-9a-fA-F]{64}$/.test(badge.txHash)) return `${cfg.explorerUrl}/tx/${badge.txHash}`;
  const contract = cfg.contracts.badges;
  if (!contract) return null;
  return badge.owner ? `${cfg.explorerUrl}/token/${contract}?a=${badge.owner}` : `${cfg.explorerUrl}/token/${contract}`;
}
