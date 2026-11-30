import type { Metadata } from 'next';
import { VerifyScreen } from '@/features/verify/VerifyScreen';
import { config } from '@/lib/config';
import { shareMeta } from '@/lib/share-meta';
import { routes } from '@/lib/routes';

export const metadata: Metadata = shareMeta(
  'Verify a match',
  config.near.enabled
    ? 'Recompute a skirm match log in your browser and compare it with the result recorded on NEAR.'
    : 'Recompute a skirm match log in your browser and check a sealed round against Zama on Sepolia.',
  routes.verify(),
);

export default function Page() {
  return <VerifyScreen />;
}
