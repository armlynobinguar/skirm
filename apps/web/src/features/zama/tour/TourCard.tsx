'use client';
// One step's card in judge mode: what it shows, what is encrypted, what is public, why it takes FHE,
// and Back / Next / Exit. Presentational: JudgeTour owns the state, the spotlight and the keys.
import { Button } from '@skirm/ui';
import { useId, type Ref } from 'react';
import { WhoCanSee } from '@/features/zama/privacy/WhoCanSee';
import type { TourStep } from './steps';
import s from './tour.module.css';

/** Whether the step's element is on the page: still looking, spotlit, or not there. */
export type TargetStatus = 'looking' | 'found' | 'missing';

export interface TourCardProps {
  step: TourStep;
  index: number;
  count: number;
  status: TargetStatus;
  onBack: () => void;
  onNext: () => void;
  onExit: () => void;
  headingRef?: Ref<HTMLHeadingElement>;
}

export function TourCard({
  step,
  index,
  count,
  status,
  onBack,
  onNext,
  onExit,
  headingRef,
}: TourCardProps) {
  const titleId = useId();
  const last = index === count - 1;
  const preview = status === 'missing' && step.preview;
  return (
    <section
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      className={`sk-panel ${s.card}`}
      data-testid="zama-tour"
      data-step={step.id}
    >
      <div aria-live="polite" aria-atomic="true">
        <p className={s.count} data-testid="zama-tour-count">
          Judge mode · step {index + 1} of {count}
        </p>
        <h2 id={titleId} ref={headingRef} tabIndex={-1} className={s.title}>
          {step.title}
        </h2>
        <dl className={s.lines}>
          <div>
            <dt>
              <span aria-hidden="true">🔒</span> Encrypted:
            </dt>
            <dd data-testid="zama-tour-encrypted">{step.encrypted}</dd>
          </div>
          <div>
            <dt>
              <span aria-hidden="true">👁</span> Public:
            </dt>
            <dd data-testid="zama-tour-public">{step.public}</dd>
          </div>
          <div>
            <dt>Why FHE:</dt>
            <dd data-testid="zama-tour-why">{step.whyFhe}</dd>
          </div>
        </dl>
        {step.note ? <p className={s.note}>{step.note}</p> : null}
        {status === 'looking' ? (
          <p className={s.note} data-testid="zama-tour-looking">
            Finding it on the page…
          </p>
        ) : status === 'missing' ? (
          <p className={s.missing} data-testid="zama-tour-missing">
            Nothing to show here right now.{step.missing ? ` ${step.missing}` : ''}
          </p>
        ) : null}
      </div>
      {preview ? (
        <div className={s.preview} data-testid="zama-tour-preview">
          <WhoCanSee topic={preview} tour={false} />
        </div>
      ) : null}
      <div className={s.actions}>
        <Button size="sm" variant="ghost" onClick={onExit} data-testid="zama-tour-exit">
          Exit
        </Button>
        <Button size="sm" onClick={onBack} disabled={index === 0} data-testid="zama-tour-back">
          Back
        </Button>
        <Button size="sm" variant="primary" onClick={onNext} data-testid="zama-tour-next">
          {last ? 'Finish' : 'Next'}
        </Button>
      </div>
      <p className={s.keys}>← → to move · Esc to leave</p>
    </section>
  );
}
