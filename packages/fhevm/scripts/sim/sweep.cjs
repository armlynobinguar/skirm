// Sweeps each agent wallet's ETH back to the deployer (leaves only gas dust).
// Run 3: gas from eth_estimateGas (+25% via L.ethGasLimit), not a hard-coded 21000; the balance is
// re-read until two reads agree (the load-balanced RPC can serve a stale balance).
const L = require("./lib.cjs");
(async () => {
  const b = await L.provider.getBlock("latest");
  const base = b.baseFeePerGas ?? 0n;
  const tip = L.ethers.parseUnits("0.002", "gwei");
  const maxFee = base * 2n + tip;
  const fees = { maxFeePerGas: maxFee, maxPriorityFeePerGas: tip };
  for (const w of L.loadWallets()) {
    let bal = await L.provider.getBalance(w.address);
    for (let i = 0; i < 5; i++) { await L.sleep(1500); const b2 = await L.provider.getBalance(w.address); if (b2 === bal) break; bal = b2 < bal ? b2 : bal; }
    if (bal === 0n) { console.log(w.address, "empty"); continue; }
    const gasLimit = await L.ethGasLimit(w.address, L.deployer.address, 1n);
    const value = bal - gasLimit * maxFee;
    if (value <= 0n) { console.log(w.address, "nothing to sweep", bal); continue; }
    const r = await L.sendEth(w, L.deployer.address, value, "sweep", fees);
    console.log(w.address, "swept", L.ethers.formatEther(value), r.hash, "gasLimit", gasLimit.toString());
  }
  await L.sleep(8000);
  for (const w of L.loadWallets()) console.log(w.address, "left", L.ethers.formatEther(await L.provider.getBalance(w.address)));
  const st = L.loadState();
  st.deployerBalanceAfter = (await L.provider.getBalance(L.deployer.address)).toString();
  L.saveState(st);
  console.log("deployer before", L.ethers.formatEther(st.deployerBalanceBefore), "after", L.ethers.formatEther(st.deployerBalanceAfter));
  process.exit(0);
})().catch((e) => { console.error(e.shortMessage || e.message); process.exit(1); });
