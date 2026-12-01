// Two 10-agent cohorts of sim.cjs in one process (run 5), so they share lib.cjs (one RPC client,
// one per-wallet send queue for the deployer). Each cohort has its own run key and state.
const P = require.resolve("./sim.cjs");
const mains = [];
for (const c of ["A", "B"]) { global.__cohort = c; delete require.cache[P]; mains.push([c, require("./sim.cjs")]); }
Promise.allSettled(mains.map(([, m]) => m())).then((rs) => {
  rs.forEach((r, i) => r.status === "rejected" && console.error(`FATAL cohort ${mains[i][0]}`, r.reason));
  process.exit(rs.some((r) => r.status === "rejected") ? 1 : 0);
});
