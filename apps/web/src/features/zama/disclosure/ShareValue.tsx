'use client';
// "Share 🔒": show one confidential value (a rating, a balance, a bid) to one address.
//
// Enter or paste the address, read the warning, confirm: the holder's wallet sends
// ACL.allow(handle, viewer) (see disclosure.ts), then the panel shows a /zama/viewer link for the
// recipient, who connects that wallet and decrypts the value. Nobody else can.
import { Button, TextField } from '@skirm/ui';
import { useState } from 'react';
import { connectEvmWallet } from '@/lib/zama/wallet';
import { errorMessage } from '@/features/zama/credits/CSkirmBalance';
import { explorerUrl } from '@/features/zama/randomness/randomness';
import { aclApi, checkViewer, DISCLOSURE, shareLink, shareWarning, type AclApi, type SharedValue } from './disclosure';
import s from './disclosure.module.css';

export interface ShareValueProps {
  /** The value to share; null while its handle is unknown or zero (nothing to share). */
  value: SharedValue | null;
  /** Tests: the ACL (default: the Zama ACL through the connected wallet). */
  api?: AclApi;
}

type Step = 'closed' | 'address' | 'confirm' | 'done';

export function ShareValue({ value, api: injected }: ShareValueProps) {
  const [step, setStep] = useState<Step>('closed');
  const [input, setInput] = useState('');
  const [viewer, setViewer] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tx, setTx] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const label = value ? DISCLOSURE[value.kind].label : '';
  const check = value && input ? checkViewer(input, value.owner) : null;

  const reset = () => {
    setStep('closed');
    setInput('');
    setViewer(null);
    setError(null);
    setTx(null);
    setLink(null);
    setCopied(false);
  };

  const next = () => {
    if (!check?.ok) return;
    setViewer(check.address);
    setError(null);
    setStep('confirm');
  };

  const send = async () => {
    if (!value || !viewer) return;
    setBusy(true);
    setError(null);
    try {
      const conn = await connectEvmWallet();
      if (conn.address.toLowerCase() !== value.owner.toLowerCase()) {
        throw new Error(`Switch your wallet to ${value.owner}: only the wallet that holds this ${label} can share it.`);
      }
      const acl = injected ?? aclApi(conn.signer);
      // Already shared with this address (an earlier share of the same value): no second transaction.
      if (!(await acl.canRead(value.handle, viewer))) setTx(await acl.grant(value.handle, viewer));
      setLink(shareLink(value, viewer, typeof window === 'undefined' ? '' : window.location.origin));
      setStep('done');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const copy = () => {
    if (!link) return;
    void navigator.clipboard?.writeText(link).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };

  if (step === 'closed') {
    return (
      <Button size="sm" variant="secondary" disabled={!value} onClick={() => setStep('address')} data-testid="zama-share-open">
        Share 🔒
      </Button>
    );
  }

  const txLink = tx ? explorerUrl(tx as `0x${string}`) : null;

  return (
    <div className={s.panel} data-testid="zama-share">
      <p className={s.title}>Share your {label} with one address</p>
      {step === 'address' ? (
        <>
          <TextField
            label="Their wallet address"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            mono
            placeholder="0x…"
            autoComplete="off"
            spellCheck={false}
            {...(check && !check.ok ? { error: check.error } : {})}
            data-testid="zama-share-address"
          />
          <p className={s.note}>Only that wallet will be able to decrypt it. Everyone else, skirm included, still sees 🔒.</p>
          <div className={s.actions}>
            <Button size="sm" variant="primary" disabled={!check?.ok} onClick={next} data-testid="zama-share-next">
              Next
            </Button>
            <Button size="sm" onClick={reset}>
              Cancel
            </Button>
          </div>
        </>
      ) : null}

      {step === 'confirm' && value && viewer ? (
        <>
          <p className={s.warning} data-testid="zama-share-warning">
            ⚠ {shareWarning(value.kind, viewer)}
          </p>
          <div className={s.actions}>
            <Button size="sm" variant="primary" loading={busy} disabled={busy} onClick={() => void send()} data-testid="zama-share-confirm">
              Share this {label}
            </Button>
            <Button size="sm" disabled={busy} onClick={() => setStep('address')}>
              Back
            </Button>
          </div>
        </>
      ) : null}

      {step === 'done' && link && viewer ? (
        <>
          <p className={s.note} data-testid="zama-share-done">
            {tx ? 'Shared.' : 'Already shared with this address: no new transaction needed.'} Send this link to{' '}
            <span className={s.mono}>{viewer}</span>. It opens the value only in that wallet.
          </p>
          <div className={s.linkRow}>
            <input className={s.link} readOnly value={link} aria-label="Share link" data-testid="zama-share-link" onFocus={(e) => e.currentTarget.select()} />
            <Button size="sm" onClick={copy} data-testid="zama-share-copy">
              {copied ? 'Copied' : 'Copy link'}
            </Button>
          </div>
          <p className={s.note}>The link itself holds no secret: anyone else who opens it sees “Not shared with this wallet”.</p>
          <div className={s.actions}>
            {txLink ? (
              <a className={s.tx} href={txLink} target="_blank" rel="noreferrer">
                Transaction ↗
              </a>
            ) : null}
            <Button size="sm" onClick={reset} data-testid="zama-share-close">
              Done
            </Button>
          </div>
        </>
      ) : null}

      {error ? (
        <p className={s.error} role="alert" data-testid="zama-share-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}
