// Zama Protocol (FHEVM on Sepolia) public config. Everything Zama is behind NEXT_PUBLIC_ZAMA_ENABLED
// so the NEAR flows are untouched when it is off. NEXT_PUBLIC_* values are inlined at build time, so
// each one is read with a literal `process.env.NEXT_PUBLIC_…` expression.
import { sepolia } from '@skirm/fhevm/generated';

export type HexAddress = `0x${string}`;

export interface ZamaConfig {
  /** NEXT_PUBLIC_ZAMA_ENABLED=1 (or true) turns the confidential (FHEVM) features on. */
  enabled: boolean;
  /** Sepolia chain id (11155111). */
  chainId: number;
  /** Public Sepolia JSON-RPC offered to the wallet when it has to add the chain. */
  rpcUrl: string;
  /** Block explorer for tx links. */
  explorerUrl: string;
  /** Contract addresses: env override, else packages/fhevm/deployments/sepolia.json (via generated/). */
  contracts: {
    credits: HexAddress | null;
    match: HexAddress | null;
    fog: HexAddress | null;
    auction: HexAddress | null;
    /** BenchmarkSeeds: hidden benchmark seeds drawn on chain. */
    benchmarks?: HexAddress | null;
    /** MatchPredictions: confidential spectator predictions on live matches. */
    predictions?: HexAddress | null;
    /** SeasonPrizes: confidential season prize pools in cSKIRM (null until it is deployed). */
    prizes?: HexAddress | null;
    /** PrivateLadder: encrypted ratings, public tiers ("My rank"). */
    ladder?: HexAddress | null;
    /** CosmeticDrops: earned cosmetic drops, rarity drawn on chain and sealed (not deployed yet). */
    drops?: HexAddress | null;
    /** SkirmBadges: soulbound achievement badges with an encrypted stat (not deployed yet). */
    badges?: HexAddress | null;
    /** AgentRentals: one-match agent rentals in cSKIRM with sealed prices (not deployed yet). */
    rentals?: HexAddress | null;
    /** SealedPolls: sealed community votes (not deployed yet: null until it is). */
    polls?: HexAddress | null;
    /** SealedDraft: simultaneous encrypted draft bans (not deployed yet: null until it is, or the env override). */
    draft?: HexAddress | null;
    /** SecretMissions: daily missions with an encrypted target (not deployed yet). */
    missions?: HexAddress | null;
    /** SealedTournament: FHE-random tournament brackets, cSKIRM entry and prizes (not deployed yet). */
    tournament?: HexAddress | null;
    /** SkillRoyalties: confidential cSKIRM royalties for skill writers (not deployed yet: null). */
    royalties?: HexAddress | null;
  };
  /**
   * The Zama ACL on Sepolia. A holder shares one value with one address by calling its
   * `allow(handle, viewer)` from their own wallet (selective disclosure).
   */
  acl?: HexAddress;
}

/** The Sepolia ACL in @fhevm/solidity's ZamaConfig.sol (also the relayer SDK's SepoliaConfig). */
export const SEPOLIA_ACL: HexAddress = '0xf0Ffdc93b7E186bC2f8CB3dAA75D86d1930A433D';

const flag = (v: string | undefined) => v === '1' || v === 'true';

/** Accepts a 0x-prefixed 20-byte hex address, else null. */
export function parseAddress(v: string | null | undefined): HexAddress | null {
  const s = (v ?? '').trim();
  return /^0x[0-9a-fA-F]{40}$/.test(s) ? (s as HexAddress) : null;
}

export const zamaConfig: ZamaConfig = {
  enabled: flag(process.env.NEXT_PUBLIC_ZAMA_ENABLED),
  chainId: sepolia.chainId,
  rpcUrl: process.env.NEXT_PUBLIC_SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com',
  explorerUrl: 'https://sepolia.etherscan.io',
  contracts: {
    credits:
      parseAddress(process.env.NEXT_PUBLIC_ZAMA_CREDITS_ADDRESS) ?? sepolia.contracts.ConfidentialSkirmCredits,
    match: parseAddress(process.env.NEXT_PUBLIC_ZAMA_MATCH_ADDRESS) ?? sepolia.contracts.SkirmMatch,
    fog: parseAddress(process.env.NEXT_PUBLIC_ZAMA_FOG_ADDRESS) ?? sepolia.contracts.FogSkirm,
    auction: parseAddress(process.env.NEXT_PUBLIC_ZAMA_AUCTION_ADDRESS) ?? sepolia.contracts.SkillAuction,
    benchmarks: parseAddress(process.env.NEXT_PUBLIC_ZAMA_BENCHMARK_ADDRESS) ?? sepolia.contracts.BenchmarkSeeds,
    predictions: parseAddress(process.env.NEXT_PUBLIC_ZAMA_PREDICTIONS_ADDRESS) ?? sepolia.contracts.MatchPredictions,
    // Not deployed yet: null in the generated module (`?? null` also covers an older module without the key).
    prizes: parseAddress(process.env.NEXT_PUBLIC_ZAMA_PRIZES_ADDRESS) ?? sepolia.contracts.SeasonPrizes ?? null,
    ladder: parseAddress(process.env.NEXT_PUBLIC_ZAMA_LADDER_ADDRESS) ?? sepolia.contracts.PrivateLadder,
    drops: parseAddress(process.env.NEXT_PUBLIC_ZAMA_DROPS_ADDRESS) ?? sepolia.contracts.CosmeticDrops,
    badges: parseAddress(process.env.NEXT_PUBLIC_ZAMA_BADGES_ADDRESS) ?? sepolia.contracts.SkirmBadges,
    rentals: parseAddress(process.env.NEXT_PUBLIC_ZAMA_RENTALS_ADDRESS) ?? sepolia.contracts.AgentRentals,
    // `?? null`: a generated module from before SealedPolls has no entry for it.
    polls: parseAddress(process.env.NEXT_PUBLIC_ZAMA_POLLS_ADDRESS) ?? sepolia.contracts.SealedPolls ?? null,
    draft: parseAddress(process.env.NEXT_PUBLIC_ZAMA_DRAFT_ADDRESS) ?? sepolia.contracts.SealedDraft ?? null,
    missions: parseAddress(process.env.NEXT_PUBLIC_ZAMA_MISSIONS_ADDRESS) ?? sepolia.contracts.SecretMissions,
    tournament: parseAddress(process.env.NEXT_PUBLIC_ZAMA_TOURNAMENT_ADDRESS) ?? sepolia.contracts.SealedTournament,
    royalties: parseAddress(process.env.NEXT_PUBLIC_ZAMA_ROYALTIES_ADDRESS) ?? sepolia.contracts.SkillRoyalties ?? null,
  },
  acl: parseAddress(process.env.NEXT_PUBLIC_ZAMA_ACL_ADDRESS) ?? SEPOLIA_ACL,
};
