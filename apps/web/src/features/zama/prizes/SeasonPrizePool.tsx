'use client';
// The Leaderboards' season prize card on Zama (NEXT_PUBLIC_ZAMA_ENABLED, SeasonPrizes deployed; NEAR
// off). "Prize pool 🔒 cSKIRM": the pool is encrypted and never opened, so the card shows how many
// contributions it took and the public split, not an amount. Anyone can "Add to the pool" (the amount
// is encrypted in this tab). A wallet that placed last season (or this one, once paid) gets
// "Your prize 🔒 · Reveal", which user-decrypts the prize only it can read.
import { DEFAULTS } from '@skirm/shared';
import { Button, TextField } from '@skirm/ui';
import { useEffect, useRef, useState } from 'react';
import { zamaConfig } from '@/lib/zama/config';
import { encryptU64, formatUnits6, isZeroHandle, type Hex } from '@/lib/zama/fhe';
import { getFhevmInstance } from '@/lib/zama/relayer';
import { connectEvmWallet, restoreEvmWallet } from '@/lib/zama/wallet';
import { errorMessage } from '@/features/zama/credits/CSkirmBalance';
import { explorerUrl, readOnlyRunner } from '@/features/zama/randomness/randomness';
import { approveOperator, parseCskirm } from '@/features/zama/stakes/stakes';
import { SealBadge, WhoCanSee } from '@/features/zama/privacy/WhoCanSee';
import { prizesApi, revealHandle, splitLabel, type ChainPrizeSeason, type PrizesApi } from './prizes';
import s from './prizes.module.css';

export interface SeasonPrizePoolProps {
  /** The current season's number (its pool takes contributions). */
  season: number;
  /** Tests: the chain. */
  api?: PrizesApi;
  contract?: string;
  address?: string | null;
}

/** The newest season (this one, else the last) that paid `who` a prize, with its handle. */
async function findPrize(api: PrizesApi, season: number, who: string): Promise<{ season: number; handle: Hex } | null> {
  for (const n of [season, season - 1]) {
    if (n < 1) continue;
    const handle = await api.prizeOf(n, who);
    if (!isZeroHandle(handle)) return { season: n, handle };
  }
  return null;
}

export function SeasonPrizePool({ season, api: injected, contract: fixedContract, address: fixedAddress }: SeasonPrizePoolProps) {
  const contract = fixedContract ?? zamaConfig.contracts.prizes ?? '';
  const reader = useRef<PrizesApi | null>(null);
  if (!reader.current) reader.current = injected ?? prizesApi(readOnlyRunner(), contract);
  const [pool, setPool] = useState<ChainPrizeSeason | null>(null);
  const [address, setAddress] = useState<string | null>(fixedAddress ?? null);
  const [prize, setPrize] = useState<{ season: number; handle: Hex } | null>(null);
  const [revealed, setRevealed] = useState<bigint | null>(null);
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState<'fund' | 'reveal' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tx, setTx] = useState<string | null>(null);

  useEffect(() => {
    if (fixedAddress !== undefined) return;
    let gone = false;
    void restoreEvmWallet()
      .then((c) => !gone && setAddress(c?.address.toLowerCase() ?? null))
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [fixedAddress]);

  useEffect(() => {
    const api = reader.current!;
    let gone = false;
    void (async () => {
      try {
        const p = await api.season(season);
        if (!gone) setPool(p);
        if (address) {
          const mine = await findPrize(api, season, address);
          if (!gone) setPrize(mine);
        }
      } catch {
        // RPC hiccup: the card stays as it was; the next render or visit retries.
      }
    })();
    return () => {
      gone = true;
    };
  }, [season, address, tx]);

  const amountBase = parseCskirm(amount);

  const run = async (kind: 'fund' | 'reveal', fn: (ctx: { me: string; instance: Awaited<ReturnType<typeof getFhevmInstance>>; signer: Awaited<ReturnType<typeof connectEvmWallet>>['signer'] }) => Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      const conn = await connectEvmWallet();
      const me = conn.address.toLowerCase();
      setAddress(me);
      const instance = await getFhevmInstance(conn.eip1193);
      await fn({ me, instance, signer: conn.signer });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const fund = () =>
    run('fund', async ({ me, instance, signer }) => {
      if (amountBase === null || amountBase === 0n) throw new Error('Enter an amount in cSKIRM, e.g. 10.');
      const credits = zamaConfig.contracts.credits;
      if (!credits) throw new Error('cSKIRM is not deployed yet.');
      // One-time: SeasonPrizes may pull cSKIRM, but only on a contribution this wallet signs.
      await approveOperator(signer, credits, me, contract);
      const enc = await encryptU64(instance, contract, me, amountBase);
      const api = injected ?? prizesApi(signer, contract);
      setTx(await api.fund(season, enc));
      setAmount('');
    });

  const reveal = () =>
    run('reveal', async ({ me, instance, signer }) => {
      const mine = prize ?? (await findPrize(reader.current!, season, me));
      if (!mine) throw new Error('This wallet was not paid a prize.');
      setPrize(mine);
      setRevealed(await revealHandle(instance, signer, contract, mine.handle));
    });

  if (!pool) return null;
  const txLink = tx ? explorerUrl(tx as `0x${string}`) : null;
  const n = pool.contributions;

  return (
    <section className={`sk-panel ${s.card}`} data-testid="zama-season-prizes">
      <div className={s.head}>
        <span className={s.title}>
          Prize pool <SealBadge state="sealed">cSKIRM</SealBadge>
        </span>
        <span className={s.muted} data-testid="zama-prizes-count">
          {n === 0 ? 'No contributions yet' : `${n} sealed contribution${n === 1 ? '' : 's'}`}
        </span>
      </div>
      <p className={s.muted}>
        At season end the top {DEFAULTS.season.splitBps.length} split it {splitLabel()}, paid by confidential transfer. Only each winner can see their prize.
      </p>
      <WhoCanSee topic="prizes" />

      {pool.paid ? (
        <p className={s.muted} data-testid="zama-prizes-paid">
          Season {season} is paid out · {pool.winners} {pool.winners === 1 ? 'winner' : 'winners'}
        </p>
      ) : (
        <div className={s.row}>
          <TextField
            label="Add"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            suffix="cSKIRM"
            mono
            inputMode="decimal"
            placeholder="10"
            {...(amount && amountBase === null ? { error: 'Up to 6 decimals' } : {})}
            data-testid="zama-prizes-amount"
          />
          <Button variant="primary" size="sm" onClick={() => void fund()} disabled={busy !== null || !amountBase} data-testid="zama-prizes-fund">
            {busy === 'fund' ? 'Encrypting…' : 'Add to the pool'}
          </Button>
        </div>
      )}

      {prize ? (
        revealed !== null ? (
          <p className={s.result} data-testid="zama-prizes-mine">
            Your Season {prize.season} prize: <span className={s.good}>{formatUnits6(revealed)} cSKIRM</span>
            <span className={s.muted}> · only you can see this</span>
          </p>
        ) : (
          <Button variant="secondary" size="sm" onClick={() => void reveal()} disabled={busy !== null} data-testid="zama-prizes-reveal">
            {busy === 'reveal' ? 'Decrypting…' : 'Your prize 🔒 · Reveal'}
          </Button>
        )
      ) : null}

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
