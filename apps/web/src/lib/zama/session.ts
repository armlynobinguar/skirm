// One user-decryption signature per session.
//
// A user decryption needs an EIP-712 signature over (public key, contract list, start, duration).
// Instead of asking the wallet for one on every Reveal, "Reveal my data" signs ONE request that covers
// every skirm contract, with a throwaway keypair made in this tab. Every later reveal (balance, own
// bid, own prediction, stake payout, fog view, ...) reuses it with no wallet prompt.
//
// Where it lives:
// - in memory, and
// - in sessionStorage, so a reload keeps it but closing the tab drops it. Never localStorage: the
//   keypair's private key would then outlive the tab. The key only decrypts what the KMS re-encrypts
//   for this signature, for this account, until it expires, and it never leaves the browser.
//
// It is keyed by account and chain, and is dropped on an account or chain change, on expiry, and on
// "Lock".
import { sepolia } from '@skirm/fhevm/generated';
import type { FhevmInstance } from '@zama-fhe/relayer-sdk/web';
import { zamaConfig } from './config';
import { trackStep } from './steps';

/**
 * How long one signature stays valid. One day covers a play session (a match, a fog game, an
 * auction's bidding window) without prompting again, yet a leaked tab key goes stale by tomorrow.
 * The KMS allows up to 365 days; a long window would turn a forgotten tab into a long-lived reader.
 */
export const DECRYPT_SESSION_DAYS = 1;

/** The relayer SDK caps the contract list of one user-decrypt request at 10 addresses. */
export const MAX_SESSION_CONTRACTS = 10;

/** sessionStorage key (versioned so a format change just drops old entries). */
export const SESSION_STORAGE_KEY = 'skirm.zama.decryptSession.v1';

export interface DecryptSession {
  /** Lower-case account that signed. */
  account: string;
  chainId: number;
  /** Sorted, lower-cased contracts the signature covers (passed verbatim to userDecrypt). */
  contracts: string[];
  publicKey: string;
  privateKey: string;
  /** Signature without the 0x prefix, as the SDK wants it. */
  signature: string;
  startTimestamp: number;
  durationDays: number;
}

export type SessionInstance = Pick<FhevmInstance, 'generateKeypair' | 'createEIP712'>;

/** What signing needs from a wallet signer (an ethers JsonRpcSigner fits). */
export interface SessionSigner {
  signTypedData(
    domain: Record<string, unknown>,
    types: Record<string, Array<{ name: string; type: string }>>,
    message: Record<string, unknown>,
  ): Promise<string>;
}

/** Every deployed skirm FHEVM contract (env overrides first), sorted and lower-cased. */
export function skirmContracts(): string[] {
  const all = [...Object.values(zamaConfig.contracts), ...Object.values(sepolia.contracts)];
  return normalise(all.filter((a): a is `0x${string}` => typeof a === 'string'));
}

function normalise(addresses: readonly string[]): string[] {
  return [...new Set(addresses.map((a) => a.toLowerCase()))].sort();
}

const nowSec = () => Math.floor(Date.now() / 1000);

/** True while the signature is valid; renews a minute early so a request never reaches the KMS expired. */
export function sessionIsFresh(s: Pick<DecryptSession, 'startTimestamp' | 'durationDays'>, now = nowSec()): boolean {
  return now < s.startTimestamp + s.durationDays * 86_400 - 60;
}

let current: DecryptSession | null = null;
let loaded = false;
const listeners = new Set<() => void>();

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function isSession(v: unknown): v is DecryptSession {
  const s = v as Partial<DecryptSession> | null;
  return (
    !!s &&
    typeof s.account === 'string' &&
    typeof s.chainId === 'number' &&
    Array.isArray(s.contracts) &&
    typeof s.publicKey === 'string' &&
    typeof s.privateKey === 'string' &&
    typeof s.signature === 'string' &&
    typeof s.startTimestamp === 'number' &&
    typeof s.durationDays === 'number'
  );
}

/** Picks up a session saved by this tab before a reload (once). */
function load(): void {
  if (loaded) return;
  loaded = true;
  try {
    const raw = storage()?.getItem(SESSION_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (isSession(parsed) && sessionIsFresh(parsed)) current = parsed;
    else if (raw) storage()?.removeItem(SESSION_STORAGE_KEY);
  } catch {
    /* unreadable or blocked storage: start locked */
  }
}

function set(next: DecryptSession | null): void {
  loaded = true;
  current = next;
  try {
    if (next) storage()?.setItem(SESSION_STORAGE_KEY, JSON.stringify(next));
    else storage()?.removeItem(SESSION_STORAGE_KEY);
  } catch {
    /* memory still holds it for this page */
  }
  for (const l of [...listeners]) l();
}

/** The open session for (account, chain), or null. An expired or mismatched one is dropped. */
export function getDecryptSession(account: string, chainId: number): DecryptSession | null {
  const s = peekDecryptSession();
  if (!s) return null;
  if (s.account !== account.toLowerCase() || s.chainId !== chainId) {
    // Another account or chain is now signing: the old authorisation must not be used for it.
    set(null);
    return null;
  }
  return s;
}

/** The open session whatever the account (for the indicator), or null once expired. */
export function peekDecryptSession(): DecryptSession | null {
  load();
  if (current && !sessionIsFresh(current)) set(null);
  return current;
}

/**
 * Render-safe read for useSyncExternalStore: never writes or notifies (an expired session reads as
 * null here; the next peek or a Lock clears it for real).
 */
export function decryptSessionSnapshot(): DecryptSession | null {
  load();
  return current && sessionIsFresh(current) ? current : null;
}

/** Signs one EIP-712 request for every skirm contract (plus `extra`) and stores it as the session. */
export async function openDecryptSession(
  instance: SessionInstance,
  signer: SessionSigner,
  account: string,
  chainId: number,
  extra: readonly string[] = [],
): Promise<DecryptSession> {
  let contracts = normalise([...skirmContracts(), ...extra]);
  // Over the SDK's cap: sign for just the contracts asked for (rare: only with odd env overrides).
  if (contracts.length > MAX_SESSION_CONTRACTS) contracts = normalise(extra);
  const start = nowSec();
  const { publicKey, privateKey } = instance.generateKeypair();
  const eip712 = instance.createEIP712(publicKey, contracts, start, DECRYPT_SESSION_DAYS);
  const signature = await trackStep('sign', () =>
    signer.signTypedData(
      eip712.domain as unknown as Record<string, unknown>,
      { UserDecryptRequestVerification: [...eip712.types.UserDecryptRequestVerification] },
      eip712.message as unknown as Record<string, unknown>,
    ),
  );
  const session: DecryptSession = {
    account: account.toLowerCase(),
    chainId,
    contracts,
    publicKey,
    privateKey,
    signature: signature.replace(/^0x/, ''),
    startTimestamp: start,
    durationDays: DECRYPT_SESSION_DAYS,
  };
  set(session);
  return session;
}

/**
 * The session to decrypt `contracts` with: the open one when it covers them, else a new signature
 * (the only time a reveal prompts the wallet).
 */
export async function ensureDecryptSession(
  instance: SessionInstance,
  signer: SessionSigner,
  account: string,
  chainId: number,
  contracts: readonly string[],
): Promise<DecryptSession> {
  const open = getDecryptSession(account, chainId);
  const wanted = normalise(contracts);
  if (open && wanted.every((c) => open.contracts.includes(c))) return open;
  return openDecryptSession(instance, signer, account, chainId, wanted);
}

/** "Lock": forgets the keypair and signature (memory and sessionStorage). */
export function lockDecryptSession(): void {
  load();
  if (current) set(null);
  else storage()?.removeItem(SESSION_STORAGE_KEY);
}

/** Subscribes to open / lock changes (useSyncExternalStore). */
export function subscribeDecryptSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Wallet events that end the session. */
interface WalletEvents {
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
}

/**
 * Locks the session when the wallet switches to another account or chain. Wallets also fire these
 * events with the same account or chain (on connect, or after a reload), which must not lock.
 * Returns the unsubscribe.
 */
export function lockOnWalletChange(eth: WalletEvents | null | undefined): () => void {
  if (!eth?.on) return () => {};
  const onAccounts = (accounts: unknown) => {
    const s = peekDecryptSession();
    const next = Array.isArray(accounts) && typeof accounts[0] === 'string' ? accounts[0].toLowerCase() : null;
    if (s && next !== s.account) lockDecryptSession();
  };
  const onChain = (chainId: unknown) => {
    const s = peekDecryptSession();
    const next = typeof chainId === 'string' ? Number.parseInt(chainId, chainId.startsWith('0x') ? 16 : 10) : Number(chainId);
    if (s && next !== s.chainId) lockDecryptSession();
  };
  eth.on('accountsChanged', onAccounts);
  eth.on('chainChanged', onChain);
  return () => {
    eth.removeListener?.('accountsChanged', onAccounts);
    eth.removeListener?.('chainChanged', onChain);
  };
}

/** Tests only: forget the in-memory copy so the next read goes back to sessionStorage. */
export function resetDecryptSessionForTests(): void {
  current = null;
  loaded = false;
  listeners.clear();
}
