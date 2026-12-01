'use client';
// "Sealed draft 🔒" on the draft-mode ban screen (behind NEXT_PUBLIC_ZAMA_ENABLED).
//
// Taken in turns, whoever bans second sees the first ban and can answer it. Here the player picks a
// rival skill (or a pass), the pick is encrypted in this tab with the Zama relayer SDK and submitted
// to SealedDraft; the tab sends v2_draft_seal, so the server turns the draft simultaneous for both
// crews. The rival's pick shows only as "Rival has picked 🔒". Once both are in (or the on-chain
// deadline resolves a rival who never picks) the picks are revealed together on chain, with the KMS
// proof checked there, and this tab sends v2_draft_revealed so the server lands every ban at once.
import { Button } from '@skirm/ui';
import { useEffect, useRef, useState } from 'react';
import { useRealtime } from '@/lib/services';
import { getFhevmInstance } from '@/lib/zama/relayer';
import { connectEvmWallet, type EvmConnection } from '@/lib/zama/wallet';
import { errorMessage } from '@/features/zama/credits/CSkirmBalance';
import { shortAddress } from '@/features/zama/credits/credits';
import { explorerUrl } from '@/features/zama/randomness/randomness';
import { SealBadge } from '@/features/zama/privacy/WhoCanSee';
import { sideOf } from '@/features/zama/sealed/sealed';
import { other } from '@/features/v2/common';
import type { V2MatchView } from '@/features/v2/v2Store';
import { draftAddress, pickValues, sealDraftPicks, sealedDraftApi, type ChainDraft, type DraftResult, type DraftStep } from './sealedDraft';
import { rememberDraftProof } from './proofs';
import s from '@/features/zama/sealed/sealed.module.css';

const STEP_TEXT: Record<DraftStep | 'connect' | 'opening', string> = {
  connect: 'Connecting your EVM wallet…',
  opening: 'Asking the server to make the draft simultaneous…',
  create: 'Opening the draft on Sepolia…',
  encrypt: 'Encrypting your ban in this tab…',
  submit: 'Sealing it on chain (confirm in your wallet)…',
  waiting: 'Your ban is sealed 🔒. Waiting for the rival…',
  reveal: 'Both in (or the deadline passed). Revealing on chain…',
  finalize: 'Checking the decryption proof on chain…',
  revealed: 'Revealed on Sepolia.',
};

/** How long the tab waits for the server to open the sealed draft after v2_draft_seal. */
export const OPEN_TIMEOUT_MS = 10_000;
/** How often the tab re-tells the server the reveal is final, until the server has read it. */
export const REVEALED_RESEND_MS = 5_000;

type Phase =
  | { kind: 'idle' }
  | { kind: 'busy'; step: DraftStep | 'connect' | 'opening'; address?: string }
  | { kind: 'done'; result: DraftResult }
  | { kind: 'error'; message: string };

export function SealedDraftPanel({ view }: { view: V2MatchView }) {
  const rt = useRealtime();
  const d = view.draft;
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [chain, setChain] = useState<ChainDraft | null>(null);
  const [choice, setChoice] = useState<string>('');
  const abort = useRef<AbortController | null>(null);
  // Between v2_draft_seal and the server's sealed v2_draft: the connection waiting to pick.
  const pending = useRef<{ conn: EvmConnection; skillId: string | null; contract: string } | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  let contract: string | null = null;
  try {
    contract = draftAddress();
  } catch {
    contract = null;
  }

  const team = view.team;
  const sealed = d?.sealed;
  const sealingHere = !!sealed?.teams.includes(team);

  // The server opened the sealed draft with this crew in it: pick on chain.
  useEffect(() => {
    const p = pending.current;
    if (!p || !sealed || !sealed.teams.includes(team) || !d) return;
    pending.current = null;
    const ctl = new AbortController();
    abort.current = ctl;
    void (async () => {
      try {
        const instance = await getFhevmInstance(p.conn.eip1193);
        const result = await sealDraftPicks({
          api: sealedDraftApi(p.conn.signer, p.contract),
          instance,
          contract: p.contract,
          user: p.conn.address,
          matchId: view.matchId,
          team,
          poolSizes: sealed.poolSizes,
          picks: sealed.picks,
          values: pickValues(d.pool, [p.skillId]),
          signal: ctl.signal,
          onStep: (step, m) => {
            setChain(m);
            setPhase({ kind: 'busy', step, address: p.conn.address });
          },
        });
        if (result.finalizeTx) rememberDraftProof(view.matchId, result.finalizeTx);
        setPhase({ kind: 'done', result });
        rt.send({ type: 'v2_draft_revealed', matchId: view.matchId });
      } catch (e) {
        if (!ctl.signal.aborted) setPhase({ kind: 'error', message: errorMessage(e) });
      }
    })();
  }, [sealed, team, d, rt, view.matchId]);

  // The server opened nothing in time (it refused the seal: a ban had already landed).
  useEffect(() => {
    if (phase.kind !== 'busy' || phase.step !== 'opening') return;
    const t = setTimeout(() => {
      if (!pending.current) return;
      pending.current = null;
      setPhase({ kind: 'error', message: 'The server did not open a sealed draft: a ban had already landed, so this draft stays in turns.' });
    }, OPEN_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [phase]);

  // Revealed here but the server has not read it yet (its RPC can lag a block): tell it again.
  const serverHasIt = !!d && (d.done || !!sealed?.in.includes(team));
  useEffect(() => {
    if (phase.kind !== 'done' || serverHasIt) return;
    const t = setInterval(() => rt.send({ type: 'v2_draft_revealed', matchId: view.matchId }), REVEALED_RESEND_MS);
    return () => clearInterval(t);
  }, [phase.kind, serverHasIt, rt, view.matchId]);

  if (!d) return null;
  // A draft in turns whose first ban already landed can no longer be sealed; nor can a crew that
  // already banned off chain in a sealed draft.
  const offered = !d.done && (sealed ? !sealingHere && !sealed.in.includes(team) : !d.bans.length);
  if (phase.kind === 'idle' && !offered) return null;

  if (!contract) {
    return (
      <div className={`sk-panel ${s.card}`} data-testid="zama-draft">
        <span className="sk-kick">Sealed draft 🔒 · Sepolia</span>
        <p className={s.note}>SealedDraft is not deployed yet, so this draft cannot be sealed on chain.</p>
      </div>
    );
  }

  const start = async () => {
    setPhase({ kind: 'busy', step: 'connect' });
    try {
      const conn = await connectEvmWallet();
      pending.current = { conn, skillId: choice || null, contract: contract! };
      setPhase({ kind: 'busy', step: 'opening', address: conn.address });
      rt.send({ type: 'v2_draft_seal', matchId: view.matchId, address: conn.address });
    } catch (e) {
      setPhase({ kind: 'error', message: errorMessage(e) });
    }
  };

  const mySide = sideOf(team);
  const rivalSide = sideOf(other(team));
  const youPicked = !!chain?.picked[mySide] || phase.kind === 'done';
  const rivalPicked = !!chain?.picked[rivalSide] || !!sealed?.in.includes(other(team)) || phase.kind === 'done';
  const busy = phase.kind === 'busy';
  const proof = phase.kind === 'done' ? explorerUrl(phase.result.finalizeTx, contract) : null;

  return (
    <div className={`sk-panel ${s.card}`} data-testid="zama-draft">
      <span className="sk-kick">Sealed draft 🔒 · Sepolia</span>
      {phase.kind === 'idle' ? (
        <>
          <p className={s.note}>
            Ban at the same time as the rival, so nobody can counter-pick. Your ban is encrypted in this tab with Zama FHE; nobody, not the rival and not
            the game server, can read it until both crews are in, then both are revealed together on chain.
          </p>
          <label className={s.stake}>
            <span className={s.who}>Your ban</span>
            <select className={s.stakeInput} value={choice} onChange={(e) => setChoice(e.target.value)} aria-label="Skill to ban (encrypted)" data-testid="zama-draft-choice">
              <option value="">Pass</option>
              {d.pool.map((p) => (
                <option key={p.skillId} value={p.skillId}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <Button variant="secondary" block onClick={() => void start()} data-testid="zama-draft-start">
            🔒 Seal my ban on Sepolia
          </Button>
        </>
      ) : null}
      {phase.kind !== 'idle' ? (
        <ul className={s.sides} aria-live="polite">
          <li data-testid="zama-draft-you">
            <span className={s.who}>You</span>
            {youPicked ? <SealBadge state="sealed">picked 🔒</SealBadge> : <span className={s.pending}>picking…</span>}
          </li>
          <li data-testid="zama-draft-rival">
            <span className={s.who}>Rival</span>
            {rivalPicked ? <SealBadge state="sealed">Rival has picked 🔒</SealBadge> : <span className={s.pending}>Rival has not picked yet</span>}
          </li>
        </ul>
      ) : null}
      {busy ? (
        <p className={s.note} data-testid="zama-draft-step">
          {STEP_TEXT[phase.step]}
          {phase.address ? <span className={s.mono}> · {shortAddress(phase.address)}</span> : null}
        </p>
      ) : null}
      {phase.kind === 'done' ? (
        <p className={s.note} data-testid="zama-draft-revealed">
          Both bans revealed together.{' '}
          {proof ? (
            <a href={proof} target="_blank" rel="noreferrer" data-testid="zama-draft-proof">
              ✓ revealed on Sepolia
            </a>
          ) : null}
        </p>
      ) : null}
      {phase.kind === 'error' ? (
        <p className={s.error} role="alert">
          {phase.message}
        </p>
      ) : null}
    </div>
  );
}
