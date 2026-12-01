// Summarises the run's activity.csv (no RPC calls): successful txs per contract, failures, example links.
const fs = require("fs");
const path = require("path");
const L = require("./lib.cjs");
const rows = require("./csv.cjs").parseCsv(fs.readFileSync(path.join(L.runDir(), "activity.csv"), "utf8")).slice(1);
const by = {};
for (const [, wallet, c, fn, hash, status, gas] of rows) {
  by[c] ??= { ok: 0, bad: 0, fns: {}, ex: [], gas: 0n };
  if (status === "success") {
    by[c].ok++;
    by[c].fns[fn] = (by[c].fns[fn] || 0) + 1;
    by[c].gas += BigInt(gas || 0);
    if (!by[c].ex.find((e) => e.fn === fn) && by[c].ex.length < 4) by[c].ex.push({ fn, hash });
  } else by[c].bad++;
}
let tot = 0, bad = 0;
for (const [c, v] of Object.entries(by)) {
  tot += v.ok; bad += v.bad;
  console.log(`${c}: ${v.ok} ok, ${v.bad} not ok, gas ${v.gas}`);
  console.log("   ", JSON.stringify(v.fns));
  for (const e of v.ex) console.log(`    ${e.fn}: https://sepolia.etherscan.io/tx/${e.hash}`);
}
console.log("TOTAL ok", tot, "not ok", bad);
for (const r of rows) if (r[5] !== "success") console.log("NOT OK:", r.join(" | "));
