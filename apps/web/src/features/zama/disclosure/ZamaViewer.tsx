'use client';
// /zama/viewer: where a shared value is opened. The link names the value (kind, holder, ciphertext
// handle, contract); the ACL decides who can read it. The recipient connects the wallet it was
// shared with, signs a user-decrypt request and sees the value, decrypted in this tab. Any other
// wallet sees "Not shared with this wallet": the link holds no secret.
import { Button, Icon } from '@skirm/ui';
import { useEffect, useRef, useState } from 'react';
import { zamaConfig } from '@/lib/zama/config';
import { userDecryptUint, type Hex } from '@/lib/zama/fhe';
import { getFhevmInstance } from '@/lib/zama/relayer';
import { connectEvmWallet, restoreEvmWallet, type EvmConnection } from '@/lib/zama/wallet';
import { errorMessage } from '@/features/zama/credits/CSkirmBalance';
import { readOnlyRunner } from '@/features/zama/randomness/randomness';
import { aclApi, DISCLOSURE, readCurrentHandle, type AclApi, type ShareLink } from './disclosure';
import s from './disclosure.module.css';
import { useHideOnLock } from '@/features/zama/privacy/RevealSession';

export interface ZamaViewerProps {
  link: ShareLink | null;
  /** Tests: the ACL reads (default: the Zama ACL over the public Sepolia RPC). */
  api?: AclApi;
  /** Tests: the holder's current handle (default: read from the value's contract). */
  currentHandle?: () => Promise<Hex>;
}

type Access = 'checking' | 'shared' | 'not_shared';

const same = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

export function ZamaViewer({ link, api: injected, currentHandle }: ZamaViewerProps) {
  const reader = useRef<AclApi | null>(null);
  if (!reader.current) reader.current = injected ?? aclApi(readOnlyRunner());
  const [conn, setConn] = useState<EvmConnection | null>(null);
  const [access, setAccess] = useState<Access | null>(null);
  const [current, setCurrent] = useState<boolean | null>(null);
  const [value, setValue] = useState<bigint | null>(null);
  // Lock (or an account / chain switch) hides the decrypted value again.
  useHideOnLock(() => setValue(null));
  const [busy, setBusy] = useState<null | 'connect' | 'decrypt'>(null);
  const [error, setError] = useState<string | null>(null);

  // The already-authorised wallet, without a prompt; follow account and chain changes.
  useEffect(() => {
    let alive = true;
    const load = () =>
      restoreEvmWallet()
        .then((c) => {
          if (!alive) return;
          setValue(null);
          setConn(c);
        })
        .catch(() => undefined);
    void load();
    const eth = (window as unknown as { ethereum?: EvmConnection['eip1193'] }).ethereum;
    eth?.on?.('accountsChanged', load);
    eth?.on?.('chainChanged', load);
    return () => {
      alive = false;
      eth?.removeListener?.('accountsChanged', load);
      eth?.removeListener?.('chainChanged', load);
    };
  }, []);

  // Is the shared handle still the holder's current value? (Copy only: the grant is per handle.)
  useEffect(() => {
    if (!link) return;
    let alive = true;
    const read = currentHandle ?? (() => readCurrentHandle(readOnlyRunner(), link));
    void read()
      .then((h) => alive && setCurrent(same(h, link.handle)))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [link, currentHandle]);

  const onSepolia = conn?.chainId === zamaConfig.chainId;

  // Ask the ACL whether this wallet may read the handle.
  useEffect(() => {
    if (!link || !conn || !onSepolia) {
      setAccess(null);
      return;
    }
    let alive = true;
    setAccess('checking');
    reader
      .current!.canRead(link.handle, conn.address)
      .then((ok) => alive && setAccess(ok ? 'shared' : 'not_shared'))
      .catch((e: unknown) => {
        if (!alive) return;
        setAccess(null);
        setError(errorMessage(e));
      });
    return () => {
      alive = false;
    };
  }, [link, conn, onSepolia]);

  if (!link) {
    return (
      <section className={s.card} data-testid="zama-viewer">
        <h1 className={s.h1}>Shared value</h1>
        <p className={s.note} data-testid="zama-viewer-invalid">
          This share link is incomplete. Ask for the link again: it comes from “Share 🔒” next to a rating, a balance or a bid.
        </p>
      </section>
    );
  }

  const copy = DISCLOSURE[link.kind];
  const own = same(conn?.address, link.owner);

  const connect = async () => {
    setBusy('connect');
    setError(null);
    try {
      setConn(await connectEvmWallet());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const decrypt = async () => {
    if (!conn) return;
    setBusy('decrypt');
    setError(null);
    try {
      const instance = await getFhevmInstance(conn.eip1193);
      setValue(await userDecryptUint(instance, conn.signer, { handle: link.handle, contractAddress: link.contract }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className={s.card} aria-labelledby="zama-viewer-title" data-testid="zama-viewer">
      <h1 id="zama-viewer-title" className={s.h1}>
        🔒 A shared {copy.label}
      </h1>
      <dl className={s.facts}>
        <dt>Shared by</dt>
        <dd>{link.owner}</dd>
        {link.viewer ? (
          <>
            <dt>With</dt>
            <dd>{link.viewer}</dd>
          </>
        ) : null}
        {link.kind === 'bid' && link.auctionId !== undefined ? (
          <>
            <dt>Auction</dt>
            <dd>#{link.auctionId.toString()}</dd>
          </>
        ) : null}
        <dt>Contract</dt>
        <dd>{link.contract}</dd>
      </dl>
      <p className={s.note} data-testid="zama-viewer-scope">
        {current === false
          ? `This is the ${copy.label} at the time it was shared. It has changed since, and the new one was not shared.`
          : `The ${copy.label} as it was when it was shared. A later one stays private unless it is shared again.`}
      </p>

      {!conn ? (
        <>
          <p className={s.note}>Connect the wallet this was shared with to decrypt it.</p>
          <div className={s.actions}>
            <Button size="sm" icon="wallet" loading={busy === 'connect'} onClick={() => void connect()} data-testid="zama-viewer-connect">
              Connect EVM wallet
            </Button>
          </div>
        </>
      ) : !onSepolia ? (
        <>
          <p className={s.note}>Your wallet is on another network.</p>
          <div className={s.actions}>
            <Button size="sm" icon="wallet" loading={busy === 'connect'} onClick={() => void connect()} data-testid="zama-viewer-switch">
              Switch to Sepolia
            </Button>
          </div>
        </>
      ) : access === 'not_shared' ? (
        <>
          <p className={s.denied} data-testid="zama-viewer-denied">
            Not shared with this wallet
          </p>
          <p className={s.note}>
            {link.viewer && !same(link.viewer, conn.address)
              ? `It was shared with ${link.viewer}. Switch to that wallet to decrypt it.`
              : `The holder has not given ${conn.address} access to this value.`}
          </p>
        </>
      ) : access === 'shared' ? (
        <>
          <div className={s.value}>
            <Icon name="lock" size={20} />
            <span data-testid="zama-viewer-value">{value === null ? <span className={s.sealed}>••••••</span> : copy.format(value)}</span>
          </div>
          <p className={s.note}>
            {own
              ? 'This is your own value.'
              : `Shared with ${conn.address}. Decrypting asks your wallet to sign a request; the value is decrypted in this tab only.`}
          </p>
          {value === null ? (
            <div className={s.actions}>
              <Button size="sm" icon="lock" loading={busy === 'decrypt'} disabled={busy !== null} onClick={() => void decrypt()} data-testid="zama-viewer-decrypt">
                Decrypt
              </Button>
            </div>
          ) : null}
        </>
      ) : (
        <p className={s.note}>Checking the ACL on Sepolia…</p>
      )}

      {error ? (
        <p className={s.error} role="alert" data-testid="zama-viewer-error">
          {error}
        </p>
      ) : null}
    </section>
  );
}
