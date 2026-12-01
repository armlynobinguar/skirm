// Prints the deployer's and each agent's ETH balance, the base fee and the chain time (read only).
const L = require("./lib.cjs");
(async () => {
  const b = await L.provider.getBlock("latest");
  console.log("deployer", L.deployer.address, L.ethers.formatEther(await L.provider.getBalance(L.deployer.address)), "base fee gwei", L.ethers.formatUnits(b.baseFeePerGas, "gwei"), "chain time", new Date(b.timestamp * 1000).toISOString());
  for (const w of L.loadWallets()) console.log(w.address, L.ethers.formatEther(await L.provider.getBalance(w.address)));
  process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
