// Response shapes of the /zama routes (apps/api zama.controller.ts): the EVM address link and the
// sealed-bid skill auctions registered for SkillAuction on Sepolia.

export interface EvmLink {
  /** Lower-case 0x address, or null when none is linked. */
  address: string | null;
}

/** GET /zama/drip ("Get started on Sepolia"). */
export type ZamaDripStatus =
  | { enabled: false }
  | {
      enabled: true;
      /** Wei per drip (decimal string). */
      amountWei: string;
      /** The linked address the drip goes to (lower-case), or null. */
      address: string | null;
      /** ISO time of the caller's next drip, null when it may have one now. */
      nextAt: string | null;
    };

/** POST /zama/drip: sent, or skipped because the address already holds more than a drip. */
export type ZamaDripResult =
  | { status: 'sent'; address: string; amountWei: string; txHash: string }
  | { status: 'funded'; address: string; balanceWei: string };

export type SealedAuctionStatus = 'open' | 'won' | 'granted' | 'failed';

/** One registered auction (public). Bids are never here: they live on chain, encrypted. */
export interface SealedAuctionCard {
  id: string;
  /** The SkillAuction auction id (decimal string). */
  auctionId: string;
  skill: { id: string; version: number; name: string | null };
  seller: { id: string; handle: string | null };
  endsAt: string;
  status: SealedAuctionStatus;
  /** Clearing price in cSKIRM base units, once the chain finalized a sale. */
  price: string | null;
  winnerAddress: string | null;
  buyer: { id: string; handle: string | null } | null;
}

/** GET /zama/drops: the CosmeticDrops address and what the caller's opened drops gave. */
export interface DropsInfo {
  /** The CosmeticDrops address (lower-case). */
  contract: string;
  /** The caller's linked EVM address (drops are granted to it), or null. */
  address: string | null;
  /** Item id granted for each opened drop, by drop id (lower-case). */
  fulfilled: Record<string, string>;
}

/** POST /zama/drops/:dropId/fulfil. */
export interface DropFulfilled {
  dropId: string;
  roll: number;
  rarity: number;
  /** The item the drop gave (null: the player already owned every item it could give). */
  itemId: string | null;
  /** It had been granted before. */
  already: boolean;
  /** Item ids the account owns now. */
  owned: string[];
}

export interface SealedAuctionList {
  /** The SkillAuction address these auctions live on (lower-case). */
  contract: string;
  auctions: SealedAuctionCard[];
}

/** A sealed (cSKIRM) rental offer of another player's agent: no price, it is sealed on chain. */
export interface SealedRentalOffer {
  /** The api's offer id (rof_…). */
  offerId: string;
  /** The AgentRentals offer id (decimal). */
  chainOfferId: string;
  agentId: string;
  name: string;
  role: string;
  vision: number;
  comms: number;
  tier: string;
  ownerHandle: string;
}

export interface SealedRentalList {
  /** The AgentRentals address these offers live on (lower-case). */
  contract: string;
  offers: SealedRentalOffer[];
}

/** A pass the api recorded from a verified `Rented` event. */
export interface SealedRentalPass {
  rentalId: string;
  offerId: string;
  agentId: string;
  /** The AgentRentals pass id (decimal). */
  passId: string;
  matchId: string | null;
  createdAt: string;
}

/** One day's secret mission (apps/api secret-missions.controller.ts). N stays null until the reveal. */
export type SecretMissionView =
  | { day: number; set: false }
  | {
      day: number;
      set: true;
      kind: 'goal_rounds' | 'quiet_win' | 'win_margin';
      op: 'le' | 'eq';
      /** The type text, "N = 🔒" before the reveal. */
      title: string;
      /** When the day ends and the reveal opens (ISO). */
      endsAt: string;
      revealed: boolean;
      target: number | null;
      completions: number | null;
      submissions: number;
    };

export interface SecretMissionBoard {
  /** The SecretMissions address (lower-case). */
  contract: string;
  today: SecretMissionView;
  yesterday: SecretMissionView;
}

export interface SecretMissionClaim {
  day: number;
  rewardCredits: number;
  allowanceLeft: number;
}

/**
 * GET /zama/sponsor: gas sponsorship (EIP-7702) for the caller's linked address. `enabled: false`
 * while the server has no sponsor (the delegate is not deployed yet; docs/gas-sponsorship.md).
 */
export type SponsorStatus =
  | { enabled: false }
  | { enabled: true; linked: false; delegate: string }
  | {
      enabled: true;
      linked: true;
      delegate: string;
      chainId: number;
      /** The address already runs the skirm delegate: no authorization needed, only the call signature. */
      delegated: boolean;
      /** Sponsored transactions left today. */
      remaining: number;
      limits: { perDay: number; maxGas: string };
      allow: { contract: string; address: string; functions: string[] }[];
    };

/** POST /zama/sponsor/relay body: one call the player signed, plus the 7702 authorization on first use. */
export interface SponsorRelayRequest {
  target: string;
  data: string;
  deadline: number;
  signature: string;
  authorization?: { address: string; chainId: string; nonce: string; r: string; s: string; yParity: 0 | 1 };
}

export interface SponsorRelayResponse {
  txHash: string;
  contract: string;
  fn: string;
}
