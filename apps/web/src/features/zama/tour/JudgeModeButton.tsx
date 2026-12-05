'use client';
// "Judge mode · 3-min tour": starts the guided tour of what is encrypted and what is public. Shown
// in the landing page's Zama strip and in each "Who can see this?" panel; `?tour=zama` on any URL
// does the same. Needs no sign-in.
import { Button } from '@skirm/ui';
import { zamaConfig } from '@/lib/zama/config';
import { zamaTour } from './zamaTour';

export function JudgeModeButton({
  size = 'sm',
  'data-testid': testId = 'zama-judge-mode',
}: {
  size?: 'sm' | 'md';
  'data-testid'?: string;
}) {
  if (!zamaConfig.enabled) return null;
  return (
    <Button size={size} icon="lock" onClick={() => zamaTour.start(0)} data-testid={testId}>
      Judge mode · 3-min tour
    </Button>
  );
}
