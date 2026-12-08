'use client';
// v2 match, draft mode: the ban phase between accept and lock-in. Each crew in turn bans one of the
// rival's equipped skills, shown by its public name only (never its text); the banned skill is off
// the rival crew for this match. On your step: pick a skill or pass before the clock runs out (the
// server passes for you at 0). The rival's step and every ban so far show as they land; when the last
// step is played the server moves both crews to lock-in.
//
// Sealed draft (Zama): once a crew seals its ban on chain (ZamaDraftSlot), the draft turns
// simultaneous: no turns, one window, and every ban lands at once, so nobody can counter-pick. A
// crew not sealing on chain still bans here, any time in the window; the server holds it unseen.
import type { Team } from '@skirm/engine/v2';
import { Button } from '@skirm/ui';
import { useState } from 'react';
import { mapById } from '@/features/arena/world';
import type { V2DraftBan } from '@/lib/realtime/protocol';
import { useRealtime } from '@/lib/services';
import { ZamaDraftProof, ZamaDraftSlot } from '@/features/zama/draft/ZamaDraftSlot';
import { Countdown, other } from './common';
import v from './v2.module.css';
import type { V2MatchView } from './v2Store';

export function Draft({ view }: { view: V2MatchView }) {
  const rt = useRealtime();
  const map = mapById(view.mapId);
  const d = view.draft;
  // The step this tab already answered (the server's next v2_draft moves on).
  const [sentStep, setSentStep] = useState<number | null>(null);
  // Sealed draft: both crews ban at once. A crew sealing on chain bans through the Zama panel; any
  // other crew bans here, once, any time before the window ends.
  const sealed = d?.sealed && !d.done ? d.sealed : null;
  const sealedIn = !!sealed && (sealed.in.includes(view.team) || sentStep === -1);
  const sealingHere = !!sealed && sealed.teams.includes(view.team);
  const mine = !!d && !d.done && (sealed ? !sealingHere && !sealedIn : d.turn === view.team && sentStep !== d.step);
  const ban = (skillId: string | null) => {
    if (!d || !mine) return;
    rt.send({ type: 'v2_ban', matchId: view.matchId, skillId });
    setSentStep(sealed ? -1 : d.step);
  };
  const status = sealed
    ? sealingHere
      ? 'Sealed draft · your ban is on chain'
      : sealedIn
        ? 'Ban in · waiting for the rival'
        : 'Sealed draft · ban now'
    : !d || (d.turn === null && !d.done)
      ? 'The draft is starting…'
      : d.done
        ? 'Draft over · lock-in is next'
        : d.turn === view.team
          ? mine
            ? 'Your ban'
            : 'Ban sent…'
          : 'The rival is banning';
  return (
    <div className={v.draft} data-testid="v2-draft">
      <header className={v.draftHead}>
        <div>
          <span className="sk-kick">
            Draft · casual · {map?.name ?? view.mapId}
            {sealed ? ' · both crews ban at once' : d && d.steps ? ` · ban ${Math.min(d.step + 1, d.steps)} of ${d.steps}` : ''}
          </span>
          <h1 className="sk-disp" data-testid="v2-draft-status">
            {status}
          </h1>
        </div>
        {d?.by != null ? (
          <span role="timer" aria-label={sealed ? 'Seconds left in the sealed draft' : 'Seconds left for this ban'}>
            <Countdown until={d.by} />
          </span>
        ) : null}
      </header>
      <p className={v.note}>
        {sealed
          ? 'Both crews ban at the same time: neither sees the other ban until both are in, then every ban lands together. No answer by the end of the window passes.'
          : 'Ban one skill the rival crew has equipped; it is unequipped from every rival agent for this match. You see only skill names. A step with no answer passes.'}
      </p>
      <ZamaDraftSlot view={view} />
      <section aria-label="Rival skills">
        <span className="sk-kick">Rival skills</span>
        {d?.pool.length ? (
          <ul className={v.pool} data-testid="v2-draft-pool">
            {d.pool.map((s) => (
              <li key={s.skillId}>
                <button type="button" className={v.banPick} disabled={!mine} onClick={() => ban(s.skillId)} data-testid={`v2-ban-${s.skillId}`}>
                  <b>{s.name}</b>
                  <small>
                    {s.agents} rival agent{s.agents === 1 ? '' : 's'} · {mine ? 'Ban' : sealingHere ? 'Pick it in the sealed draft' : 'Bannable on your turn'}
                  </small>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className={v.note}>The rival has no skills left to ban.</p>
        )}
      </section>
      {mine ? (
        <div className={v.row}>
          <Button variant="ghost" onClick={() => ban(null)} data-testid="v2-ban-pass">
            Pass
          </Button>
        </div>
      ) : null}
      <BanList bans={d?.bans ?? []} team={view.team} matchId={view.matchId} />
    </div>
  );
}

/** Every ban step so far, yours and the rival's (also on the debrief). */
export function BanList({ bans, team, watch = false, matchId }: { bans: V2DraftBan[]; team: Team; watch?: boolean; matchId?: string }) {
  if (!bans.length) return null;
  const who = (t: Team) => (watch ? `Crew ${t}` : t === team ? 'You' : 'Rival');
  return (
    <section aria-label="Bans" data-testid="v2-bans">
      <span className="sk-kick">Bans</span>
      <ol className={v.bans}>
        {bans.map((b) => (
          <li key={b.step} data-you={(!watch && b.team === team) || undefined} data-rival={(!watch && b.team === other(team)) || undefined}>
            <b>{who(b.team)}</b>
            <span>
              {b.skillId ? `banned ${b.name ?? b.skillId}` : b.timedOut ? 'ran out of time · passed' : 'passed'}
              {b.sealed ? ' · 🔒 sealed' : ''}
            </span>
          </li>
        ))}
      </ol>
      {matchId && bans.some((b) => b.sealed) ? <ZamaDraftProof matchId={matchId} /> : null}
    </section>
  );
}
