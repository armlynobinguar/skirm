// Selective disclosure: show one confidential value to one address.
//
// Every value a player can reveal here (PrivateLadder rating, cSKIRM balance, an escrowed
// SkillAuction bid) is stored with FHE.allow(value, player) and FHE.allowThis(value). The Zama ACL
// lets any account already allowed on a handle add another one, so the player calls
// `ACL.allow(handle, viewer)` from their own wallet: no contract change and no redeploy. The viewer
// then user-decrypts that handle against the same contract (the KMS checks both are on the ACL).
//
// What a grant covers, precisely: that one handle, i.e. the value as it is now. The next rating,
// balance or bid is a new handle the viewer can't read unless it is shared again. A grant can't be
// taken back (the ACL has no revoke for a handle), and the viewer can pass it on with the same call.
// packages/fhevm/test/SelectiveDisclosure.ts pins all of this down on the FHEVM mock.
import { ConfidentialSkirmCreditsAbi, PrivateLadderAbi, SkillAuctionAbi } from '@skirm/fhevm/generated';
import { Contract, type ContractRunner } from 'ethers';
import { SEPOLIA_ACL, zamaConfig, type HexAddress } from '@/lib/zama/config';
import { formatUnits6, isZeroHandle, type Hex } from '@/lib/zama/fhe';
import { trackTx } from '@/lib/zama/steps';

/** A 0x-prefixed 20-byte hex address, else null (as config's parseAddress; kept here so screens that
 *  stub the config module in tests still get it). */
export function asAddress(v: string | null | undefined): HexAddress | null {
  const s = (v ?? '').trim();
  return /^0x[0-9a-fA-F]{40}$/.test(s) ? (s as HexAddress) : null;
}

export type DisclosureKind = 'rating' | 'balance' | 'bid';

interface KindCopy {
  /** "ladder rating": what the value is, after "your" / "their". */
  label: string;
  /** When the value gets a new handle, completing "Your {label} changes …". */
  changes: string;
  /** The clear value as shown. */
  format(value: bigint): string;
}

export const DISCLOSURE: Record<DisclosureKind, KindCopy> = {
  rating: { label: 'ladder rating', changes: 'after every ranked match', format: (v) => v.toString() },
  balance: { label: 'cSKIRM balance', changes: 'with every transfer, stake, payout or faucet claim', format: (v) => `${formatUnits6(v)} cSKIRM` },
  bid: { label: 'sealed bid', changes: 'if you raise it or it is refunded', format: (v) => `${formatUnits6(v)} cSKIRM` },
};

/** One shared value: whose it is, which ciphertext, on which contract. Everything the link carries. */
export interface SharedValue {
  kind: DisclosureKind;
  /** The holder who shared it. */
  owner: HexAddress;
  /** The exact ciphertext handle the grant covers. */
  handle: Hex;
  /** The contract that stores it (the user-decrypt request names it). */
  contract: HexAddress;
  /** For a bid: the SkillAuction auction id. */
  auctionId?: bigint;
}

export interface ShareLink extends SharedValue {
  /** The address it was shared with, when the link says so (copy only: the ACL is what counts). */
  viewer: HexAddress | null;
}

export function aclAddress(): HexAddress {
  return zamaConfig.acl ?? SEPOLIA_ACL;
}

const ACL_ABI = [
  'function allow(bytes32 handle, address account)',
  'function persistAllowed(bytes32 handle, address account) view returns (bool)',
];

/** The two ACL calls selective disclosure needs (an interface, so tests fake it). */
export interface AclApi {
  /** Whether `account` holds lasting access to `handle` (what the KMS checks on a user decrypt). */
  canRead(handle: Hex, account: string): Promise<boolean>;
  /** Sends ACL.allow(handle, viewer), waits for it and returns the tx hash. */
  grant(handle: Hex, viewer: string): Promise<string>;
}

export function aclApi(runner: ContractRunner, address: string = aclAddress()): AclApi {
  const c = new Contract(address, ACL_ABI, runner);
  return {
    canRead: async (handle, account) => (await c.getFunction('persistAllowed')(handle, account)) as boolean,
    grant: async (handle, viewer) => {
      const { tx } = await trackTx(() => c.getFunction('allow')(handle, viewer) as Promise<{ hash: string; wait: () => Promise<unknown> }>);
      return tx.hash;
    },
  };
}

/** Reads the holder's current handle for the value, to tell the viewer whether it is still current. */
export async function readCurrentHandle(runner: ContractRunner, v: SharedValue): Promise<Hex> {
  switch (v.kind) {
    case 'rating':
      return (await new Contract(v.contract, PrivateLadderAbi, runner).getFunction('ratingOf')(v.owner)) as Hex;
    case 'balance':
      return (await new Contract(v.contract, ConfidentialSkirmCreditsAbi, runner).getFunction('confidentialBalanceOf')(v.owner)) as Hex;
    case 'bid':
      return (await new Contract(v.contract, SkillAuctionAbi, runner).getFunction('bidOf')(v.auctionId ?? 0n, v.owner)) as Hex;
  }
}

export type ViewerCheck = { ok: true; address: HexAddress } | { ok: false; error: string };

/** Validates the address typed or pasted into "Share with". */
export function checkViewer(input: string, owner: string): ViewerCheck {
  const address = asAddress(input);
  if (!address) return { ok: false, error: 'Enter a full 0x address (42 characters).' };
  if (/^0x0{40}$/i.test(address)) return { ok: false, error: 'That is the zero address: nobody could read it.' };
  if (address.toLowerCase() === owner.toLowerCase()) return { ok: false, error: 'That is your own wallet: you can already read it.' };
  return { ok: true, address };
}

/** The warning shown before the transaction, word for word. */
export function shareWarning(kind: DisclosureKind, viewer: string): string {
  const { label, changes } = DISCLOSURE[kind];
  return (
    `This lets ${viewer} read this exact ${label}, the value it has right now, forever. ` +
    `It can't be taken back, and they could pass it on. ` +
    `It covers this value only: your ${label} changes ${changes}, and they won't see a new one unless you share again.`
  );
}

/** `/zama/viewer?…`: what the recipient opens. Relative unless an origin is given. */
export function shareLink(v: SharedValue, viewer: string | null, origin = ''): string {
  const q = new URLSearchParams({ k: v.kind, o: v.owner, h: v.handle, c: v.contract });
  if (v.kind === 'bid' && v.auctionId !== undefined) q.set('a', v.auctionId.toString());
  if (viewer) q.set('v', viewer);
  return `${origin}/zama/viewer?${q.toString()}`;
}

const KINDS: readonly DisclosureKind[] = ['rating', 'balance', 'bid'];

/** Parses a share link's query; null when anything is missing or malformed. */
export function parseShareLink(q: URLSearchParams): ShareLink | null {
  const kind = q.get('k') as DisclosureKind | null;
  const owner = asAddress(q.get('o'));
  const contract = asAddress(q.get('c'));
  const handle = q.get('h') ?? '';
  if (!kind || !KINDS.includes(kind) || !owner || !contract) return null;
  if (!/^0x[0-9a-fA-F]{64}$/.test(handle) || isZeroHandle(handle)) return null;
  let auctionId: bigint | undefined;
  if (kind === 'bid') {
    const a = q.get('a') ?? '';
    if (!/^\d{1,30}$/.test(a)) return null;
    auctionId = BigInt(a);
  }
  return { kind, owner, handle: handle as Hex, contract, viewer: asAddress(q.get('v')), ...(auctionId !== undefined ? { auctionId } : {}) };
}
