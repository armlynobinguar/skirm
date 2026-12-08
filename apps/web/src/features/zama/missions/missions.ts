// SecretMissions (daily missions with an encrypted target) calls used by the secret mission card.
// The mission itself comes from the api (GET /zama/secret-mission); the chain is read here only for
// the player's own encrypted "completed" flag, which the player decrypts with a user decrypt.
import { SecretMissionsAbi } from '@skirm/fhevm/generated';
import { Contract, type ContractRunner } from 'ethers';
import { zamaConfig, type HexAddress } from '@/lib/zama/config';
import type { Handle } from '@/lib/zama/fhe';
import { ZamaWalletError } from '@/lib/zama/wallet';
import type { SecretMissionView } from '@/lib/api/zamaTypes';

/** The deployed SecretMissions address, or a `not_deployed` error. */
export function missionsAddress(): HexAddress {
  const address = zamaConfig.contracts.missions ?? null;
  if (!address) {
    throw new ZamaWalletError('not_deployed', 'SecretMissions is not deployed yet: deploy it to Sepolia or set NEXT_PUBLIC_ZAMA_MISSIONS_ADDRESS.');
  }
  return address;
}

/** The player's encrypted "completed" flag for `day` (all zeros before their first ranked match that day). */
export async function readCompletedHandle(runner: ContractRunner, day: number, player: string): Promise<Handle> {
  const c = new Contract(missionsAddress(), SecretMissionsAbi, runner);
  return (await c.getFunction('completedHandle')(day, player)) as Handle;
}

/** "N was 4 · 12 players completed it" once revealed, else null. */
export function revealLine(m: SecretMissionView): string | null {
  if (!m.set || !m.revealed || m.target === null || m.completions === null) return null;
  const who = m.completions === 1 ? '1 player' : `${m.completions} players`;
  return `N was ${m.target} · ${who} completed it`;
}

/** "5h 12m" until the reveal opens, or null once it is due. */
export function untilReveal(endsAt: string, nowMs: number): string | null {
  const left = Math.ceil((Date.parse(endsAt) - nowMs) / 60_000);
  if (!(left > 0)) return null;
  const h = Math.floor(left / 60);
  const m = left % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}
