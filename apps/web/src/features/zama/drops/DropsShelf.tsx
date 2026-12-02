'use client';
// "Drops 🔒" shelf in the arena style editor (NEXT_PUBLIC_ZAMA_ENABLED): the cosmetic drops the
// player earned (every 5th ranked win), each with a rarity drawn on chain (CosmeticDrops, Sepolia)
// and sealed so only their wallet can read it.
//
//   Peek → a user decrypt in this tab: only you see the rarity, nothing changes on chain.
//   Open → claim + finalize with the KMS proof: the rarity becomes public and the api grants a
//          matching item, which then shows in the style slots above.
//
// Drops are earned by playing, never sold: nothing here charges anything.
import { DROP_MILESTONE_WINS, dropOdds, shopItemById } from '@skirm/shared';
import { Button } from '@skirm/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { qk, useMe } from '@/lib/api/queries';
import { useApi } from '@/lib/services';
import { zamaConfig } from '@/lib/zama/config';
import { type Hex } from '@/lib/zama/fhe';
import { getFhevmInstance } from '@/lib/zama/relayer';
import { trackStep } from '@/lib/zama/steps';
import { connectEvmWallet, restoreEvmWallet, type EvmConnection } from '@/lib/zama/wallet';
import { errorMessage } from '@/features/zama/credits/CSkirmBalance';
import { linkMessage } from '@/features/zama/auctions/auctions';
import { useHideOnLock } from '@/features/zama/privacy/RevealSession';
import { WhoCanSee } from '@/features/zama/privacy/WhoCanSee';
import { contractUrl, dropsApi, openDrop, peekRarity, rarityLabel, rarityMatchesTable, readMyDrops, shortId, txUrl, type ChainDrop, type DropsApi } from './drops';
import s from './drops.module.css';

const DROPS_KEY = ['zama', 'drops'] as const;

export interface DropsShelfProps {
  /** Tests: the chain (default: CosmeticDrops signed by the connected wallet). */
  api?: DropsApi;
}

type Busy = null | 'connect' | 'link' | `peek:${string}` | `open:${string}` | `item:${string}`;

/** Ranked wins still needed for the next drop. */
export function winsToNextDrop(wins: number): number {
  return DROP_MILESTONE_WINS - (wins % DROP_MILESTONE_WINS);
}

export function DropsShelf({ api: injected }: DropsShelfProps) {
  const client = useApi();
  const qc = useQueryClient();
  const me = useMe();
  const deployed = !!zamaConfig.contracts.drops;
  const info = useQuery({ queryKey: DROPS_KEY, queryFn: () => client.zamaDrops(), retry: false, staleTime: 15_000, enabled: deployed });
  const [conn, setConn] = useState<EvmConnection | null>(null);
  const [drops, setDrops] = useState<ChainDrop[] | null>(null);
  const [peeked, setPeeked] = useState<Record<string, number>>({});
  const [verify, setVerify] = useState<Record<string, { granted: string | null; claimed: string | null } | 'loading'>>({});
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  // Hide peeked rarities again when the reveal session ends (Lock, expiry, account or chain switch).
  useHideOnLock(() => setPeeked({}));
  const odds = useMemo(() => dropOdds(), []);

  const chainFor = useCallback((c: EvmConnection): DropsApi => injected ?? dropsApi(c.signer), [injected]);

  const refresh = useCallback(async (c: EvmConnection) => setDrops(await readMyDrops(chainFor(c), c.address)), [chainFor]);

  // Pick up an already-authorised wallet without prompting.
  useEffect(() => {
    if (!deployed) return;
    let alive = true;
    restoreEvmWallet()
      .then((c) => {
        if (!alive || !c || c.chainId !== zamaConfig.chainId) return;
        setConn(c);
        return refresh(c);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [deployed, refresh]);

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
      setPeeked({});
      setConn(c);
      await refresh(c);
    });

  const linked = info.data?.address ?? null;
  const accountId = me.data?.account.id ?? null;
  const link = () =>
    run('link', async () => {
      if (!conn || !accountId) return;
      const address = conn.address.toLowerCase();
      const signature = await trackStep('sign', () => conn.signer.signMessage(linkMessage(accountId, address)));
      await client.linkEvm({ address, signature });
      await qc.invalidateQueries({ queryKey: DROPS_KEY });
    });

  const peek = (id: Hex) =>
    run(`peek:${id}`, async () => {
      if (!conn) return;
      const instance = await getFhevmInstance(conn.eip1193);
      const rarity = await peekRarity(instance, conn.signer, chainFor(conn), id);
      setPeeked((p) => ({ ...p, [id]: rarity }));
    });

  /** Grants the item for an opened drop (the api reads the rarity back from the chain). */
  const getItem = async (id: Hex) => {
    await client.fulfilDrop(id);
    await Promise.all([qc.invalidateQueries({ queryKey: DROPS_KEY }), qc.invalidateQueries({ queryKey: qk.cosmetics })]);
  };

  const open = (id: Hex) =>
    run(`open:${id}`, async () => {
      if (!conn) return;
      const instance = await getFhevmInstance(conn.eip1193);
      await openDrop(chainFor(conn), instance, id);
      await refresh(conn);
      await getItem(id);
    });

  const item = (id: Hex) => run(`item:${id}`, () => getItem(id));

  const showVerify = async (id: Hex) => {
    if (!conn || verify[id]) return;
    setVerify((v) => ({ ...v, [id]: 'loading' }));
    const txs = await chainFor(conn)
      .txs(id)
      .catch(() => ({ granted: null, claimed: null }));
    setVerify((v) => ({ ...v, [id]: txs }));
  };

  const wins = me.data?.rank.wins;
  const contract = zamaConfig.contracts.drops;

  return (
    <section className={s.shelf} aria-labelledby="zama-drops-h" data-testid="zama-drops">
      <div className={s.head}>
        <h3 id="zama-drops-h" className={s.h3}>
          Drops 🔒
        </h3>
        <span className={s.chain}>earned in ranked · Sepolia</span>
      </div>
      <p className={s.note}>
        Every {DROP_MILESTONE_WINS}th ranked win earns a drop. Its rarity is drawn on chain with FHE randomness and sealed: only your wallet can peek, not
        even skirm. Open it to reveal the rarity to everyone and get a matching item. Or keep it sealed for good.
      </p>
      {typeof wins === 'number' ? (
        <p className={s.note} data-testid="zama-drops-next">
          Next drop in {winsToNextDrop(wins)} ranked {winsToNextDrop(wins) === 1 ? 'win' : 'wins'}.
        </p>
      ) : null}

      {!deployed ? (
        <p className={s.note} data-testid="zama-drops-undeployed">
          Drops are not live on Sepolia yet.
        </p>
      ) : !conn ? (
        <div className={s.actions}>
          <Button size="sm" icon="wallet" loading={busy === 'connect'} onClick={() => void connect()} data-testid="zama-drops-connect">
            Connect EVM wallet
          </Button>
        </div>
      ) : (
        <>
          {linked !== conn.address.toLowerCase() ? (
            <div className={s.linkRow} data-testid="zama-drops-unlinked">
              <span className={s.note}>Drops go to the wallet linked to your account{linked ? ` (${shortId(linked)})` : ''}.</span>
              <Button size="sm" variant="ghost" loading={busy === 'link'} disabled={busy !== null || !accountId} onClick={() => void link()} data-testid="zama-drops-link">
                Link this wallet
              </Button>
            </div>
          ) : null}
          {drops === null ? (
            <p className={s.note}>Reading your drops…</p>
          ) : drops.length === 0 ? (
            <p className={s.note} data-testid="zama-drops-empty">
              No drops yet. Win ranked matches to earn one.
            </p>
          ) : (
            <ul className={s.list}>
              {drops.map((d) => {
                const got = info.data?.fulfilled[d.id];
                const peek_ = peeked[d.id];
                const v = verify[d.id];
                return (
                  <li key={d.id} className={s.drop} data-testid={`zama-drop-${d.id}`} data-status={d.status}>
                    <div className={s.dropMain}>
                      {d.status === 'claimed' ? (
                        <span className={s.rarity} data-rarity={d.rarity} data-testid={`zama-drop-rarity-${d.id}`}>
                          ✅ {rarityLabel(d.rarity)}
                        </span>
                      ) : peek_ !== undefined ? (
                        <span className={s.rarity} data-rarity={peek_} data-testid={`zama-drop-rarity-${d.id}`}>
                          🔒 {rarityLabel(peek_)} <small className={s.muted}>only you see this</small>
                        </span>
                      ) : (
                        <span className={s.sealed} data-testid={`zama-drop-rarity-${d.id}`}>
                          Rarity sealed 🔒
                        </span>
                      )}
                      <small className={s.muted}>Earned {new Date(d.grantedAt * 1000).toLocaleDateString()}</small>
                    </div>
                    <div className={s.actions}>
                      {d.status === 'sealed' ? (
                        <>
                          {peek_ === undefined ? (
                            <Button size="sm" variant="ghost" icon="lock" loading={busy === `peek:${d.id}`} disabled={busy !== null} onClick={() => void peek(d.id)} data-testid={`zama-drop-peek-${d.id}`}>
                              Peek
                            </Button>
                          ) : null}
                          <Button size="sm" variant="primary" loading={busy === `open:${d.id}`} disabled={busy !== null} onClick={() => void open(d.id)} data-testid={`zama-drop-open-${d.id}`}>
                            Open
                          </Button>
                        </>
                      ) : d.status === 'opening' ? (
                        <Button size="sm" variant="primary" loading={busy === `open:${d.id}`} disabled={busy !== null} onClick={() => void open(d.id)} data-testid={`zama-drop-open-${d.id}`}>
                          Finish opening
                        </Button>
                      ) : got ? (
                        <span className={s.item} data-testid={`zama-drop-item-${d.id}`}>
                          Got {shopItemById(got)?.name ?? got}
                        </span>
                      ) : (
                        <Button size="sm" variant="primary" loading={busy === `item:${d.id}`} disabled={busy !== null} onClick={() => void item(d.id)} data-testid={`zama-drop-item-${d.id}`}>
                          Get the item
                        </Button>
                      )}
                      <button type="button" className={s.verifyLink} onClick={() => void showVerify(d.id)} data-testid={`zama-drop-verify-${d.id}`}>
                        Verify this drop
                      </button>
                    </div>
                    {v ? (
                      <div className={s.verify} data-testid={`zama-drop-proof-${d.id}`}>
                        {v === 'loading' ? (
                          <span className={s.muted}>Looking up the transactions…</span>
                        ) : (
                          <>
                            {v.granted ? (
                              <a href={txUrl(v.granted)} target="_blank" rel="noreferrer">
                                Grant transaction
                              </a>
                            ) : null}
                            {v.claimed ? (
                              <a href={txUrl(v.claimed)} target="_blank" rel="noreferrer">
                                Open transaction (KMS proof)
                              </a>
                            ) : null}
                            {contract ? (
                              <a href={contractUrl(contract)} target="_blank" rel="noreferrer">
                                CosmeticDrops contract
                              </a>
                            ) : null}
                          </>
                        )}
                        {d.status === 'claimed' ? (
                          <span className={s.muted} data-testid={`zama-drop-check-${d.id}`}>
                            Roll {d.roll} of 0–255 → {rarityLabel(d.rarity)}: {rarityMatchesTable(d) ? 'matches the odds table ✅' : 'does not match the odds table'}
                          </span>
                        ) : (
                          <span className={s.muted}>Sealed: the rarity is fixed on chain, and only your wallet can read it until you open it.</span>
                        )}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      <table className={s.odds} data-testid="zama-drops-odds">
        <caption>Odds, published in the contract</caption>
        <thead>
          <tr>
            <th scope="col">Rarity</th>
            <th scope="col">Chance</th>
            <th scope="col">Rolls of 256</th>
          </tr>
        </thead>
        <tbody>
          {odds.map((o) => (
            <tr key={o.rarity}>
              <th scope="row">{o.rarity}</th>
              <td>{o.percent}</td>
              <td>{o.weight}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <WhoCanSee topic="drops" />
      {error ? (
        <p className={s.error} role="alert" data-testid="zama-drops-error">
          {error}
        </p>
      ) : null}
    </section>
  );
}
