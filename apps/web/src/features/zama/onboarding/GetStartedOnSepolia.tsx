'use client';
// "Get started on Sepolia": a guided first visit (NEXT_PUBLIC_ZAMA_ENABLED). Every confidential
// action needs an EVM wallet on Sepolia, a little Sepolia ETH for gas, then cSKIRM. The card walks
// through them in order:
//   1. Connect a wallet and switch it to Sepolia.
//   2. Link the address to the account (one signed message, like the sealed auctions' link).
//   3. Get test ETH: skirm's drip (POST /zama/drip, once a day) or the public faucet.
//   4. Claim test cSKIRM from the token's own faucet (the credits widget's claimFaucet).
// Each step's state is read live from the chain (ETH balance, cSKIRM handle) and the account (linked
// address), re-read every few seconds while the card is open and after every action. Signed out
// (the landing page), steps 1, 3 (public faucet) and 4 still work; linking and the drip need sign-in.
import { evmLinkMessage } from '@skirm/shared';
import { Button, Icon } from '@skirm/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { isApiError } from '@/lib/api/errors';
import { useMe } from '@/lib/api/queries';
import { useSession } from '@/lib/auth/session';
import { routes } from '@/lib/routes';
import { useApi } from '@/lib/services';
import { zamaConfig } from '@/lib/zama/config';
import type { Handle } from '@/lib/zama/fhe';
import { connectEvmWallet, restoreEvmWallet, type EvmConnection } from '@/lib/zama/wallet';
import { errorMessage } from '@/features/zama/credits/CSkirmBalance';
import { claimFaucet, formatWait, readBalanceHandle, readFaucet, shortAddress, type FaucetStatus } from '@/features/zama/credits/credits';
import {
  ONBOARDING_POLL_MS,
  PUBLIC_FAUCET_URL,
  STEP_ORDER,
  checklist,
  formatEth,
  readEthBalance,
  waitUntil,
  type StepId,
  type StepState,
} from './onboarding';
import s from './onboarding.module.css';

type Busy = null | 'connect' | 'link' | 'drip' | 'claim';

export interface GetStartedOnSepoliaProps {
  /** Hide the card once every step is done (the Credits page); the landing page keeps it. */
  hideWhenDone?: boolean;
}

const TITLES: Record<StepId, string> = {
  wallet: 'Connect a wallet on Sepolia',
  link: 'Link the address to your account',
  eth: 'Get test ETH for gas',
  cskirm: 'Claim test cSKIRM',
};

/** What a drip attempt said, shown under the step. */
function dripNote(e: unknown, nowMs: number): string {
  if (isApiError(e)) {
    if (e.code === 'drip_cooldown') {
      const wait = typeof e.details?.retryAt === 'string' ? waitUntil(e.details.retryAt, nowMs) : null;
      return wait ? `You had today's drip. Next one in ${wait}, or use the public faucet.` : "You had today's drip. Use the public faucet.";
    }
    if (e.code === 'drip_daily_cap' || e.code === 'drip_empty') return 'The drip is out for today. Use the public faucet below.';
    if (e.code === 'drip_disabled') return 'The drip is off on this server. Use the public faucet below.';
    if (e.code === 'evm_link_required') return 'Link your address first.';
  }
  return errorMessage(e);
}

export function GetStartedOnSepolia({ hideWhenDone = false }: GetStartedOnSepoliaProps) {
  const api = useApi();
  const qc = useQueryClient();
  const { status } = useSession();
  const signedIn = status === 'signedIn';
  const me = useMe();
  const accountId = me.data?.account.id ?? null;

  const [conn, setConn] = useState<EvmConnection | null>(null);
  const [restored, setRestored] = useState(false);
  const [ethWei, setEthWei] = useState<bigint | null>(null);
  const [handle, setHandle] = useState<Handle | null>(null);
  const [faucet, setFaucet] = useState<FaucetStatus | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<{ step: StepId; message: string } | null>(null);
  const [dripTx, setDripTx] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const onSepolia = conn?.chainId === zamaConfig.chainId;
  const creditsDeployed = zamaConfig.contracts.credits !== null;

  const link = useQuery({
    queryKey: ['zama', 'evm-link'],
    queryFn: () => api.evmLink(),
    enabled: signedIn,
    staleTime: 30_000,
  });
  const drip = useQuery({
    queryKey: ['zama', 'drip'],
    queryFn: () => api.zamaDripStatus(),
    enabled: signedIn,
    staleTime: 30_000,
  });

  /** Re-reads the wallet's ETH and cSKIRM state from the chain. */
  const refresh = useCallback(
    async (c: EvmConnection) => {
      if (c.chainId !== zamaConfig.chainId) return;
      const [eth, h, f] = await Promise.all([
        readEthBalance(c.provider, c.address),
        creditsDeployed ? readBalanceHandle(c.provider, c.address) : Promise.resolve(null),
        creditsDeployed ? readFaucet(c.provider, c.address) : Promise.resolve(null),
      ]);
      setEthWei(eth);
      setHandle(h);
      setFaucet(f);
    },
    [creditsDeployed],
  );

  // Pick up an already-authorised wallet without prompting, and follow account / chain changes.
  useEffect(() => {
    let alive = true;
    const load = () =>
      restoreEvmWallet()
        .then(async (c) => {
          if (!alive) return;
          setConn(c);
          setEthWei(null);
          setHandle(null);
          setFaucet(null);
          if (c) await refresh(c);
        })
        .catch(() => {})
        .finally(() => alive && setRestored(true));
    void load();
    const eth = (window as unknown as { ethereum?: EvmConnection['eip1193'] }).ethereum;
    eth?.on?.('accountsChanged', load);
    eth?.on?.('chainChanged', load);
    return () => {
      alive = false;
      eth?.removeListener?.('accountsChanged', load);
      eth?.removeListener?.('chainChanged', load);
    };
  }, [refresh]);

  const list = checklist({
    walletAddress: conn?.address ?? null,
    onSepolia,
    signedIn,
    linkedAddress: link.data?.address,
    ethWei,
    cskirmHandle: handle,
  });

  // Live state: re-read the chain while something is left to do (a drip lands in a block or two).
  useEffect(() => {
    if (!conn || !onSepolia || list.allDone) return;
    const id = setInterval(() => {
      setNow(Date.now());
      void refresh(conn).catch(() => {});
    }, ONBOARDING_POLL_MS);
    return () => clearInterval(id);
  }, [conn, onSepolia, list.allDone, refresh]);

  if (hideWhenDone && restored && list.allDone) return null;

  const run = async (kind: Exclude<Busy, null>, step: StepId, fn: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError({ step, message: kind === 'drip' ? dripNote(e, Date.now()) : errorMessage(e) });
    } finally {
      setBusy(null);
    }
  };

  const connect = () =>
    run('connect', 'wallet', async () => {
      const c = await connectEvmWallet();
      setConn(c);
      await refresh(c);
    });

  const linkAddress = () =>
    run('link', 'link', async () => {
      if (!conn || !accountId) return;
      const me = conn.address.toLowerCase();
      const signature = await conn.signer.signMessage(evmLinkMessage(accountId, me));
      await api.linkEvm({ address: me, signature });
      await qc.invalidateQueries({ queryKey: ['zama'] });
    });

  const getEth = () =>
    run('drip', 'eth', async () => {
      if (!conn) return;
      const res = await api.zamaDrip();
      if (res.status === 'sent') setDripTx(res.txHash);
      await qc.invalidateQueries({ queryKey: ['zama', 'drip'] });
      await refresh(conn);
    });

  const claim = () =>
    run('claim', 'cskirm', async () => {
      if (!conn) return;
      await claimFaucet(conn.signer);
      await refresh(conn);
    });

  const dripOn = drip.data?.enabled === true;
  const dripWait = drip.data?.enabled && drip.data.nextAt ? waitUntil(drip.data.nextAt, now) : null;
  const faucetWait = faucet ? formatWait(faucet.availableAt, Math.floor(now / 1000)) : null;
  const linkedHere = list.steps.link === 'done';

  const body: Record<StepId, ReactNode> = {
    wallet: conn ? (
      onSepolia ? (
        <p className={s.detail}>
          Connected as <span className={s.mono}>{shortAddress(conn.address)}</span> on Sepolia.
        </p>
      ) : (
        <div className={s.actions}>
          <p className={s.detail}>Your wallet is on another network.</p>
          <Button size="sm" icon="wallet" loading={busy === 'connect'} disabled={busy !== null} onClick={connect} data-testid="zama-onboarding-switch">
            Switch to Sepolia
          </Button>
        </div>
      )
    ) : (
      <div className={s.actions}>
        <Button size="sm" variant="primary" icon="wallet" loading={busy === 'connect'} disabled={busy !== null} onClick={connect} data-testid="zama-onboarding-connect">
          Connect EVM wallet
        </Button>
      </div>
    ),
    link: linkedHere ? (
      <p className={s.detail}>Linked: sealed auctions and the drip know this address is yours.</p>
    ) : !signedIn ? (
      <p className={s.detail}>
        <Link href={routes.signIn()} className="app-link-strong">
          Sign in
        </Link>{' '}
        to link it. Optional for the faucets below.
      </p>
    ) : list.steps.link === 'ready' ? (
      <div className={s.actions}>
        <p className={s.detail}>
          {link.data?.address ? `Your account is linked to ${shortAddress(link.data.address)}. ` : ''}One signature, no gas.
        </p>
        <Button size="sm" loading={busy === 'link'} disabled={busy !== null || !accountId} onClick={linkAddress} data-testid="zama-onboarding-link-button">
          Link {conn ? shortAddress(conn.address) : 'address'}
        </Button>
      </div>
    ) : null,
    eth:
      list.steps.eth === 'done' ? (
        <p className={s.detail} data-testid="zama-onboarding-eth-balance">
          {formatEth(ethWei ?? 0n)} Sepolia ETH, enough for gas.
        </p>
      ) : list.steps.eth === 'ready' ? (
        <div className={s.actions}>
          <p className={s.detail} data-testid="zama-onboarding-eth-balance">
            {ethWei === null ? 'Reading your balance…' : `${formatEth(ethWei)} Sepolia ETH. Every confidential action pays a little gas.`}
          </p>
          {signedIn && dripOn ? (
            <Button
              size="sm"
              variant="primary"
              loading={busy === 'drip'}
              disabled={busy !== null || !linkedHere || dripWait !== null}
              onClick={getEth}
              data-testid="zama-onboarding-drip"
            >
              {dripWait ? `Next drip in ${dripWait}` : `Get ${drip.data?.enabled ? formatEth(BigInt(drip.data.amountWei)) : ''} test ETH`}
            </Button>
          ) : null}
          <a href={PUBLIC_FAUCET_URL} target="_blank" rel="noreferrer" className="app-link-strong" data-testid="zama-onboarding-faucet-link">
            {signedIn && dripOn ? 'or the public Sepolia faucet' : 'Get Sepolia ETH from the public faucet'}
          </a>
          {dripTx ? (
            <p className={s.detail} data-testid="zama-onboarding-drip-sent">
              Sent.{' '}
              <a href={`${zamaConfig.explorerUrl}/tx/${dripTx}`} target="_blank" rel="noreferrer" className="app-link-strong">
                View the transaction
              </a>
              ; it lands in a block or two.
            </p>
          ) : null}
        </div>
      ) : null,
    cskirm: !creditsDeployed ? (
      <p className={s.detail}>cSKIRM is not deployed yet.</p>
    ) : list.steps.cskirm === 'done' ? (
      <p className={s.detail}>
        You hold cSKIRM (encrypted: only you can reveal it on the{' '}
        <Link href={routes.credits()} className="app-link-strong">
          Credits page
        </Link>
        ).
      </p>
    ) : list.steps.cskirm === 'ready' ? (
      <div className={s.actions}>
        <Button
          size="sm"
          variant="primary"
          icon="credits"
          loading={busy === 'claim'}
          disabled={busy !== null || !faucet || faucet.amount === 0n || faucetWait !== null}
          onClick={claim}
          data-testid="zama-onboarding-claim"
        >
          {faucetWait ? `Next claim in ${faucetWait}` : 'Claim test cSKIRM'}
        </Button>
      </div>
    ) : null,
  };

  return (
    <section aria-labelledby="zama-onboarding-title" className={s.card} data-testid="zama-onboarding">
      <div className={s.head}>
        <h2 id="zama-onboarding-title" className={s.h2}>
          Get started on Sepolia
        </h2>
        <span className={s.count} data-testid="zama-onboarding-count">
          {STEP_ORDER.filter((id) => list.steps[id] === 'done').length}/{STEP_ORDER.length}
        </span>
      </div>
      <ol className={s.steps}>
        {STEP_ORDER.map((id, i) => (
          <Step key={id} n={i + 1} title={TITLES[id]} state={list.steps[id]} current={list.current === id} testId={`zama-onboarding-${id}`}>
            {list.steps[id] === 'waiting' ? null : body[id]}
            {error?.step === id ? (
              <p className={s.error} role="alert" data-testid="zama-onboarding-error">
                {error.message}
              </p>
            ) : null}
          </Step>
        ))}
      </ol>
      {list.allDone ? (
        <p className={s.done} data-testid="zama-onboarding-done">
          <Icon name="check" size={16} /> You&apos;re set: seal a loadout, stake cSKIRM or bid in a sealed auction.
        </p>
      ) : null}
    </section>
  );
}

function Step(props: { n: number; title: string; state: StepState; current: boolean; testId: string; children: ReactNode }) {
  const { n, title, state, current, testId, children } = props;
  return (
    <li className={`${s.step} ${current ? s.current : ''}`} data-testid={testId} data-state={state} aria-current={current ? 'step' : undefined}>
      <span className={`${s.mark} ${state === 'done' ? s.markDone : ''}`} aria-hidden="true">
        {state === 'done' ? <Icon name="check" size={14} /> : n}
      </span>
      <div className={s.stepBody}>
        <p className={s.title}>
          {title}
          <span className="sk-sr-only">{state === 'done' ? ' (done)' : state === 'waiting' ? ' (after the steps above)' : ' (to do)'}</span>
        </p>
        {children}
      </div>
    </li>
  );
}
