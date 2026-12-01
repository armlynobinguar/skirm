# Multi-agent Sepolia simulation

End-to-end evidence for the seven deployed contracts (`deployments/sepolia.json`). The harness
creates 10 or 20 fresh agent wallets, funds them from the deployer, drives every flow of
ConfidentialSkirmCredits (cSKIRM), SkirmMatch, FogSkirm, SkillAuction, BenchmarkSeeds,
MatchPredictions and PrivateLadder through the real relayer and KMS, checks the results, and then
sweeps the ETH back. The agents are scripted wallets, not real players.

> Running it sends real Sepolia transactions from `DEPLOYER_PRIVATE_KEY`. It is not part of CI or
> `npm test`.

## Run it

From `packages/fhevm`, with `.env` holding `DEPLOYER_PRIVATE_KEY` (and optionally `SEPOLIA_RPC_URL`):

```bash
npm run sim:setup                    # new run: 10 fresh wallets, 0.001 ETH each
npm run sim:run                      # one cohort (agent0-9), about 50 minutes
# or, for 20 agents in two cohorts:
npm run sim:setup -- --agents=20
npm run sim:run20
npm run sim:verify                   # Fog replay + state checks (no transactions)
npm run sim:summary                  # tx counts per contract and function, example Etherscan links
npm run sim:sweep                    # send every agent's ETH back to the deployer
```

Each run lives in `packages/fhevm/sim-runs/<runId>/` (git-ignored): `wallets.json` (the agents' keys),
`state.json` (ids, flow results, final balances), `activity.csv` (one row per transaction) and one
`.log` per script. Scripts use the latest run unless given `--run=<id>` or `SIM_RUN_ID`.

| Script | What it does | Sends tx |
| --- | --- | --- |
| `lib.cjs` | Shared helpers: retrying RPC client, per-wallet send queue, relayer encrypt/decrypt, KMS-proof resend, run folder. Loads addresses from `deployments/sepolia.json` and ABIs from `artifacts/` (when compiled) or `generated/index.ts`. Requiring it sends nothing and reads no key. | no |
| `setup.cjs` | Creates the wallets and tops each up to `--eth` (default 0.001). | yes (funding) |
| `sim.cjs` / `sim20.cjs` | The simulation: one cohort, or two cohorts in one process. | yes |
| `verify-fog.cjs` | Off-chain replay of every revealed FogSkirm game. | no |
| `check.cjs` | Conservation, auction, prediction, ladder and isolation checks over `state.json`. | no |
| `summary.cjs` | Counts successes and failures per contract from `activity.csv`. | no |
| `spend.cjs` | Sums the gas fees actually paid, from the receipts. | no |
| `bal.cjs` | ETH balances, base fee and chain time. | no |
| `balances.cjs` | Re-reads each agent's cSKIRM balance by user decryption (when the run's last step failed). | no |
| `auctionfin.cjs` | Recovery: closes, finalizes and refunds a cohort's auctions if the run stopped while they waited (`--cohort=A\|B`). | yes |
| `sweep.cjs` | Sends each agent's ETH, minus gas, back to the deployer. | yes |

An optional private step, `store-supabase.cjs`, copies `activity.csv` and the flow results into the
team's private database. It is not committed, since it writes to a private DB.

## Flows per contract

Each cohort runs the same scenario with its own ten agents and its own run key, in three stages:
setup (faucet, ladder registration, benchmark commits), everything else concurrently, then the
auctions with every wallet idle so no bid misses the window.

| Contract | Flows |
| --- | --- |
| cSKIRM | Every agent claims the faucet (1,000 cSKIRM). Seven confidential transfers with encrypted amounts. `setOperator` for SkirmMatch, MatchPredictions and SkillAuction before each one pulls funds. Final balances read by user decryption. |
| SkirmMatch | M1: staked match, both sides seal encrypted loadouts and stakes, reveal (21 handles, KMS proof), a supply drop opened when due, settled to side 0. M2: side 1 seals below the minimum stake (`stakeOk` false, both refunded), settled to side 1. M3: unstaked, settled as a draw. M4: only side 0 seals; a third agent calls `forfeit` after the 1,500 s lock window. |
| FogSkirm | G1: invited opponent, played to the end with each move chosen from the agent's own user-decrypted tile and carry flag. G2: open seat taken by the first joiner. G3: the second player stops moving at round 3 and the first claims the timeout. G4: open game nobody joins, cancelled. Every finished game is revealed (`finalizeGameReveal`). |
| SkillAuction | A1: public reserve 5, three sealed bids, one bidder raises (10 then 18 adds up to 28). A2: encrypted reserve 20. A3: reserve 500 that nobody meets. Each auction is closed, finalized with a KMS proof, and every bidder calls `refund` (losers get their bid back, the winner the change). |
| BenchmarkSeeds | The operator commits three skill versions (each draws an encrypted seed and user-decrypts one). Two are published and finalized by an agent with the KMS proof; the third is left sealed for the force-reveal path. |
| MatchPredictions | P1 on M1 and P2 on M2 (winner read from SkirmMatch), P3 on an off-chain match (operator result). Agents predict with an encrypted side and amount; the operator closes; an agent reveals the two totals with a KMS proof; then resolve and every predictor claims. |
| PrivateLadder | All ten agents register. Seven operator-reported off-chain ranked matches, two `isCloseMatch` checks, the four SkirmMatch results reported by agents once settled or forfeited, then each agent reveals its pending tier with a KMS proof. |

## What the checks prove

`npm run sim:verify` runs `verify-fog.cjs` and `check.cjs`; both exit non-zero on any mismatch.

- **Fog replay.** Every revealed FogSkirm game is replayed in the clear from its revealed traps,
  vial column and moves, using the rules in `FogSkirm.sol`. Each round's public outcome (trap hit,
  vial taken, winner) and the final tiles must match what the contract computed under FHE.
- **cSKIRM conservation.** In each cohort the ten final balances add up to the faucet total
  (10,000 cSKIRM) minus 0.000001 of prediction rounding: transfers, stakes, auction escrow and
  refunds, and prediction payouts move credits between agents without creating or losing any. The
  one base unit is the round-down on a pro-rata prediction payout, which stays in the contract.
- **Second-price auctions.** The highest bid wins and pays the runner-up's bid or the reserve,
  whichever is higher: A1 goes to the 30 bidder at 28 (the raised bid), A2 to the 35 bidder at 25
  (above the sealed reserve of 20), and A3 fails its 500 reserve with every bid refunded.
- **Prediction totals.** The revealed totals per side equal the sum of the sealed predictions
  (P1 65/60, P2 15/50, P3 20/30).
- **Ladder winners read from SkirmMatch.** The four sealed matches are reported by agents, not the
  operator, so PrivateLadder takes each winner from SkirmMatch itself; all four must be reported.
- **Cohort isolation.** With two cohorts on the same contracts, run keys, match ids, prediction
  keys, benchmark refs, Fog games, auctions and agents must all be distinct, and each cohort's
  checks pass on their own.

## Cost

About **0.0008 ETH of gas per 10 agents** for a full run, at a 0.05 gwei max fee and a 0.002 gwei tip
(`lib.cjs` raises the cap to three times the base fee, with a 0.02 gwei floor, when Sepolia is
busier). Funding is 0.001 ETH per agent (0.01 ETH for 10, 0.02 ETH for 20); `sim:sweep` returns it,
less the agents' gas. `spend.cjs` prints the exact figure from the receipts.

## Safety

- The agents are fresh wallets created by `setup.cjs`; nothing reuses an existing key.
- Their keys exist only in `sim-runs/<runId>/wallets.json`, which is git-ignored, and are never printed.
- The deployer key is read at runtime from `packages/fhevm/.env` (or the environment), the same way
  `hardhat.config.ts` reads it.
- `sim:sweep` sends every agent's remaining ETH back to the deployer, leaving only gas dust.

## Known limits

- **BenchmarkSeeds force-reveal** needs the reveal window to pass (24 h on the deployed contract), so
  a run leaves its third benchmark sealed and records it in `state.json` (`pendingSeeds`, with the
  time it opens). `forceReveal` + `finalize` is a follow-up a day later and is not scripted here.
- The scenario is fixed: `check.cjs` holds the expected auction and prediction results from
  `sim.cjs`, so change both together.
- The public RPC is load-balanced and can serve stale reads right after a transaction; `lib.cjs`
  polls and retries reads (never broadcasts) to cover this, which makes runs slow (about 50 minutes).

## Results

Simulations with scripted agent wallets on Sepolia, not real players.

| Run | Agents | Transactions (from `activity.csv`) | Failed | Gas paid | Checks |
| --- | --- | --- | --- | --- | --- |
| run 4 `mx2ks4cn` | 10 (one cohort) | 240 contract tx + 10 funding (250 in the run's summary) + 10 sweep = 260 | 0 | 0.00083 ETH | Fog replay consistent (3 games); auctions, predictions and ladder pass. The final balance read lost DNS, so its conservation check needs `balances.cjs` first. |
| run 5 `mx2pv9ax` | 20 (two cohorts) | 468 contract tx + 20 funding (488 in the run's summary) + 20 sweep = 508 | 0 | 0.00158 ETH | Fog replay consistent (6 games); all checks pass, including conservation (each cohort 9,999.999999 of 10,000) and cohort isolation. |

Per contract in run 5 (both cohorts): cSKIRM 80, SkirmMatch 46, FogSkirm 140, SkillAuction 52,
BenchmarkSeeds 14, MatchPredictions 72, PrivateLadder 64.
