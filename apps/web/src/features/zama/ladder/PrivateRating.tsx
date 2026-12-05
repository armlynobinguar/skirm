'use client';
// "Your private rating" (profile, NEXT_PUBLIC_ZAMA_ENABLED): the PrivateLadder rating on Sepolia.
//
// The exact rating is a ciphertext only this wallet can decrypt; the public sees the tier. Reveal
// user-decrypts it in this tab; Share 🔒 shows this one value to one address (disclosure.ts).
// Joining is register() from the wallet, which draws an encrypted starting rating.
import { Button, Icon } from '@skirm/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { zamaConfig } from '@/lib/zama/config';
import { isZeroHandle, userDecryptUint, type Hex } from '@/lib/zama/fhe';
import { getFhevmInstance } from '@/lib/zama/relayer';
import { connectEvmWallet, restoreEvmWallet, type EvmConnection } from '@/lib/zama/wallet';
import { errorMessage } from '@/features/zama/credits/CSkirmBalance';
import { shortAddress } from '@/features/zama/credits/credits';
import s from '@/features/zama/credits/credits.module.css';
import { ShareValue } from '@/features/zama/disclosure/ShareValue';
import { WhoCanSee } from '@/features/zama/privacy/WhoCanSee';
import { useHideOnLock } from '@/features/zama/privacy/RevealSession';
import type { AclApi } from '@/features/zama/disclosure/disclosure';
import { ladderApi, tierLabel, type LadderApi, type MyLadder } from './ladder';

export interface PrivateRatingProps {
  /** Tests: the ladder (default: PrivateLadder through the connected wallet). */
  api?: LadderApi;
  /** Tests: the ACL for Share. */
  aclApi?: AclApi;
}

type Busy = null | 'connect' | 'reveal' | 'join';

export function PrivateRating({ api: injected, aclApi }: PrivateRatingProps) {
  // Null until PrivateLadder is deployed (ladderAddress() would throw; the card says so instead).
  const address = zamaConfig.contracts.ladder ?? null;
  const [conn, setConn] = useState<EvmConnection | null>(null);
  const [record, setRecord] = useState<MyLadder | null>(null);
  const [handle, setHandle] = useState<Hex | null>(null);
  const [revealed, setRevealed] = useState<bigint | null>(null);
  // Lock (or an account / chain switch) hides the revealed rating again.
  useHideOnLock(() => setRevealed(null));
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const handleRef = useRef<Hex | null>(null);

  const apiFor = useCallback((runner: EvmConnection['provider'] | EvmConnection['signer']) => injected ?? ladderApi(runner, address!), [injected, address]);

  /** Re-reads the record and handle; a new handle (after a match) hides the old revealed value. */
  const refresh = useCallback(
    async (c: EvmConnection) => {
      const api = apiFor(c.provider);
      const p = await api.me(c.address);
      const h = p.ratingHandle;
      if (handleRef.current !== h) setRevealed(null);
      handleRef.current = h;
      setRecord(p);
      setHandle(h);
    },
    [apiFor],
  );

  useEffect(() => {
    let alive = true;
    const load = () =>
      restoreEvmWallet()
        .then((c) => {
          if (!alive) return;
          setConn(c);
          setRevealed(null);
          setRecord(null);
          setHandle(null);
          handleRef.current = null;
          if (c && address && c.chainId === zamaConfig.chainId) return refresh(c);
        })
        .catch(() => {});
    void load();
    const eth = (window as unknown as { ethereum?: EvmConnection['eip1193'] }).ethereum;
    eth?.on?.('accountsChanged', load);
    eth?.on?.('chainChanged', load);
    return () => {
      alive = false;
      eth?.removeListener?.('accountsChanged', load);
      eth?.removeListener?.('chainChanged', load);
    };
  }, [address, refresh]);

  const run = async (kind: Exclude<Busy, null>, fn: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const connect = () =>
    run('connect', async () => {
      const c = await connectEvmWallet();
      setConn(c);
      if (address) await refresh(c);
    });

  const join = () =>
    run('join', async () => {
      const c = await connectEvmWallet();
      await apiFor(c.signer).register();
      await refresh(c);
    });

  const reveal = () =>
    run('reveal', async () => {
      if (!conn || !handle || !address) return;
      const instance = await getFhevmInstance(conn.eip1193);
      setRevealed(await userDecryptUint(instance, conn.signer, { handle, contractAddress: address }));
    });

  const onSepolia = conn?.chainId === zamaConfig.chainId;
  const joined = !!record?.registered && !!handle && !isZeroHandle(handle);

  return (
    <section aria-labelledby="zama-rating" className={s.card} data-testid="zama-rating">
      <div className={s.head}>
        <h2 id="zama-rating" className={s.h2}>
          Your private rating
        </h2>
        <span className={s.chain}>PrivateLadder · Sepolia</span>
      </div>

      {!address ? (
        <p className={s.note}>PrivateLadder is not deployed yet.</p>
      ) : !conn ? (
        <>
          <p className={s.note}>Connect an EVM wallet on Sepolia to see your encrypted ladder rating.</p>
          <div className={s.actions}>
            <Button size="sm" icon="wallet" loading={busy === 'connect'} onClick={() => void connect()} data-testid="zama-rating-connect">
              Connect EVM wallet
            </Button>
          </div>
        </>
      ) : !onSepolia ? (
        <>
          <p className={s.note}>Your wallet is on another network.</p>
          <div className={s.actions}>
            <Button size="sm" icon="wallet" loading={busy === 'connect'} onClick={() => void connect()} data-testid="zama-rating-switch">
              Switch to Sepolia
            </Button>
          </div>
        </>
      ) : record && !joined ? (
        <>
          <p className={s.note}>
            This wallet is not on the private ladder yet. Joining draws an encrypted starting rating only you can read; ranked matches move it
            under FHE and only your tier goes public.
          </p>
          <div className={s.actions}>
            <Button size="sm" variant="primary" loading={busy === 'join'} disabled={busy !== null} onClick={() => void join()} data-testid="zama-rating-join">
              Join the private ladder
            </Button>
          </div>
        </>
      ) : (
        <>
          <div className={s.balance}>
            <Icon name="lock" size={20} />
            <span className={s.amount} data-testid="zama-rating-value">
              {revealed === null ? <span className={s.sealed}>••••</span> : revealed.toString()}
            </span>
            {record ? <span className={s.unit}>{tierLabel(record.tier)} (public)</span> : null}
          </div>
          <p className={s.note}>
            Encrypted on chain. Only <span className={s.mono}>{shortAddress(conn.address)}</span> and anyone you share it with can decrypt it.
          </p>
          <WhoCanSee topic="ladder" />
          <div className={s.actions}>
            {revealed === null ? (
              <Button size="sm" icon="lock" loading={busy === 'reveal'} disabled={!joined || busy !== null} onClick={() => void reveal()} data-testid="zama-rating-reveal">
                Reveal
              </Button>
            ) : (
              <Button size="sm" onClick={() => setRevealed(null)} data-testid="zama-rating-hide">
                Hide
              </Button>
            )}
            <ShareValue value={joined && handle ? { kind: 'rating', owner: conn.address, handle, contract: address } : null} {...(aclApi ? { api: aclApi } : {})} />
          </div>
        </>
      )}
      {error ? (
        <p className={s.error} role="alert" data-testid="zama-rating-error">
          {error}
        </p>
      ) : null}
    </section>
  );
}
