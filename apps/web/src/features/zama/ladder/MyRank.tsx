'use client';
// "My rank" on the private ladder (Leaderboards, NEXT_PUBLIC_ZAMA_ENABLED). Reads the connected
// wallet's PrivateLadder record from a public Sepolia RPC and shows:
//   - Rating 🔒 · Reveal: a user decryption of the wallet's own rating handle (the contract allows it
//     to the player only), so the number exists only in this tab;
//   - the public tier once revealed, or "Reveal my tier now" while a newer one is pending (anyone may
//     submit revealTier with the KMS proof; the game server also does it after each match);
//   - the match count, and a plain-words note that nobody else, skirm included, can read the rating.
// A wallet that never joined gets "Join the ladder" (register() from its own wallet).
import { Button } from '@skirm/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { zamaConfig } from '@/lib/zama/config';
import { type Hex } from '@/lib/zama/fhe';
import { getFhevmInstance } from '@/lib/zama/relayer';
import { connectEvmWallet, restoreEvmWallet } from '@/lib/zama/wallet';
import { errorMessage } from '@/features/zama/credits/CSkirmBalance';
import { SealBadge, WhoCanSee } from '@/features/zama/privacy/WhoCanSee';
import { explorerUrl, readOnlyRunner } from '@/features/zama/randomness/randomness';
import { ladderApi, matchesLabel, rankState, revealMyRating, revealTierNow, tierLabel, type LadderApi, type MyLadder } from './ladder';
import s from './ladder.module.css';
import { useHideOnLock } from '@/features/zama/privacy/RevealSession';

type Busy = null | 'connect' | 'join' | 'rating' | 'tier';

export interface MyRankProps {
  /** Tests: the chain (reads and writes). */
  api?: LadderApi;
  contract?: string;
  /** Tests: the connected wallet (null: none). */
  address?: string | null;
}

export function MyRank({ api: injected, contract: fixedContract, address: fixedAddress }: MyRankProps) {
  const contract = fixedContract ?? zamaConfig.contracts.ladder ?? '';
  const reader = useRef<LadderApi | null>(null);
  if (!reader.current) reader.current = injected ?? ladderApi(readOnlyRunner(), contract);
  const [address, setAddress] = useState<string | null>(fixedAddress ?? null);
  const [me, setMe] = useState<MyLadder | null>(null);
  const [rating, setRating] = useState<number | null>(null);
  // Lock (or an account / chain switch) hides what was decrypted here.
  useHideOnLock(() => setRating(null));
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [tx, setTx] = useState<string | null>(null);
  const ratingHandle = useRef<Hex | null>(null);

  /** Re-reads the record; a new rating handle (a match was reported) hides the old revealed value. */
  const refresh = useCallback(async (who: string) => {
    const m = await reader.current!.me(who);
    if (ratingHandle.current !== m.ratingHandle) setRating(null);
    ratingHandle.current = m.ratingHandle;
    setMe(m);
  }, []);

  // Pick up an already-authorised wallet without prompting, and follow account changes.
  useEffect(() => {
    if (fixedAddress !== undefined) return;
    let alive = true;
    const load = () =>
      restoreEvmWallet()
        .then((c) => {
          if (!alive) return;
          setMe(null);
          setRating(null);
          setAddress(c?.address.toLowerCase() ?? null);
        })
        .catch(() => undefined);
    void load();
    const eth = (window as unknown as { ethereum?: { on?: (e: string, f: () => void) => void; removeListener?: (e: string, f: () => void) => void } }).ethereum;
    eth?.on?.('accountsChanged', load);
    return () => {
      alive = false;
      eth?.removeListener?.('accountsChanged', load);
    };
  }, [fixedAddress]);

  useEffect(() => {
    if (!address) return;
    void refresh(address).catch((e: unknown) => setError(errorMessage(e)));
  }, [address, refresh]);

  const run = async (kind: Exclude<Busy, null>, fn: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  /** A signing connection on Sepolia, and the writer for it. */
  const wallet = async () => {
    const conn = await connectEvmWallet();
    const who = conn.address.toLowerCase();
    setAddress(who);
    return { conn, who, api: injected ?? ladderApi(conn.signer, contract) };
  };

  const connect = () => run('connect', async () => void (await wallet()));

  const join = () =>
    run('join', async () => {
      const { who, api } = await wallet();
      setTx(await api.register());
      await refresh(who);
    });

  const revealRating = () =>
    run('rating', async () => {
      const { conn, who } = await wallet();
      const m = await reader.current!.me(who);
      const instance = await getFhevmInstance(conn.eip1193);
      const value = await revealMyRating(instance, conn.signer, contract, m.ratingHandle);
      ratingHandle.current = m.ratingHandle;
      setMe(m);
      setRating(value);
    });

  const revealTier = () =>
    run('tier', async () => {
      const { conn, who, api } = await wallet();
      const m = await reader.current!.me(who);
      if (!m.tierPending) {
        setMe(m); // someone (the game server) revealed it meanwhile
        return;
      }
      const instance = await getFhevmInstance(conn.eip1193);
      setTx((await revealTierNow(instance, api, who, m.tierHandle)).tx);
      await refresh(who);
    });

  const state = me ? rankState(me) : null;
  const txLink = tx ? explorerUrl(tx as Hex) : null;

  return (
    <section aria-labelledby="zama-my-rank" className={s.card} data-testid="zama-my-rank">
      <div className={s.head}>
        <h2 id="zama-my-rank" className={s.h2}>
          My rank <SealBadge state="sealed">private ladder</SealBadge>
        </h2>
        <span className={s.chain}>PrivateLadder · Sepolia</span>
      </div>

      {!address ? (
        <>
          <p className={s.note}>Connect the EVM wallet you play ranked with to see your rank on the private ladder.</p>
          <div className={s.actions}>
            <Button size="sm" icon="wallet" loading={busy === 'connect'} onClick={() => void connect()} data-testid="zama-rank-connect">
              Connect EVM wallet
            </Button>
          </div>
        </>
      ) : !me ? (
        <p className={s.note} data-testid="zama-rank-loading">
          Reading the ladder…
        </p>
      ) : state === 'unregistered' ? (
        <>
          <p className={s.note} data-testid="zama-rank-unregistered">
            You are not on the private ladder yet. Join from this wallet: you get a starting rating near 1200 (Silver) that is encrypted on
            chain, and every ranked match moves it under encryption.
          </p>
          <div className={s.actions}>
            <Button variant="primary" size="sm" loading={busy === 'join'} onClick={() => void join()} data-testid="zama-rank-join">
              Join the ladder
            </Button>
          </div>
        </>
      ) : (
        <>
          <dl className={s.stats}>
            <div>
              <dt>Rating</dt>
              <dd data-testid="zama-rank-rating">
                {rating !== null ? (
                  <>
                    <span className={s.value}>{rating}</span>
                    <span className={s.note}>only you can see this</span>
                  </>
                ) : (
                  <>
                    <SealBadge state="sealed">sealed</SealBadge>
                    <Button size="sm" loading={busy === 'rating'} onClick={() => void revealRating()} data-testid="zama-rank-reveal-rating">
                      Reveal
                    </Button>
                  </>
                )}
              </dd>
            </div>
            <div>
              <dt>Tier</dt>
              <dd data-testid="zama-rank-tier">
                {state === 'revealed' ? (
                  <SealBadge state="open">{tierLabel(me.tier)}</SealBadge>
                ) : state === 'unrated' ? (
                  <span>
                    {tierLabel(me.tier)} <span className={s.note}>(starting tier: your first rated match sets it)</span>
                  </span>
                ) : (
                  <>
                    <span>
                      {tierLabel(me.tier)} <span className={s.note}>· a new tier is waiting</span>
                    </span>
                    <Button size="sm" loading={busy === 'tier'} onClick={() => void revealTier()} data-testid="zama-rank-reveal-tier">
                      Reveal my tier now
                    </Button>
                  </>
                )}
              </dd>
            </div>
            <div>
              <dt>Matches</dt>
              <dd data-testid="zama-rank-matches">{matchesLabel(me.matches)}</dd>
            </div>
          </dl>
          <p className={s.note} data-testid="zama-rank-privacy">
            Nobody else can read your exact rating: not other players, not skirm, not the game server. It is an FHE ciphertext on Sepolia
            that only your wallet may decrypt, so Reveal asks your wallet to sign and the number is decrypted in this tab. The public sees
            only your tier (Bronze to Master) and how many matches you played.
          </p>
        </>
      )}

      <WhoCanSee topic="ladder" />
      {txLink ? (
        <a className={s.link} href={txLink} target="_blank" rel="noreferrer">
          Transaction ↗
        </a>
      ) : null}
      {error ? (
        <p className={s.error} role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
