// Re-reads every agent's final cSKIRM balance by user decryption (an EIP-712 signature per agent, no
// transaction) and stores it in state.json for check.cjs. sim.cjs does this at its end; run this when
// that step failed (run 4 lost DNS right there).
//   node scripts/sim/balances.cjs [--run=<id>]
const L = require("./lib.cjs");
(async () => {
  const ALLW = L.loadWallets();
  const ALL = L.loadState();
  const cohorts = Object.entries(ALL.cohorts || { A: ALL });
  const c = L.contract("ConfidentialSkirmCredits");
  for (const [C, st] of cohorts) {
    const off = (C.charCodeAt(0) - 65) * 10;
    st.balances = {};
    for (const [i, w] of ALLW.slice(off, off + 10).entries()) {
      const h = await c.confidentialBalanceOf(w.address);
      const out = await L.userDecrypt(w, "ConfidentialSkirmCredits", [h]);
      st.balances[`agent${off + i}`] = Number(Object.values(out)[0]) / 1e6;
    }
    L.saveState(ALL);
    console.log(C, st.balances);
  }
  process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
