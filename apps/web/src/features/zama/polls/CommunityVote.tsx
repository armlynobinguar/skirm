'use client';
// The Exchange's "Community vote 🔒" panel: this week's "Skill of the week" (NEXT_PUBLIC_ZAMA_ENABLED).
//
// While the vote is open the page shows only "N sealed votes" and "tallies sealed until <time>": the
// option index is encrypted in this tab before it leaves the browser, and the contract adds it to
// every tally under FHE, so nobody (other voters, the game, the operator) sees how the vote is going
// and nobody can follow the crowd. The voter can reveal its own ballot ("🔒 Reveal my vote") and
// change it until the end. Once the week ends anyone can publish the totals (the worker does too):
// then the result bars show, with a link to the transaction that checked the KMS proof.
import { Button } from '@skirm/ui';
import { pollShares } from '@skirm/shared';
import { useEffect, useRef, useState } from 'react';
import { zamaConfig } from '@/lib/zama/config';
import { isZeroHandle, type Hex } from '@/lib/zama/fhe';
import { getFhevmInstance } from '@/lib/zama/relayer';
import { connectEvmWallet, restoreEvmWallet } from '@/lib/zama/wallet';
import { errorMessage } from '@/features/zama/credits/CSkirmBalance';
import { explorerUrl, readOnlyRunner } from '@/features/zama/randomness/randomness';
import { SealBadge, WhoCanSee } from '@/features/zama/privacy/WhoCanSee';
import {
  POLL_REFRESH_MS,
  closeAndFinalize,
  encryptChoice,
  endLabel,
  pollPhase,
  pollsApi,
  revealMyVote,
  sealedVotesLabel,
  weeklyPollKeys,
  type ChainPoll,
  type PollsApi,
} from './polls';
import s from './polls.module.css';

export interface CommunityVoteProps {
  /** Tests: the chain (default: SealedPolls over the public Sepolia RPC for reads, the wallet for writes). */
  api?: PollsApi;
  /** Tests: the contract address. */
  contract?: string;
  /** Tests: a fixed wallet address instead of the injected wallet's. */
  address?: string | null;
  /** Tests: a fixed clock (ms). */
  now?: () => number;
}

type Busy = 'vote' | 'reveal' | 'publish' | null;

interface Shown {
  id: Hex;
  poll: ChainPoll;
  /** True when this is last week's poll (this week's isn't open yet). */
  lastWeek: boolean;
}

export function CommunityVote({ api: injected, contract: fixedContract, address: fixedAddress, now = Date.now }: CommunityVoteProps) {
  const contract = fixedContract ?? zamaConfig.contracts.polls ?? '';
  const reader = useRef<PollsApi | null>(null);
  if (!reader.current) reader.current = injected ?? pollsApi(readOnlyRunner(), contract);
  const [shown, setShown] = useState<Shown | null>(null);
  const [previous, setPrevious] = useState<{ id: Hex; poll: ChainPoll } | null>(null);
  const [proofTx, setProofTx] = useState<Hex | null>(null);
  const [address, setAddress] = useState<string | null>(fixedAddress ?? null);
  const [ballot, setBallot] = useState<Hex | null>(null);
  const [eligible, setEligible] = useState(true);
  const [mine, setMine] = useState<number | null>(null);
  const [choice, setChoice] = useState<number | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [tx, setTx] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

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

  // This week's poll, else last week's; re-read until the shown one is finalized.
  const finalized = shown?.poll.status === 'finalized';
  useEffect(() => {
    const api = reader.current!;
    let gone = false;
    const read = async () => {
      try {
        const keys = weeklyPollKeys(now());
        const [cur, prev] = await Promise.all([api.get(keys.current.id), api.get(keys.previous.id)]);
        if (gone) return;
        const next: Shown | null = cur.status !== 'none' ? { id: keys.current.id, poll: cur, lastWeek: false } : prev.status !== 'none' ? { id: keys.previous.id, poll: prev, lastWeek: true } : null;
        setShown(next);
        setPrevious(next && !next.lastWeek && prev.status === 'finalized' ? { id: keys.previous.id, poll: prev } : null);
        if (next && address) {
          const [b, ok] = await Promise.all([api.ballotOf(next.id, address), api.isEligible(next.id, address)]);
          if (gone) return;
          setBallot(isZeroHandle(b) ? null : b);
          setEligible(ok);
        }
      } catch {
        // RPC hiccup: the next refresh retries.
      }
    };
    void read();
    const timer = finalized ? null : setInterval(() => void read(), POLL_REFRESH_MS);
    return () => {
      gone = true;
      if (timer) clearInterval(timer);
    };
  }, [address, finalized, now, tick]);

  // The proof link: the transaction that published the totals.
  const proofFor = finalized ? shown!.id : previous?.id ?? null;
  useEffect(() => {
    if (!proofFor) return;
    let gone = false;
    void reader
      .current!.finalizeTx(proofFor)
      .then((h) => !gone && setProofTx(h))
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [proofFor]);

  if (!shown) return null;
  const { poll, id } = shown;
  const phase = pollPhase(poll, Math.floor(now() / 1000));

  const run = async (
    kind: Exclude<Busy, null>,
    fn: (ctx: { api: PollsApi; me: string; instance: Awaited<ReturnType<typeof getFhevmInstance>>; signer: Awaited<ReturnType<typeof connectEvmWallet>>['signer'] }) => Promise<void>,
  ) => {
    setBusy(kind);
    setError(null);
    try {
      const conn = await connectEvmWallet();
      const me = conn.address.toLowerCase();
      setAddress(me);
      const instance = await getFhevmInstance(conn.eip1193);
      await fn({ api: injected ?? pollsApi(conn.signer, contract), me, instance, signer: conn.signer });
      setTick((t) => t + 1);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const vote = () =>
    run('vote', async ({ api, me, instance }) => {
      if (choice === null) throw new Error('Pick an option first.');
      const enc = await encryptChoice(instance, contract, me, choice);
      setTx(await api.vote(id, enc));
      setMine(choice);
      setBallot(null); // re-read: the new ballot has a new handle
    });

  const reveal = () =>
    run('reveal', async ({ api, me, instance, signer }) => {
      setMine(await revealMyVote(instance, signer, contract, await api.ballotOf(id, me)));
    });

  const publish = () =>
    run('publish', async ({ api, instance }) => {
      const p = await closeAndFinalize(api, instance, id);
      setShown({ ...shown, poll: p });
    });

  const voted = ballot !== null || (mine !== null && tx !== null);
  const txLink = tx ? explorerUrl(tx as Hex) : null;

  return (
    <section className={`sk-panel ${s.panel}`} aria-labelledby="zama-vote-title" data-testid="zama-community-vote">
      <div className={s.head}>
        <h2 id="zama-vote-title" className={s.title}>
          Community vote <SealBadge state="sealed">sealed</SealBadge>
        </h2>
        <span className={s.muted} data-testid="zama-vote-count">
          {sealedVotesLabel(poll.voters)}
        </span>
      </div>
      <p className={s.question}>
        {poll.title}
        {shown.lastWeek ? <span className={s.muted}> · last week</span> : null}
      </p>
      <WhoCanSee topic="polls" />

      {phase === 'open' ? (
        <>
          <p className={s.muted} data-testid="zama-vote-sealed">
            Tallies sealed until {endLabel(poll.endTime)} · your vote is encrypted in this tab
          </p>
          {eligible ? (
            <>
              <div className={s.options} role="radiogroup" aria-label={poll.title}>
                {poll.labels.map((label, i) => (
                  <button
                    key={`${i}-${label}`}
                    type="button"
                    role="radio"
                    aria-checked={choice === i}
                    className={choice === i ? s.optionOn : s.option}
                    onClick={() => setChoice(i)}
                    data-testid={`zama-vote-option-${i}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className={s.row}>
                <Button variant="primary" size="sm" onClick={() => void vote()} disabled={busy !== null || choice === null} data-testid="zama-vote-submit">
                  {busy === 'vote' ? 'Encrypting…' : voted ? 'Change my vote 🔒' : 'Vote 🔒'}
                </Button>
              </div>
            </>
          ) : (
            <p className={s.muted}>This vote is open to listed wallets only.</p>
          )}
        </>
      ) : null}

      {phase === 'ending' ? (
        <div className={s.row}>
          <p className={s.muted} data-testid="zama-vote-ending">
            Voting ended · the totals open with a proof
          </p>
          <Button variant="secondary" size="sm" onClick={() => void publish()} disabled={busy !== null} data-testid="zama-vote-publish">
            {busy === 'publish' ? 'Publishing…' : 'Publish the totals'}
          </Button>
        </div>
      ) : null}

      {phase === 'finalized' ? <Results poll={poll} proofTx={proofTx} contract={contract} testId="zama-vote-results" /> : null}

      {voted ? (
        mine !== null ? (
          <p className={s.result} data-testid="zama-vote-mine">
            You voted {poll.labels[mine] ?? 'blank'} <span className={s.muted}>· only you can see this</span>
          </p>
        ) : (
          <Button variant="secondary" size="sm" onClick={() => void reveal()} disabled={busy !== null} data-testid="zama-vote-reveal">
            🔒 Reveal my vote
          </Button>
        )
      ) : null}

      {previous ? (
        <details className={s.previous}>
          <summary>Last week: {previous.poll.title}</summary>
          <Results poll={previous.poll} proofTx={proofTx} contract={contract} testId="zama-vote-previous" />
        </details>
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

/** The public totals as bars, the winner marked, with the KMS-checked transaction. */
function Results({ poll, proofTx, contract, testId }: { poll: ChainPoll; proofTx: Hex | null; contract: string; testId: string }) {
  const shares = pollShares(poll.results);
  const proof = explorerUrl(proofTx, contract);
  return (
    <div className={s.results} data-testid={testId}>
      <ol className={s.bars}>
        {poll.labels.map((label, i) => {
          const sh = shares[i] ?? { votes: 0, percent: 0, winner: false };
          return (
            <li key={`${i}-${label}`} className={sh.winner ? s.winner : undefined}>
              <span className={s.barLabel}>
                <span>
                  {sh.winner ? '★ ' : ''}
                  {label}
                </span>
                <span className={s.barVotes}>
                  {sh.votes} · {sh.percent}%
                </span>
              </span>
              <span className={s.track} aria-hidden="true">
                <span className={s.fill} style={{ width: `${sh.percent}%` }} />
              </span>
            </li>
          );
        })}
      </ol>
      {proof ? (
        <a className={s.link} href={proof} target="_blank" rel="noreferrer" data-testid={`${testId}-proof`}>
          <SealBadge state="open">totals checked with the KMS proof</SealBadge> ↗
        </a>
      ) : null}
    </div>
  );
}
