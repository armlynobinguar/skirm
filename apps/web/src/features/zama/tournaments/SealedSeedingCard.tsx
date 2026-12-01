'use client';
// "Sealed seeding · Sepolia" on a sealed tournament's page (NEXT_PUBLIC_ZAMA_ENABLED).
//
// While it takes players: "Entry: N cSKIRM" and the join flow (link the wallet, approve
// SealedTournament for cSKIRM once, register on chain, then take the seat here). Once full: the
// api's operator draws the bracket seed with FHE randomness on chain and opens it with a KMS proof;
// anyone can nudge it with "Draw the seed". Then "Bracket seeded on Sepolia 🔒→✅" with the seed, a
// link to the proof transaction and "Recompute bracket", which re-reads the chain and re-runs the
// shuffle in this tab. At the end: "Your prize 🔒 · Reveal" for the two finalists, and on a
// cancelled tournament "Refund my entry".
import { Button } from '@skirm/ui';
import { useEffect, useRef, useState } from 'react';
import type { TournamentDetail } from '@/lib/api/lobbyTypes';
import type { ApiClient } from '@/lib/api/client';
import { zamaConfig } from '@/lib/zama/config';
import { formatUnits6 } from '@/lib/zama/fhe';
import { getFhevmInstance } from '@/lib/zama/relayer';
import { trackStep } from '@/lib/zama/steps';
import { connectEvmWallet } from '@/lib/zama/wallet';
import { errorMessage } from '@/features/zama/credits/CSkirmBalance';
import { linkMessage } from '@/features/zama/auctions/auctions';
import { SealBadge, WhoCanSee } from '@/features/zama/privacy/WhoCanSee';
import { explorerUrl, readOnlyRunner, shortSeed } from '@/features/zama/randomness/randomness';
import { approveOperator } from '@/features/zama/stakes/stakes';
import { firstRoundSeats, recomputeBracket, revealPrize, tournamentApi, type RecomputeResult, type TournamentApi } from './sealedTournament';
import s from './tournaments.module.css';

export interface SealedSeedingCardProps {
  t: TournamentDetail;
  client: Pick<ApiClient, 'evmLink' | 'linkEvm' | 'joinTournament' | 'seedTournament'>;
  /** The signed-in account (null when signed out). */
  accountId: string | null;
  /** The api answered with a new detail (join, seed). */
  onDetail: (d: TournamentDetail) => void;
  /** Tests: the chain (default: SealedTournament over the public Sepolia RPC for reads, the wallet for writes). */
  api?: TournamentApi;
}

type Busy = 'join' | 'seed' | 'recompute' | 'prize' | 'refund' | null;

export function SealedSeedingCard({ t, client, accountId, onDetail, api: injected }: SealedSeedingCardProps) {
  const contract = t.chain?.contract ?? zamaConfig.contracts.tournament ?? null;
  const reader = useRef<TournamentApi | null>(null);
  if (!reader.current && contract) reader.current = injected ?? tournamentApi(readOnlyRunner(), contract);
  const [busy, setBusy] = useState<Busy>(null);
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [check, setCheck] = useState<RecomputeResult | null>(null);
  const [prize, setPrize] = useState<bigint | 'none' | null>(null);
  const [refunded, setRefunded] = useState(false);
  const [fee, setFee] = useState<bigint | null>(null);

  // The posted fee straight from the chain (the api's whole-cSKIRM figure is shown until it lands).
  useEffect(() => {
    const api = reader.current;
    if (!api) return;
    let gone = false;
    api
      .get(t.id)
      .then((c) => !gone && c.status !== 'none' && setFee(c.entryFee))
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [t.id]);

  const you = accountId ? t.entries.find((e) => e.account.id === accountId) : undefined;
  const full = t.entrants >= t.size;
  const seeded = !!t.chainSeed;
  const finalist = !!you && (you.place === 1 || you.place === 2);
  const feeText = fee !== null ? formatUnits6(fee) : String(t.entryFee ?? 0);
  const paidEntry = (fee ?? BigInt(t.entryFee ?? 0)) > 0n;

  const run = async (kind: Exclude<Busy, null>, fn: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
      setStep(null);
    }
  };

  const join = () =>
    run('join', async () => {
      if (!contract || !accountId) return;
      setStep('Connecting your wallet…');
      const conn = await connectEvmWallet();
      const me = conn.address.toLowerCase();
      const linked = await client.evmLink();
      if (linked.address !== me) {
        setStep('Sign to link this wallet to your account…');
        const signature = await trackStep('sign', () => conn.signer.signMessage(linkMessage(accountId, me)));
        await client.linkEvm({ address: me, signature });
      }
      const api = injected ?? tournamentApi(conn.signer, contract);
      const entry = await api.entry(t.id, me);
      if (!entry.registered) {
        if (paidEntry && zamaConfig.contracts.credits) {
          setStep('Approve SealedTournament to take the entry fee (once)…');
          await approveOperator(conn.signer, zamaConfig.contracts.credits, me, contract);
        }
        setStep(`Paying the ${feeText} cSKIRM entry on Sepolia…`);
        await api.register(t.id);
      }
      setStep('Taking your seat…');
      onDetail(await client.joinTournament(t.id));
    });

  const seed = () =>
    run('seed', async () => {
      setStep('Drawing the seed on Sepolia (about a minute)…');
      onDetail(await client.seedTournament(t.id));
    });

  const recompute = () =>
    run('recompute', async () => {
      if (!reader.current) return;
      setCheck(await recomputeBracket(reader.current, t.id, firstRoundSeats(t.matches, t.entries)));
    });

  const reveal = () =>
    run('prize', async () => {
      if (!contract) return;
      const conn = await connectEvmWallet();
      const instance = await getFhevmInstance(conn.eip1193);
      const entry = await (reader.current ?? tournamentApi(conn.signer, contract)).entry(t.id, conn.address.toLowerCase());
      const v = await revealPrize(instance, conn.signer, contract, entry);
      setPrize(v ?? 'none');
    });

  const refund = () =>
    run('refund', async () => {
      if (!contract) return;
      const conn = await connectEvmWallet();
      await (injected ?? tournamentApi(conn.signer, contract)).refund(t.id, conn.address.toLowerCase());
      setRefunded(true);
    });

  if (!contract) {
    return (
      <section className={`sk-panel ${s.card}`} data-testid="zama-tournament">
        <span className="sk-kick">Sealed seeding · Sepolia</span>
        <p className={s.muted}>SealedTournament is not deployed on this build yet.</p>
      </section>
    );
  }

  const link = explorerUrl((t.chainSeedTx as `0x${string}` | null | undefined) ?? null, contract);

  return (
    <section className={`sk-panel ${s.card}`} data-testid="zama-tournament" aria-labelledby="zama-tournament-h">
      <span className="sk-kick" id="zama-tournament-h">
        Sealed seeding · Sepolia
      </span>
      <p className={s.prize} data-testid="zama-tournament-entry">
        Entry: {paidEntry ? `${feeText} cSKIRM` : 'free'}
      </p>
      <p className={s.muted}>
        {paidEntry ? 'Paid by confidential transfer into escrow. The champion takes 70% of the pool, the runner-up 30%, encrypted to each.' : 'No entry fee, no prizes: the bracket is still drawn on chain.'}
      </p>

      {seeded ? (
        <>
          <p className={s.ok} data-testid="zama-tournament-seeded">
            <SealBadge state="open">Bracket seeded on Sepolia 🔒→✅</SealBadge>
          </p>
          <p className={s.muted}>
            Seed{' '}
            <span className={s.seed} title={t.chainSeed ?? ''} data-testid="zama-tournament-seed">
              {shortSeed(t.chainSeed ?? '')}
            </span>
            {link ? (
              <>
                {' · '}
                <a className={s.link} href={link} target="_blank" rel="noreferrer" data-testid="zama-tournament-proof">
                  KMS proof ↗
                </a>
              </>
            ) : null}
          </p>
          <div className={s.row}>
            <Button size="sm" variant="secondary" onClick={() => void recompute()} disabled={busy !== null} data-testid="zama-tournament-recompute">
              Recompute bracket
            </Button>
          </div>
          {check ? (
            check.ok && check.apiAgrees !== false ? (
              <p className={s.ok} role="status" data-testid="zama-tournament-check">
                ✓ The bracket matches the seed{check.apiAgrees ? ', and the first round here matches the chain' : ''}.
              </p>
            ) : (
              <p className={s.bad} role="alert" data-testid="zama-tournament-check">
                ✗ {check.ok ? 'The first round here does not match the chain.' : `The stored bracket differs from the seed at position ${check.mismatches.map((i) => i + 1).join(', ')}.`}
              </p>
            )
          ) : null}
        </>
      ) : t.status === 'open' ? (
        <p className={s.muted} data-testid="zama-tournament-waiting">
          {full
            ? 'Every seat is taken: the seed is being drawn on Sepolia with FHE randomness. Nobody, skirm included, can know it before.'
            : `The bracket is drawn on Sepolia with FHE randomness once all ${t.size} seats are taken (${t.entrants}/${t.size}).`}
        </p>
      ) : null}

      {t.status === 'open' && full && !seeded && accountId ? (
        <div className={s.row}>
          <Button size="sm" variant="secondary" onClick={() => void seed()} disabled={busy !== null} data-testid="zama-tournament-seed-btn">
            Draw the seed
          </Button>
        </div>
      ) : null}

      {t.status === 'open' && !full && accountId && !you ? (
        <div className={s.row}>
          <Button size="sm" variant="primary" onClick={() => void join()} disabled={busy !== null} data-testid="zama-tournament-join">
            {paidEntry ? `Pay ${feeText} cSKIRM & join 🔒` : 'Register on Sepolia & join'}
          </Button>
        </div>
      ) : null}

      {you?.paid === false ? (
        <p className={s.bad} data-testid="zama-tournament-unpaid">
          Your entry did not arrive in full: you go out to any player who paid.
        </p>
      ) : null}

      {t.status === 'done' && finalist && paidEntry ? (
        prize !== null ? (
          <p className={s.prize} data-testid="zama-tournament-prize">
            {prize === 'none' ? 'No prize was paid to this wallet.' : `Your prize: ${formatUnits6(prize)} cSKIRM`}
          </p>
        ) : (
          <Button size="sm" variant="secondary" onClick={() => void reveal()} disabled={busy !== null} data-testid="zama-tournament-prize-reveal">
            Your prize 🔒 · Reveal
          </Button>
        )
      ) : null}

      {t.status === 'cancelled' && you && paidEntry ? (
        refunded ? (
          <p className={s.ok} data-testid="zama-tournament-refunded">
            ✓ Entry refunded (encrypted to you).
          </p>
        ) : (
          <Button size="sm" variant="secondary" onClick={() => void refund()} disabled={busy !== null} data-testid="zama-tournament-refund">
            Refund my entry
          </Button>
        )
      ) : null}

      {step ? (
        <p className={s.muted} role="status">
          {step}
        </p>
      ) : null}
      <WhoCanSee topic="tournament" />
      {error ? (
        <p className={s.error} role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
