// Earned cosmetic drops on CosmeticDrops (packages/fhevm, Sepolia; not deployed yet), behind
// NEXT_PUBLIC_ZAMA_ENABLED: the contract calls and the pure helpers the "Drops 🔒" shelf in the arena
// style editor is built from. Drops are earned (every 5th ranked win), never bought.
//
// Peek: the player user-decrypts the drop's rarity (only their wallet is on its ACL); nothing changes
//       on chain and nobody else learns it.
// Open: the player claims it (the roll and the rarity become publicly decryptable), the tab
//       public-decrypts both and sends finalizeClaim with the KMS proof, then asks the api for the
//       item, which reads the rarity back from the chain.
import { CosmeticDropsAbi, sepolia } from '@skirm/fhevm/generated';
import { dropRarityName, dropRarityOf, dropStatus, retryRead, waitForChain, waitForHandles, withFreshKmsProof, type DropStatus, type WaitOptions } from '@skirm/shared';
import { Contract, JsonRpcProvider, type ContractRunner } from 'ethers';
import { zamaConfig, type HexAddress } from '@/lib/zama/config';
import { publicDecrypt, userDecryptUint, type Hex, type TypedDataSigner } from '@/lib/zama/fhe';
import { ZamaWalletError } from '@/lib/zama/wallet';
import { trackTx } from '@/lib/zama/steps';

/** The CosmeticDrops address, or a not_deployed error. */
export function dropsAddress(): HexAddress {
  const address = zamaConfig.contracts.drops;
  if (!address) {
    throw new ZamaWalletError('not_deployed', 'CosmeticDrops is not deployed yet: deploy packages/fhevm to Sepolia or set NEXT_PUBLIC_ZAMA_DROPS_ADDRESS.');
  }
  return address;
}

/** CosmeticDrops.getDrop, as the web reads it. */
export interface ChainDrop {
  id: Hex;
  player: string;
  /** Unix seconds. */
  grantedAt: number;
  status: DropStatus;
  /** The verified roll and rarity once claimed, else 0. */
  roll: number;
  rarity: number;
}

type Tx = { hash: string; wait: () => Promise<unknown> };

/** The CosmeticDrops calls the shelf needs (an interface, so tests fake the chain). */
export interface DropsApi {
  readonly address: string;
  dropsOf(player: string): Promise<Hex[]>;
  get(dropId: Hex): Promise<ChainDrop>;
  rarityHandle(dropId: Hex): Promise<Hex>;
  claimHandles(dropId: Hex): Promise<[Hex, Hex]>;
  claim(dropId: Hex): Promise<string>;
  finalizeClaim(dropId: Hex, abiEncodedClearValues: Hex, decryptionProof: Hex): Promise<string>;
  /** Where the drop was granted and opened (transaction hashes), from its events; null if not found. */
  txs(dropId: Hex): Promise<{ granted: string | null; claimed: string | null }>;
}

export function parseDrop(id: Hex, d: { player: string; grantedAt: bigint; status: bigint; roll: bigint; rarity: bigint }): ChainDrop {
  return {
    id,
    player: String(d.player).toLowerCase(),
    grantedAt: Number(d.grantedAt),
    status: dropStatus(d.status),
    roll: Number(d.roll),
    rarity: Number(d.rarity),
  };
}

/** Blocks per eth_getLogs query (public Sepolia nodes accept 10k), and how far back a scan goes. */
const LOG_WINDOW = 10_000;
const MAX_LOOKBACK_BLOCKS = 300_000;

/** CosmeticDrops through ethers: reads on `runner`, writes signed by it (a JsonRpcSigner). */
export function dropsApi(runner: ContractRunner, address: string = dropsAddress()): DropsApi {
  const c = new Contract(address, CosmeticDropsAbi, runner);
  const send = async (fn: string, ...args: unknown[]) => {
    const { tx } = await trackTx(() => c.getFunction(fn)(...args) as Promise<Tx>);
    return tx.hash;
  };
  return {
    address: address.toLowerCase(),
    dropsOf: async (player) => [...((await c.getFunction('dropsOf')(player)) as string[])].map((h) => h.toLowerCase() as Hex),
    get: async (id) => parseDrop(id, await c.getFunction('getDrop')(id)),
    rarityHandle: async (id) => (await c.getFunction('rarityHandle')(id)) as Hex,
    claimHandles: async (id) => {
      const h = (await c.getFunction('claimHandles')(id)) as string[];
      return [h[0] as Hex, h[1] as Hex];
    },
    claim: (id) => send('claim', id),
    finalizeClaim: (id, values, proof) => send('finalizeClaim', id, values, proof),
    async txs(id) {
      // Read-only over the public RPC: the wallet's provider may cap log queries harder.
      const provider = new JsonRpcProvider(zamaConfig.rpcUrl, zamaConfig.chainId, { staticNetwork: true });
      const latest = await provider.getBlockNumber();
      const floor = Math.max(0, sepolia.deployBlocks?.CosmeticDrops ?? latest - MAX_LOOKBACK_BLOCKS);
      const out: { granted: string | null; claimed: string | null } = { granted: null, claimed: null };
      const granted = c.interface.getEvent('Granted')!.topicHash;
      const claimed = c.interface.getEvent('Claimed')!.topicHash;
      for (let to = latest; to >= floor && !out.granted; to -= LOG_WINDOW) {
        const logs = await provider.getLogs({ address, topics: [null, id], fromBlock: Math.max(floor, to - LOG_WINDOW + 1), toBlock: to });
        for (const l of logs) {
          if (l.topics[0] === granted) out.granted = l.transactionHash;
          if (l.topics[0] === claimed) out.claimed = l.transactionHash;
        }
      }
      return out;
    },
  };
}

/** The player's drops, newest first. */
export async function readMyDrops(api: DropsApi, player: string): Promise<ChainDrop[]> {
  const ids = await retryRead(() => api.dropsOf(player));
  const drops = await Promise.all(ids.map((id) => retryRead(() => api.get(id))));
  return drops.reverse();
}

/** Peek: user-decrypts the drop's rarity. Only the player's wallet can; nothing changes on chain. */
export async function peekRarity(instance: Parameters<typeof userDecryptUint>[0], signer: TypedDataSigner, api: DropsApi, dropId: Hex): Promise<number> {
  const handle = await retryRead(() => api.rarityHandle(dropId));
  return Number(await userDecryptUint(instance, signer, { handle, contractAddress: api.address }));
}

/**
 * Open: claims the drop if it is still sealed, then finalizes it with the KMS-signed roll and rarity.
 * A claim already started (a closed tab, a failed finalize) picks up at the finalize.
 */
export async function openDrop(api: DropsApi, instance: Parameters<typeof publicDecrypt>[0], dropId: Hex, wait: WaitOptions = {}): Promise<ChainDrop> {
  let d = await retryRead(() => api.get(dropId), wait);
  if (d.status === 'sealed') {
    await api.claim(dropId);
    d = await waitForChain(() => api.get(dropId), (x) => x.status !== 'sealed', { what: 'the drop to open', ...wait });
  }
  if (d.status === 'opening') {
    const [roll, rarity] = await waitForHandles(() => api.claimHandles(dropId), wait);
    const handles: [Hex, Hex] = [roll!, rarity!];
    // A rejected KMS proof (KMSInvalidSigner) is fetched again and resent.
    await withFreshKmsProof(
      () => publicDecrypt(instance, handles),
      (res) => api.finalizeClaim(dropId, res.abiEncodedClearValues, res.decryptionProof),
    );
    d = await waitForChain(() => api.get(dropId), (x) => x.status === 'claimed', { what: 'the drop to finalize', ...wait });
  }
  return d;
}

/** "Legendary" for a rarity index. */
export const rarityLabel = (rarity: number): string => dropRarityName(rarity) ?? 'Unknown';

/** Whether a claimed drop's stored rarity is the published table's answer for its roll. */
export function rarityMatchesTable(d: Pick<ChainDrop, 'roll' | 'rarity'>): boolean {
  return dropRarityOf(d.roll) === d.rarity;
}

export const txUrl = (hash: string): string => `${zamaConfig.explorerUrl}/tx/${hash}`;
export const contractUrl = (address: string): string => `${zamaConfig.explorerUrl}/address/${address}#code`;

/** "0x1234…abcd" for a drop id. */
export const shortId = (id: string): string => `${id.slice(0, 6)}…${id.slice(-4)}`;
