'use client';
// "Rent out" tile on the agent editor in cSKIRM mode (NEXT_PUBLIC_ZAMA_ENABLED, NEAR off): the owner
// sets a price per match that is encrypted in this tab and stays sealed on AgentRentals. Nobody but
// the owner can read it, renters included: they offer an amount and the contract checks it under FHE.
// Steps, each one wallet prompt at most: link the wallet (once), post the offer, then the api lists it.
// Stopping withdraws it on chain, then ends it on the api.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type CSSProperties } from 'react';
import { useToast } from '@/components/toast/ToastProvider';
import { qk } from '@/lib/api/queries';
import { useApi } from '@/lib/services';
import { encryptU64 } from '@/lib/zama/fhe';
import { getFhevmInstance } from '@/lib/zama/relayer';
import { errorMessage } from '@/features/zama/credits/CSkirmBalance';
import { SealBadge, WhoCanSee } from '@/features/zama/privacy/WhoCanSee';
import { parseCskirm } from '@/features/zama/stakes/stakes';
import e from '@/features/agents/agentEditor.module.css';
import { connectAndLink } from './linkWallet';
import { rentalAgentRef, rentalsApi, requireRentalsAddress, type RentalsApi } from './rentals';
import s from './rentals.module.css';

export interface RentOutSealedProps {
  agentId: string;
  agentName: string;
  /** Tests: the chain (default: AgentRentals signed by the connected wallet). */
  api?: RentalsApi;
}

export function RentOutSealed({ agentId, agentName, api: injected }: RentOutSealedProps) {
  const client = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const mine = useQuery({ queryKey: qk.myRentals, queryFn: () => client.myRentals(), retry: false });
  const offer = mine.data?.offers.find((o) => o.agentId === agentId && o.active && o.chainOfferId) ?? null;
  const [price, setPrice] = useState('');
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const amount = price.trim() ? parseCskirm(price) : null;
  const valid = amount !== null && amount > 0n;

  /** Connects and links the wallet, then runs `fn` with AgentRentals signed by it. */
  const run = async (fn: (ctx: { api: RentalsApi; me: string; conn: Awaited<ReturnType<typeof connectAndLink>> }) => Promise<string>) => {
    setError(null);
    try {
      const contract = requireRentalsAddress();
      setStep('Connecting your wallet…');
      const me = await client.me();
      const conn = await connectAndLink(client, me.account.id);
      const title = await fn({ api: injected ?? rentalsApi(conn.signer, contract), me: conn.me, conn });
      await qc.invalidateQueries({ queryKey: qk.myRentals });
      setPrice('');
      toast.show({ tone: 'good', title });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setStep(null);
    }
  };

  const post = () =>
    run(async ({ api, me, conn }) => {
      // A new price replaces the old offer: withdraw it first, so it cannot still be rented.
      if (offer?.chainOfferId) {
        setStep('Withdrawing the old offer…');
        await api.withdrawOffer(BigInt(offer.chainOfferId));
      }
      setStep('Encrypting the price…');
      const instance = await getFhevmInstance(conn.eip1193);
      const enc = await encryptU64(instance, requireRentalsAddress(), me, amount!);
      setStep('Posting the offer on Sepolia…');
      const { txHash } = await api.postOffer(rentalAgentRef(agentId), enc);
      setStep('Listing it…');
      await client.registerSealedRentalOffer({ agentId, txHash });
      return `${agentName} is offered for rent at a sealed price.`;
    });

  const stop = () =>
    run(async ({ api }) => {
      setStep('Withdrawing the offer…');
      await api.withdrawOffer(BigInt(offer!.chainOfferId!));
      await client.setRentalOffer(agentId, null);
      return `${agentName} is no longer for rent.`;
    });

  return (
    <section className={e.tierBox} aria-label="Rent out" data-rise style={{ '--rise-i': 4 } as CSSProperties} data-testid="agent-rent-out">
      <div className={e.tierHead}>
        <span className={e.code}>Rent out · per match · cSKIRM</span>
        <b data-testid="agent-rent-state">{offer ? <SealBadge state="sealed">Price sealed</SealBadge> : 'Not offered'}</b>
      </div>
      <div className={e.row}>
        <input
          className={e.rentInput}
          inputMode="decimal"
          placeholder={offer ? 'New price in cSKIRM' : 'Price in cSKIRM, e.g. 25'}
          value={price}
          onChange={(ev) => setPrice(ev.target.value)}
          aria-label={`Sealed rental price per match for ${agentName}, in cSKIRM`}
          data-testid="agent-rent-price"
        />
        <button type="button" className={`${e.btn} ${e.primary}`} disabled={!valid || step !== null} onClick={() => void post()} data-testid="agent-rent-offer">
          {step ?? (offer ? 'Reprice 🔒' : 'Offer for rent 🔒')}
        </button>
        {offer ? (
          <button type="button" className={e.btn} disabled={step !== null} onClick={() => void stop()} data-testid="agent-rent-stop">
            Stop
          </button>
        ) : null}
      </div>
      <span className={e.sub} data-testid="agent-rent-note">
        Your price is encrypted before it leaves this tab: only you can read it. Renters offer an amount; the contract checks it covers your price, pays you
        and refunds their change. The agent plays with your skills, which they never see.
      </span>
      <WhoCanSee topic="rental" />
      {error ? (
        <p className={s.error} role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
