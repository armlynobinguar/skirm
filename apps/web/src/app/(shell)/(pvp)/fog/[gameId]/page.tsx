import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { FogWatchScreen } from '@/features/zama/fog/FogWatchScreen';
import { shareMeta } from '@/lib/share-meta';
import { routes } from '@/lib/routes';
import { zamaConfig } from '@/lib/zama/config';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ gameId: string }>;
}): Promise<Metadata> {
  const { gameId } = await params;
  return shareMeta(
    `Fog Skirm #${gameId}`,
    'Watch a fully on-chain hidden-information duel on Zama FHEVM, then replay it round by round and check every outcome against the chain.',
    routes.fogWatch(gameId),
  );
}

export default async function Page({ params }: { params: Promise<{ gameId: string }> }) {
  // Zama features are off unless NEXT_PUBLIC_ZAMA_ENABLED is set at build time.
  if (!zamaConfig.enabled) notFound();
  const { gameId } = await params;
  return <FogWatchScreen gameId={gameId} />;
}
