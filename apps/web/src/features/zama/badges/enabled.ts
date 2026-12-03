// Whether achievement badges go on Sepolia. Kept apart from badges.ts so the account page can ask
// without loading ethers or the ABI.
import { zamaConfig } from '@/lib/zama/config';

/** True when badges are minted on Sepolia: Zama on and SkirmBadges deployed (or its address set). */
export function zamaBadgesOn(cfg: Pick<typeof zamaConfig, 'enabled' | 'contracts'> = zamaConfig): boolean {
  return cfg.enabled && !!cfg.contracts.badges;
}
