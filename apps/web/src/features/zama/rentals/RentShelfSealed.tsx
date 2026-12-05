'use client';
// Rented agents on the crew screen in cSKIRM mode (NEXT_PUBLIC_ZAMA_ENABLED, NEAR off). The passes
// row is the same as with NEAR (RentedPasses); the offers row lists other players' agents whose
// prices are sealed on AgentRentals. "Rent 🔒 for one match" takes an amount, encrypts it in this
// tab and pays it: the contract checks it covers the sealed price under FHE, pays the owner and sends
// the change back (everything, if it falls short). Then the one public bit is confirmed with its KMS
// proof and the api records the pass from the `Rented` event. Neither number ever goes public.
//
// A confirmed rental the api has not recorded yet (dropped request) is kept here and in
// localStorage and re-sent before anything is paid again, so a retry never pays twice.
import { Button } from '@skirm/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useToast } from '@/components/toast/ToastProvider';
import { ApiError } from '@/lib/api/errors';
import { qk } from '@/lib/api/queries';
import type { RentalPass } from '@/lib/api/types';
import type { SealedRentalOffer } from '@/lib/api/zamaTypes';
import { useApi } from '@/lib/services';
import { zamaConfig } from '@/lib/zama/config';
import { encryptU64 } from '@/lib/zama/fhe';
import { getFhevmInstance } from '@/lib/zama/relayer';
import { errorMessage } from '@/features/zama/credits/CSkirmBalance';
import { SealBadge, WhoCanSee } from '@/features/zama/privacy/WhoCanSee';
import { approveOperator, parseCskirm } from '@/features/zama/stakes/stakes';
import { RentedPasses } from '@/features/play/RentShelf';
import styles from '@/features/play/play.module.css';
import { connectAndLink } from './linkWallet';
import { rentAndConfirm, rentalsApi, requireRentalsAddress, type RentalsApi } from './rentals';
import s from './rentals.module.css';

/** Query key of the sealed offers list. */
export const sealedRentalsKey = ['zama', 'rentals'] as const;

/** Tries and wait when the api has not seen the confirm transaction yet (`tx_pending`). */
const CLAIM_TRIES = 5;
const CLAIM_WAIT_MS = 2_000;

const PENDING_KEY = 'skirm:rent:sealed:pending';
function loadPending(): string | null {
  try {
    return localStorage.getItem(PENDING_KEY);
  } catch {
    return null;
  }
}
function savePending(tx: string | null): void {
  try {
    if (tx) localStorage.setItem(PENDING_KEY, tx);
    else localStorage.removeItem(PENDING_KEY);
  } catch {
    // Storage off (private window): the in-memory copy still covers retries on this page.
  }
}

export interface RentShelfSealedProps {
  passes: readonly RentalPass[];
  picked: readonly string[];
  onToggle: (id: string) => void;
  disabled?: boolean;
  /** Tests: the chain (default: AgentRentals signed by the connected wallet). */
  api?: RentalsApi;
  /** Tests: no wait between claim retries. */
  claimWaitMs?: number;
}

export function RentShelfSealed({ passes, picked, onToggle, disabled, api: injected, claimWaitMs = CLAIM_WAIT_MS }: RentShelfSealedProps) {
  const client = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const offers = useQuery({ queryKey: sealedRentalsKey, queryFn: () => client.sealedRentalOffers(), retry: false });
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<string | null | undefined>(undefined);
  if (pending.current === undefined && typeof window !== 'undefined') pending.current = loadPending();
  const remember = (tx: string | null) => {
    pending.current = tx;
    savePending(tx);
  };

  /** Hands a confirm transaction to the api, waiting while its RPC catches up. */
  const claim = async (tx: string) => {
    for (let i = 1; ; i++) {
      try {
        const r = await client.claimSealedRental(tx);
        remember(null);
        return r;
      } catch (err) {
        if (err instanceof ApiError && err.code === 'tx_pending' && i < CLAIM_TRIES) {
          await new Promise((res) => setTimeout(res, claimWaitMs));
          continue;
        }
        // A refusal that will not change on a retry: forget the transaction.
        if (err instanceof ApiError && (err.status === 409 || err.status === 422)) remember(null);
        throw err;
      }
    }
  };

  const rent = async (o: SealedRentalOffer) => {
    setBusy(o.offerId);
    setError(null);
    try {
      // A rental confirmed earlier but not recorded: record it first, pay nothing.
      if (pending.current) {
        setStep('Recording your earlier rental…');
        await claim(pending.current);
        await qc.invalidateQueries({ queryKey: qk.myRentals });
        toast.show({ tone: 'good', title: 'Your earlier rental is recorded', message: 'Pick it under Rented to field it.' });
        return;
      }
      const amount = parseCskirm(amounts[o.offerId] ?? '');
      if (amount === null || amount === 0n) throw new Error('Enter what you will pay in cSKIRM, e.g. 25.');
      const contract = requireRentalsAddress();
      const credits = zamaConfig.contracts.credits;
      if (!credits) throw new Error('cSKIRM is not deployed yet.');
      setStep('Connecting your wallet…');
      const me = await client.me();
      const conn = await connectAndLink(client, me.account.id);
      const api = injected ?? rentalsApi(conn.signer, contract);
      // One-time: AgentRentals may pull cSKIRM, but only on a rental this wallet signs.
      await approveOperator(conn.signer, credits, conn.me, contract);
      setStep('Encrypting your amount…');
      const instance = await getFhevmInstance(conn.eip1193);
      const enc = await encryptU64(instance, contract, conn.me, amount);
      setStep('Paying on Sepolia…');
      const out = await rentAndConfirm(api, instance, BigInt(o.chainOfferId), enc);
      if (!out.ok) {
        toast.show({ tone: 'critical', title: 'Below the sealed price', message: 'Your payment was refunded in full. Offer more to rent this agent.' });
        return;
      }
      remember(out.confirmTx);
      setStep('Recording your pass…');
      await claim(out.confirmTx);
      setAmounts((a) => ({ ...a, [o.offerId]: '' }));
      await qc.invalidateQueries({ queryKey: qk.myRentals });
      toast.show({ tone: 'good', title: `${o.name} is yours for one match`, message: 'Pick it under Rented to field it. Any change came back to you.' });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
      setStep(null);
    }
  };

  const list = offers.data?.offers ?? [];
  return (
    <section className={styles.rentShelf} aria-label="Rented agents" data-testid="s04-rent">
      <RentedPasses passes={passes} picked={picked} onToggle={onToggle} {...(disabled !== undefined ? { disabled } : {})} />
      {offers.isError ? (
        <p className="sk-muted" role="alert" data-testid="s04-rent-error">
          Could not load agents to rent.{' '}
          <Button size="sm" variant="secondary" onClick={() => void offers.refetch()}>
            Retry
          </Button>
        </p>
      ) : null}
      {list.length ? (
        <>
          <span className="sk-kick">
            Rent an agent · cSKIRM · <SealBadge state="sealed">prices sealed</SealBadge>
          </span>
          <ul className={styles.rentList}>
            {list.slice(0, 6).map((o) => (
              <li key={o.offerId} data-testid={`s04-offer-${o.offerId}`}>
                <span>
                  <b>{o.name}</b> · {o.role} · vision {o.vision} · comms {o.comms}
                  <small> from {o.ownerHandle}</small>
                </span>
                <span className={s.actions}>
                  <input
                    className={s.amount}
                    inputMode="decimal"
                    placeholder="cSKIRM"
                    value={amounts[o.offerId] ?? ''}
                    onChange={(ev) => setAmounts((a) => ({ ...a, [o.offerId]: ev.target.value }))}
                    aria-label={`What you will pay for ${o.name}, in cSKIRM (sealed)`}
                    data-testid={`s04-rent-amount-${o.offerId}`}
                  />
                  <Button size="sm" variant="secondary" disabled={disabled || busy !== null} onClick={() => void rent(o)} data-testid={`s04-rent-${o.offerId}`}>
                    {busy === o.offerId && step ? step : 'Rent 🔒 for one match'}
                  </Button>
                </span>
              </li>
            ))}
          </ul>
          <p className="sk-muted">
            Each price is sealed: only its owner can read it. Your amount is encrypted too. If it covers the price, you get the agent for one match and the
            change back; if not, everything comes back.
          </p>
          <WhoCanSee topic="rental" />
        </>
      ) : null}
      {error ? (
        <p className={s.error} role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
