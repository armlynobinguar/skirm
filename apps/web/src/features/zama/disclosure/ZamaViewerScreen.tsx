'use client';
// /zama/viewer screen: reads the share link from the query and mounts the viewer. The viewer (ethers,
// the ABIs, the wallet and the relayer SDK loader) is code-split and only loaded in the browser.
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import { Suspense, useMemo } from 'react';
import { Skeleton } from '@/components/states/Skeleton';
import { parseShareLink } from './disclosure';
import s from './disclosure.module.css';

const ZamaViewer = dynamic(() => import('./ZamaViewer').then((m) => m.ZamaViewer), { ssr: false, loading: () => <Skeleton rows={3} /> });

function Viewer() {
  const params = useSearchParams();
  const link = useMemo(() => parseShareLink(new URLSearchParams(params?.toString() ?? '')), [params]);
  return <ZamaViewer link={link} />;
}

export function ZamaViewerScreen() {
  return (
    <div className={s.screen} data-testid="screen-zama-viewer">
      <Suspense fallback={<Skeleton rows={3} />}>
        <Viewer />
      </Suspense>
      <p className={s.note}>
        Selective disclosure on Zama FHEVM (Sepolia): the holder added this one wallet to the ciphertext’s access list. The value never
        went public, and the grant covers this exact value only.
      </p>
    </div>
  );
}
