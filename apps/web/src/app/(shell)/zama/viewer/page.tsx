import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ZamaViewerScreen } from '@/features/zama/disclosure/ZamaViewerScreen';
import { routes } from '@/lib/routes';
import { shareMeta } from '@/lib/share-meta';
import { zamaConfig } from '@/lib/zama/config';

export const metadata: Metadata = shareMeta(
  'A shared value',
  'A confidential skirm value shared with one wallet on Zama FHEVM (Sepolia). Only that wallet can decrypt it.',
  routes.zamaViewer(),
);

export default function Page() {
  // Zama features are off unless NEXT_PUBLIC_ZAMA_ENABLED is set at build time.
  if (!zamaConfig.enabled) notFound();
  return <ZamaViewerScreen />;
}
