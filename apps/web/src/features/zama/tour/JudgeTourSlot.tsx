'use client';
// Judge mode's overlay, mounted once in the root layout. Nothing without NEXT_PUBLIC_ZAMA_ENABLED.
// useSearchParams needs a Suspense boundary in the app router; the overlay has no fallback.
import { Suspense } from 'react';
import { zamaConfig } from '@/lib/zama/config';
import { JudgeTour } from './JudgeTour';

export function JudgeTourSlot() {
  if (!zamaConfig.enabled) return null;
  return (
    <Suspense fallback={null}>
      <JudgeTour />
    </Suspense>
  );
}
