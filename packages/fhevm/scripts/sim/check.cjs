// Offline checks over a finished run's state.json (no RPC calls, no keys): every flow completed,
// cSKIRM conservation per cohort, second-price auction outcomes, prediction totals, on-chain ladder
// reports, and cohort isolation. The expected values mirror the scripted bids in sim.cjs: keep them
// in step when the scenario changes.
//   node scripts/sim/check.cjs [--run=<id>]   (or --state=<path to a state.json>)
const fs = require("fs");
const path = require("path");

const stateArg = process.argv.find((a) => a.startsWith("--state="))?.slice(8);
const ALL = JSON.parse(fs.readFileSync(stateArg || path.join(require("./lib.cjs").runDir(), "state.json"), "utf8"));
const cohorts = Object.entries(ALL.cohorts || { A: ALL });

const FAUCET = 1000; // cSKIRM per claim (deployments/sepolia.json: ConfidentialSkirmCredits args[1] = 1e9 base units)
// Pro-rata prediction payouts round down to the base unit: across a cohort's three markets that loses
// at most a few base units; runs 4 and 5 each lost exactly 1 (0.000001 cSKIRM).
const MAX_ROUNDING = 0.000005;

// sim.cjs stage C. A bidder's later bid adds to its earlier one (agent9's 10 + 18 = 28).
// [auction, reserve (public or sealed), [[agent offset in cohort, total bid]]]
const AUCTIONS = [
  ["A1", 5, [[3, 30], [6, 22], [9, 28]]],
  ["A2", 20, [[1, 15], [7, 35], [8, 25]]],
  ["A3", 500, [[2, 40], [5, 60]]],
];
// sim.cjs predictions: [market, totals on side A (backsB false), totals on side B]
const PREDICTIONS = { P1: [65, 60], P2: [15, 50], P3: [20, 30] };

let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
  if (!ok) failures++;
};

/** Vickrey: highest total wins (earlier bidder on a tie) and pays max(second, reserve), if it meets the reserve. */
function expectedAuction(reserve, bids) {
  const sorted = [...bids].sort((a, b) => b[1] - a[1]);
  const [first, second] = sorted;
  if (first[1] < reserve) return null;
  return { winner: first[0], price: Math.max(second ? second[1] : 0, reserve) };
}

for (const [C, st] of cohorts) {
  const off = (C.charCodeAt(0) - 65) * 10;
  console.log(`== cohort ${C} (${st.runId || ALL.runId}, agent${off}-agent${off + 9})`);
  const flows = Object.entries(st.flows || {});
  const stopped = flows.filter(([, f]) => f.status !== "complete");
  check(flows.length > 0 && stopped.length === 0, `${flows.length} flows complete${stopped.length ? `; stopped: ${stopped.map(([k]) => k).join(", ")}` : ""}`);

  const bal = Object.values(st.balances || {});
  const sum = bal.reduce((a, b) => a + (typeof b === "number" ? b : NaN), 0);
  const lost = 10 * FAUCET - sum;
  check(bal.length === 10 && lost >= 0 && lost <= MAX_ROUNDING, `cSKIRM conservation: 10 balances sum to ${sum.toFixed(6)} of ${10 * FAUCET} (prediction rounding ${lost.toFixed(6)})`);

  for (const [aid, reserve, bids] of AUCTIONS) {
    const note = st.flows?.[`SkillAuction ${aid}`]?.note || "";
    const exp = expectedAuction(reserve, bids);
    const want = exp ? `won by agent${off + exp.winner} at ${exp.price} cSKIRM` : "failed (reserve not met)";
    check(note.includes(want), `SkillAuction ${aid}: expected "${want}", got "${note}"`);
  }

  for (const [pid, [a, b]] of Object.entries(PREDICTIONS)) {
    const note = st.flows?.[`MatchPredictions ${pid}`]?.note || "";
    check(note.includes(`totals ${a}/${b}`), `MatchPredictions ${pid}: expected totals ${a}/${b}, got "${note}"`);
  }

  // M1-M4 reported to PrivateLadder by agents: the contract reads each winner from SkirmMatch.
  const ladder = st.flows?.PrivateLadder?.note || "";
  check(/\+ 4 on-chain reports/.test(ladder), `PrivateLadder: all 4 SkirmMatch results reported on chain ("${ladder}")`);
}

if (cohorts.length > 1) {
  // Cohorts share contracts but must never touch each other's matches, games, auctions or wallets.
  const ids = (f) => cohorts.map(([, st]) => f(st)).flat().filter(Boolean);
  const distinct = (label, xs) => check(new Set(xs).size === xs.length, `cohort isolation: ${xs.length} distinct ${label}`);
  distinct("run keys", ids((st) => [st.runId]));
  distinct("SkirmMatch ids", ids((st) => Object.values(st.matches || {})));
  distinct("prediction keys", ids((st) => [st.offKey]));
  distinct("benchmark refs", ids((st) => st.benchRefs || []));
  distinct("FogSkirm games", ids((st) => ["G1", "G2", "G3"].map((g) => st[`fog_${g}`])));
  distinct("auctions", ids((st) => ["A1", "A2", "A3"].map((a) => st[`auction_${a}`])));
  distinct("agents with balances", ids((st) => Object.keys(st.balances || {})));
}

console.log(failures ? `CHECKS: ${failures} failed` : "CHECKS: all passed");
process.exit(failures ? 1 : 0);
