// Starts a simulation run: creates fresh agent wallets (keys only in sim-runs/<runId>/wallets.json,
// which is git-ignored) and tops each up to --eth from the deployer.
//   node scripts/sim/setup.cjs [--agents=10] [--eth=0.001] [--run=<id>]
// 10 agents run sim.cjs (one cohort); 20 agents run sim20.cjs (two cohorts of 10).
const fs = require("fs");
const L = require("./lib.cjs");
const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const AGENTS = Number(arg("agents", "10"));
const TARGET = L.ethers.parseEther(arg("eth", "0.001"));
(async () => {
  if (![10, 20].includes(AGENTS)) throw new Error("--agents must be 10 or 20");
  L.runDir({ create: true });
  if (!fs.existsSync(L.WALLETS_FILE)) {
    const ws = Array.from({ length: AGENTS }, () => L.ethers.Wallet.createRandom());
    fs.writeFileSync(L.WALLETS_FILE, JSON.stringify(ws.map((w, i) => ({ name: `agent${i}`, address: w.address, privateKey: w.privateKey })), null, 2));
    console.log(`created ${AGENTS} wallets in wallets.json`);
  }
  const ws = L.loadWallets();
  const st = L.loadState();
  st.runId ??= L.runId();
  st.deployerBalanceBefore ??= (await L.provider.getBalance(L.deployer.address)).toString();
  L.saveState(st);
  console.log("deployer before", L.ethers.formatEther(st.deployerBalanceBefore));
  await L.refreshFees();
  for (const w of ws) {
    const bal = await L.provider.getBalance(w.address);
    if (bal < TARGET) {
      const r = await L.sendEth(L.deployer, w.address, TARGET - bal, "fund");
      console.log(`funded ${w.address} +${L.ethers.formatEther(TARGET - bal)} ${r.hash}`);
    } else console.log(`${w.address} already has ${L.ethers.formatEther(bal)}`);
  }
  console.log("deployer now", L.ethers.formatEther(await L.provider.getBalance(L.deployer.address)));
  process.exit(0);
})().catch((e) => { console.error(e.shortMessage || e.message); process.exit(1); });
