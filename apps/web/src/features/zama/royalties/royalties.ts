// Confidential skill royalties on SkillRoyalties (packages/fhevm, Sepolia), behind NEXT_PUBLIC_ZAMA_ENABLED.
//
// When a skill helps its holder win a ranked match, the game server accrues an encrypted cSKIRM
// royalty to the writer's linked address. The chain shows that the writer earned and claimed (counts);
// only the writer's wallet can decrypt how much (revealRoyalties), and `claim` moves the accrued
// balance to it by confidential transfer.
import { SkillRoyaltiesAbi } from '@skirm/fhevm/generated';
import { skillRefPreimage } from '@skirm/shared';
import { Contract, id, type ContractRunner } from 'ethers';
import { zamaConfig } from '@/lib/zama/config';
import { userDecrypt, type Hex, type TypedDataSigner } from '@/lib/zama/fhe';
import { trackTx } from '@/lib/zama/steps';

/** The SkillRoyalties address, or null when it is not deployed (the card then renders nothing). */
export function royaltiesAddress(cfg = zamaConfig): string | null {
  return cfg.contracts.royalties ?? null;
}

/** keccak256("skirm-skill:<skillId>:<version>"): the reference the server accrues under. */
export const skillRef = (skillId: string, version: number): Hex => id(skillRefPreimage(skillId, version)) as Hex;

/** A writer's public record. */
export interface WriterRecord {
  accruals: number;
  claims: number;
}

/** A writer's encrypted handles. */
export interface RoyaltyHandles {
  accrued: Hex;
  claimed: Hex;
  /** What one skill version earned in total (when asked for one). */
  earned: Hex | null;
}

/** The SkillRoyalties calls the card makes (an interface, so tests fake the chain). */
export interface RoyaltiesApi {
  writer(address: string): Promise<WriterRecord>;
  handles(address: string, ref?: Hex): Promise<RoyaltyHandles>;
  /** Sends claim() from the connected wallet. */
  claim(): Promise<void>;
}

type Tx = { wait: () => Promise<unknown> };

/** SkillRoyalties through ethers: reads on `runner`, claim signed by it (a JsonRpcSigner). */
export function royaltiesApi(runner: ContractRunner, address: string): RoyaltiesApi {
  const c = new Contract(address, SkillRoyaltiesAbi, runner);
  return {
    async writer(a) {
      const w = (await c.getFunction('writerOf')(a)) as { accruals: bigint; claims: bigint };
      return { accruals: Number(w.accruals), claims: Number(w.claims) };
    },
    async handles(a, ref) {
      const [accrued, claimed] = (await c.getFunction('royaltiesOf')(a)) as [string, string];
      const earned = ref ? ((await c.getFunction('earnedOf')(a, ref)) as string) : null;
      return { accrued: accrued as Hex, claimed: claimed as Hex, earned: earned as Hex | null };
    },
    async claim() {
      await trackTx(() => c.getFunction('claim')() as Promise<Tx>);
    },
  };
}

/** A writer's own royalties in cSKIRM base units. */
export interface Royalties {
  accrued: bigint;
  claimed: bigint;
  earned: bigint | null;
}

/** User-decrypts the writer's own handles (only its wallet holds ACL access). */
export async function revealRoyalties(
  instance: Parameters<typeof userDecrypt>[0],
  signer: TypedDataSigner,
  contract: string,
  h: RoyaltyHandles,
): Promise<Royalties> {
  const refs = [h.accrued, h.claimed, ...(h.earned ? [h.earned] : [])].map((handle) => ({ handle, contractAddress: contract }));
  const values = await userDecrypt(instance, signer, refs);
  if (!values.every((v) => typeof v === 'bigint')) throw new TypeError('The royalty handles are not integer ciphertexts');
  const [accrued, claimed, earned] = values as bigint[];
  return { accrued: accrued!, claimed: claimed!, earned: h.earned ? earned! : null };
}
