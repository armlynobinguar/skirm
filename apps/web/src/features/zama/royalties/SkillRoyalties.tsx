'use client';
// "Royalties 🔒" for skill writers (NEXT_PUBLIC_ZAMA_ENABLED, SkillRoyalties deployed): in My skills
// (all of the writer's royalties) and in the skill editor (plus what this version earned).
//
// Public: how many times the writer earned and claimed. Private: "Reveal" user-decrypts the accrued
// and claimed amounts in this tab, and "Claim royalties" moves the accrued balance to the wallet by
// confidential transfer. Royalties go to the address linked to the account (PUT /zama/evm-link), so
// the card reads whichever wallet is connected.
import { Button } from '@skirm/ui';
import { useRef, useState } from 'react';
import { formatUnits6 } from '@/lib/zama/fhe';
import { getFhevmInstance } from '@/lib/zama/relayer';
import { connectEvmWallet, type EvmConnection } from '@/lib/zama/wallet';
import { errorMessage } from '@/features/zama/credits/CSkirmBalance';
import { SealBadge, WhoCanSee } from '@/features/zama/privacy/WhoCanSee';
import { revealRoyalties, royaltiesAddress, royaltiesApi, skillRef, type Royalties, type RoyaltiesApi, type WriterRecord } from './royalties';
import s from './royalties.module.css';

export interface SkillRoyaltiesProps {
  /** The skill version shown in the editor (adds what it earned); absent in My skills. */
  skill?: { id: string; version: number };
  /** Tests: the chain (default: SkillRoyalties through the connected wallet). */
  api?: (conn: EvmConnection, contract: string) => RoyaltiesApi;
}

type Busy = 'reveal' | 'claim' | null;

export function SkillRoyalties({ skill, api: injected }: SkillRoyaltiesProps) {
  const contract = royaltiesAddress();
  const [record, setRecord] = useState<WriterRecord | null>(null);
  const [amounts, setAmounts] = useState<Royalties | null>(null);
  const [claimed, setClaimed] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const session = useRef<{ conn: EvmConnection; api: RoyaltiesApi } | null>(null);
  if (!contract) return null;

  const open = async () => {
    if (session.current) return session.current;
    const conn = await connectEvmWallet();
    const api = injected ? injected(conn, contract) : royaltiesApi(conn.signer, contract);
    session.current = { conn, api };
    return session.current;
  };

  const reveal = async () => {
    setBusy('reveal');
    setError(null);
    try {
      const { conn, api } = await open();
      const [w, h] = await Promise.all([api.writer(conn.address), api.handles(conn.address, skill ? skillRef(skill.id, skill.version) : undefined)]);
      setRecord(w);
      const instance = await getFhevmInstance(conn.eip1193);
      setAmounts(await revealRoyalties(instance, conn.signer, contract, h));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const claim = async () => {
    setBusy('claim');
    setError(null);
    try {
      const { conn, api } = await open();
      const w = await api.writer(conn.address);
      setRecord(w);
      if (w.accruals === 0) {
        setError('Nothing to claim yet: your skills have not earned a royalty on this wallet.');
        return;
      }
      await api.claim();
      setClaimed(true);
      // The revealed amounts are stale now: reveal again to see them.
      setAmounts(null);
      setRecord(await api.writer(conn.address));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={`sk-panel ${s.card}`} data-testid="zama-royalties">
      <span className="sk-kick">Royalties 🔒 · Sepolia</span>
      <p className={s.muted}>
        {skill ? 'When this skill helps its holder win a ranked match, you earn cSKIRM.' : 'When a skill you wrote helps its holder win a ranked match, you earn cSKIRM.'}{' '}
        Paid to your linked wallet; the amounts stay encrypted.
      </p>
      {record ? (
        <p className={s.muted} data-testid="zama-royalties-record">
          Earned {record.accruals} time{record.accruals === 1 ? '' : 's'} · claimed {record.claims} time{record.claims === 1 ? '' : 's'}
        </p>
      ) : null}
      {amounts ? (
        <div data-testid="zama-royalties-amounts">
          <p className={s.amounts}>
            <SealBadge state="sealed">Accrued {formatUnits6(amounts.accrued)} cSKIRM</SealBadge>
          </p>
          <p className={s.amounts}>
            <SealBadge state="sealed">Claimed {formatUnits6(amounts.claimed)} cSKIRM</SealBadge>
          </p>
          {amounts.earned !== null ? (
            <p className={s.muted} data-testid="zama-royalties-earned">
              This version earned {formatUnits6(amounts.earned)} cSKIRM in all
            </p>
          ) : null}
        </div>
      ) : null}
      {claimed ? (
        <p className={s.ok} data-testid="zama-royalties-claimed">
          ✓ Claimed: sent to your wallet by confidential transfer
        </p>
      ) : null}
      <div className={s.actions}>
        <Button variant="secondary" size="sm" onClick={() => void reveal()} disabled={busy !== null} data-testid="zama-royalties-reveal">
          {busy === 'reveal' ? 'Revealing…' : 'Royalties 🔒 · Reveal'}
        </Button>
        <Button variant="primary" size="sm" onClick={() => void claim()} disabled={busy !== null} data-testid="zama-royalties-claim">
          {busy === 'claim' ? 'Claiming…' : 'Claim royalties'}
        </Button>
      </div>
      <WhoCanSee topic="royalties" />
      {error ? (
        <p className={s.error} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
