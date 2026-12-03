// Soulbound achievement badges on Zama (FHEVM on Sepolia): the api's operator side of packages/fhevm
// SkirmBadges.sol. When a player's achievement unlocks (or they press Mint badge), the api mints the
// badge to the EVM address linked to their account. "This address earned this badge" is public; the
// stat behind it (the exact win count, streak, fastest goal) is an euint32 only the holder can
// decrypt.
//
// Why the server encrypts the stat. The server already computes the stat from the player's match
// history, and it is the only party that should decide it: encrypting on the client would let a
// player seal any number they like and have the operator relay it. The relayer SDK's node build makes
// the encrypted input here, bound to (SkirmBadges, the operator address), which is exactly the
// msg.sender `FHE.fromExternal` checks. The plaintext never reaches the chain: calldata carries the
// ciphertext and its input proof only.
//
// Every send goes through the operator account's queue (operator-queue.ts), so two mints (or a mint
// and another flow sharing the key in this process) never race for a nonce. The api is a separate
// process from realtime, so give it its own key (ZAMA_BADGES_OPERATOR_PRIVATE_KEY, the deploy's
// BADGES_OPERATOR) when realtime also sends with ZAMA_OPERATOR_PRIVATE_KEY.
//
// Gated by ZAMA_ENABLED. Env: ZAMA_BADGES_OPERATOR_PRIVATE_KEY (else ZAMA_OPERATOR_PRIVATE_KEY),
// SEPOLIA_RPC_URL, ZAMA_BADGES_ADDRESS (default: the SkirmBadges address in packages/fhevm/
// deployments/sepolia.json via @skirm/fhevm/generated; not deployed yet), ZAMA_RELAYER_URL. The key
// is never logged.
import { SkirmBadgesAbi, sepolia } from '@skirm/fhevm/generated';
import { badgeIdPreimage, badgeStatValue, retryRead } from '@skirm/shared';
import { Contract, JsonRpcProvider, Wallet, hexlify, id as keccakUtf8 } from 'ethers';
import { nodeRelayer } from './benchmark-seeds';
import { OperatorQueue, operatorQueue } from './operator-queue';
import { zamaServerConfig, type ZamaServerConfig } from './sealed-match';
import { OPERATOR_KEY_RE } from './settlement';

/** An achievement's on-chain badge id: keccak256("skirm-badge:<achievementId>") (the web computes the same). */
export function zamaBadgeId(achievementId: string): string {
  return keccakUtf8(badgeIdPreimage(achievementId));
}

export interface ZamaBadgeMintInput {
  /** The holder: the EVM address linked to the player's account. */
  player: string;
  achievementId: string;
  /** The stat to seal (clamped to 0..2^32-1). */
  stat: number;
}

/** The SkirmBadges calls the api makes as the operator (an interface, so tests fake it). */
export interface ZamaBadgeMinter {
  /** The contract address (lower-case). */
  readonly address: string;
  /** True when `player` already holds the badge on chain. */
  hasBadge(player: string, achievementId: string): Promise<boolean>;
  /** Encrypts the stat, sends mint and waits for it; returns the tx hash. */
  mint(input: ZamaBadgeMintInput): Promise<string>;
}

/** The relayer SDK surface the minter uses: encrypted inputs (the node build's FhevmInstance). */
export interface BadgeEncrypter {
  createEncryptedInput(
    contractAddress: string,
    userAddress: string,
  ): { add32(value: number | bigint): unknown; encrypt(): Promise<{ handles: Uint8Array[]; inputProof: Uint8Array }> };
}

type Tx = { hash: string; wait(): Promise<unknown> };

/** The contract calls the minter needs (an ethers Contract bound to the operator wallet, or a fake). */
export interface BadgesContract {
  hasBadge(player: string, badgeId: string): Promise<boolean>;
  mint(player: string, badgeId: string, stat: string, inputProof: string): Promise<Tx>;
}

/** SkirmBadges as the operator: the relayer SDK encrypts the stat, ethers sends the mint. */
export class ContractBadgeMinter implements ZamaBadgeMinter {
  readonly address: string;

  constructor(
    address: string,
    private readonly contract: BadgesContract,
    /** The operator address: the encrypted input is bound to it (it is the mint's msg.sender). */
    private readonly operator: string,
    private readonly relayer: () => Promise<BadgeEncrypter>,
    /** One operator transaction at a time (shared with the operator's other senders in this process). */
    private readonly queue = new OperatorQueue(),
  ) {
    this.address = address.toLowerCase();
  }

  hasBadge(player: string, achievementId: string): Promise<boolean> {
    return retryRead(() => this.contract.hasBadge(player, zamaBadgeId(achievementId)));
  }

  async mint({ player, achievementId, stat }: ZamaBadgeMintInput): Promise<string> {
    const badgeId = zamaBadgeId(achievementId);
    // Encrypted before taking the queue: it needs no nonce, and the relayer round trip is slow.
    const sdk = await this.relayer();
    const input = sdk.createEncryptedInput(this.address, this.operator);
    input.add32(badgeStatValue(stat));
    const enc = await input.encrypt();
    const handle = enc.handles[0];
    if (!handle) throw new Error('the relayer returned no handle for the stat');
    return this.queue.run(async () => {
      const tx = await this.contract.mint(player, badgeId, hexlify(handle), hexlify(enc.inputProof));
      await tx.wait();
      return tx.hash;
    });
  }
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** ZAMA_BADGES_ADDRESS, else the deployments file; null when not deployed. */
export function badgesAddress(env: Record<string, string | undefined> = process.env): string | null {
  const override = env.ZAMA_BADGES_ADDRESS?.trim();
  return override && ADDRESS_RE.test(override) ? override : sepolia.contracts.SkirmBadges;
}

interface MinterLog {
  warn(msg: string): void;
}

/**
 * The badge minter when ZAMA_ENABLED is on, SkirmBadges is deployed (or ZAMA_BADGES_ADDRESS set) and an
 * operator key is set; else null and badges stay as before (a missing or malformed key logs a
 * warning, never the key itself).
 */
export function createZamaBadgeMinter(
  env: Record<string, string | undefined> = process.env,
  log: MinterLog = console,
  cfg: ZamaServerConfig = zamaServerConfig(env),
): ZamaBadgeMinter | null {
  const address = badgesAddress(env);
  if (!cfg.enabled || !address) return null;
  const key = env.ZAMA_BADGES_OPERATOR_PRIVATE_KEY?.trim() || env.ZAMA_OPERATOR_PRIVATE_KEY?.trim();
  if (!key || !OPERATOR_KEY_RE.test(key)) {
    log.warn(
      key
        ? 'zama: the badges operator key is not a 32-byte hex key, achievement badges are not minted on chain'
        : 'zama: ZAMA_BADGES_OPERATOR_PRIVATE_KEY / ZAMA_OPERATOR_PRIVATE_KEY is not set, achievement badges are not minted on chain',
    );
    return null;
  }
  const wallet = new Wallet(key.startsWith('0x') ? key : `0x${key}`, new JsonRpcProvider(cfg.rpcUrl, sepolia.chainId, { staticNetwork: true }));
  const c = new Contract(address, SkirmBadgesAbi, wallet);
  const fn = (name: string) => c.getFunction(name);
  const contract: BadgesContract = {
    hasBadge: (player, badgeId) => fn('hasBadge')(player, badgeId) as Promise<boolean>,
    mint: (player, badgeId, stat, proof) => fn('mint')(player, badgeId, stat, proof) as Promise<Tx>,
  };
  const relayer = nodeRelayer(cfg.rpcUrl, env.ZAMA_RELAYER_URL?.trim() || undefined) as unknown as () => Promise<BadgeEncrypter>;
  return new ContractBadgeMinter(address, contract, wallet.address, relayer, operatorQueue(wallet.address));
}
