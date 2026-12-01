// Gas-sponsored calls (EIP-7702), feature-detected, with a plain self-paid send as the fallback.
// NOT LIVE: the server's sponsor stays off until SkirmSponsoredDelegate is deployed and a sponsor
// key is set (docs/gas-sponsorship.md), so today every call here takes the fallback.
//
// When it is on: the player's EOA delegates to SkirmSponsoredDelegate (one signed 7702
// authorization) and signs an EIP-712 SponsoredCall for each game call; skirm's server sends the
// transaction and pays the gas. The game contracts still see the player as msg.sender, so encrypted
// inputs made for (contract, player) work unchanged.
//
// Wallet support is the catch. A 7702 authorization is a raw signature over (chainId, delegate,
// nonce); there is no standard RPC for a site to ask an injected wallet for one, and MetaMask only
// delegates to its own smart account. ethers' JsonRpcSigner (the injected wallet) does not implement
// authorize(). So the sponsored path runs for local keys (ethers Wallet, e.g. an embedded wallet) or an
// account already delegated to the skirm delegate; everyone else sends normally and pays their own gas.
import type { Signer, TransactionRequest } from 'ethers';
import type { SponsorRelayRequest, SponsorStatus } from '@/lib/api/zamaTypes';
import { zamaConfig } from './config';

/** EIP-712 domain name and version of SkirmSponsoredDelegate (verifyingContract: the player's EOA). */
export const SPONSOR_DOMAIN = { name: 'SkirmSponsoredDelegate', version: '1' } as const;
export const SPONSORED_CALL_TYPES = {
  SponsoredCall: [
    { name: 'target', type: 'address' },
    { name: 'data', type: 'bytes' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
};
/** ERC-7201 slot of the delegate's nonce in the player's account storage. */
export const SPONSOR_NONCE_SLOT = '0x92a31a81014b7e6d12e2a4eb0669359384ec69339ad1c76dec317031b574f300';
/** How long a signed call stays valid (the server accepts at most 600 s). */
export const SPONSOR_DEADLINE_SEC = 300;
/** Where a player without Sepolia ETH gets some when the sponsored path is not available. */
export const SEPOLIA_FAUCET_URL = 'https://cloud.google.com/application/web3/faucet/ethereum/sepolia';

export type SponsorSupport =
  | { mode: 'delegated'; delegate: string }
  | { mode: 'authorize'; delegate: string }
  | { mode: 'none'; reason: 'off' | 'not_linked' | 'wrong_address' | 'no_quota' | 'wallet_cannot_authorize' };

/** A signer that can sign a 7702 authorization locally (ethers Wallet / HDNodeWallet), not an injected wallet. */
export function canSignAuthorization(signer: Signer): boolean {
  return typeof (signer as unknown as { authorizeSync?: unknown }).authorizeSync === 'function';
}

/**
 * Which path a call takes for this player: delegated (signature only), authorize (first use: a 7702
 * authorization plus the signature) or none (send normally). `linkedAddress` is the account's linked
 * EVM address; the sponsor only pays for that one.
 */
export function detectSponsorSupport(status: SponsorStatus | null, signer: Signer, signerAddress: string, linkedAddress: string | null): SponsorSupport {
  if (!zamaConfig.enabled || !status?.enabled) return { mode: 'none', reason: 'off' };
  if (!status.linked || !linkedAddress) return { mode: 'none', reason: 'not_linked' };
  if (linkedAddress.toLowerCase() !== signerAddress.toLowerCase()) return { mode: 'none', reason: 'wrong_address' };
  if (status.remaining <= 0) return { mode: 'none', reason: 'no_quota' };
  if (status.delegated) return { mode: 'delegated', delegate: status.delegate };
  if (canSignAuthorization(signer)) return { mode: 'authorize', delegate: status.delegate };
  return { mode: 'none', reason: 'wallet_cannot_authorize' };
}

/** The reads the sponsored path needs from the chain (the wallet's provider). */
export interface SponsorChainReader {
  getStorage(address: string, slot: string): Promise<string>;
  getTransactionCount(address: string, blockTag?: string): Promise<number>;
}

interface Authorizer {
  authorize(req: { address: string; chainId: bigint; nonce: bigint }): Promise<{
    address: string;
    chainId: bigint;
    nonce: bigint;
    signature: { r: string; s: string; yParity: 0 | 1 };
  }>;
}

/** Builds the relay body: the player's signature over the call, plus the authorization on first use. */
export async function buildSponsoredCall(opts: {
  signer: Signer;
  address: string;
  chain: SponsorChainReader;
  support: Extract<SponsorSupport, { mode: 'delegated' | 'authorize' }>;
  target: string;
  data: string;
  nowSec?: number;
}): Promise<SponsorRelayRequest> {
  const { signer, address, chain, support, target, data } = opts;
  const deadline = (opts.nowSec ?? Math.floor(Date.now() / 1000)) + SPONSOR_DEADLINE_SEC;
  const nonce = BigInt(await chain.getStorage(address, SPONSOR_NONCE_SLOT));
  const signature = await signer.signTypedData(
    { ...SPONSOR_DOMAIN, chainId: zamaConfig.chainId, verifyingContract: address },
    SPONSORED_CALL_TYPES,
    { target, data, nonce, deadline },
  );
  const body: SponsorRelayRequest = { target, data, deadline, signature };
  if (support.mode === 'authorize') {
    const txNonce = await chain.getTransactionCount(address, 'pending');
    const a = await (signer as unknown as Authorizer).authorize({ address: support.delegate, chainId: BigInt(zamaConfig.chainId), nonce: BigInt(txNonce) });
    body.authorization = {
      address: a.address,
      chainId: a.chainId.toString(),
      nonce: a.nonce.toString(),
      r: a.signature.r,
      s: a.signature.s,
      yParity: a.signature.yParity,
    };
  }
  return body;
}

/** An answer from the api that the sponsor did not send the call (ApiError statuses). */
export function isSponsorRefusal(e: unknown): boolean {
  const status = (e as { status?: unknown })?.status;
  return typeof status === 'number' && status >= 400 && status !== 500;
}

export interface SendResult {
  hash: string;
  /** True when skirm paid the gas. */
  sponsored: boolean;
}

/**
 * Sends `data` to `target`: through the sponsor when this player can use it, else (or when the sponsor
 * refuses, e.g. the daily limit) as a normal transaction the player pays for. Never both: a call the
 * sponsor accepted is not sent again.
 */
export async function sendMaybeSponsored(opts: {
  signer: Signer;
  address: string;
  chain: SponsorChainReader;
  support: SponsorSupport;
  relay: (body: SponsorRelayRequest) => Promise<{ txHash: string }>;
  target: string;
  data: string;
  tx?: Omit<TransactionRequest, 'to' | 'data'>;
}): Promise<SendResult> {
  const { signer, support, target, data } = opts;
  if (support.mode !== 'none') {
    let body: SponsorRelayRequest | null = null;
    try {
      body = await buildSponsoredCall({ ...opts, support });
    } catch (e) {
      // A rejected signature request is the player saying no: do not fall through to a paid send.
      if ((e as { code?: unknown })?.code === 4001 || (e as { code?: unknown })?.code === 'ACTION_REJECTED') throw e;
    }
    if (body) {
      try {
        const res = await opts.relay(body);
        return { hash: res.txHash, sponsored: true };
      } catch (e) {
        // Only an explicit refusal falls back (limit, refused call, gas spike, sponsor off). Without
        // an answer (status 0, a timeout) the sponsor may have sent it: do not send it a second time.
        if (!isSponsorRefusal(e)) throw e;
      }
    }
  }
  const sent = await signer.sendTransaction({ ...opts.tx, to: target, data });
  return { hash: sent.hash, sponsored: false };
}
