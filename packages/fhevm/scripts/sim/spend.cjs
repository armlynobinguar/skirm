// Sums the gas fees actually paid by every tx hash in the run's activity.csv (receipts, sequential).
const fs = require("fs");
const L = require("./lib.cjs");
(async () => {
  const rows = require("./csv.cjs").parseCsv(fs.readFileSync(L.DIR + "/activity.csv", "utf8")).slice(1);
  const hashes = [...new Set(rows.map((r) => r[4]).filter((h) => /^0x[0-9a-f]{64}$/i.test(h)))];
  let fee = 0n, byDeployer = 0n, n = 0;
  for (const h of hashes) {
    const r = await L.provider.getTransactionReceipt(h);
    if (!r) continue;
    const f = r.gasUsed * (r.gasPrice ?? r.effectiveGasPrice);
    fee += f; n++;
    if (r.from.toLowerCase() === L.deployer.address.toLowerCase()) byDeployer += f;
  }
  console.log(`receipts ${n}/${hashes.length}; total gas fees ${L.ethers.formatEther(fee)} ETH (deployer-sent ${L.ethers.formatEther(byDeployer)}, agent-sent ${L.ethers.formatEther(fee - byDeployer)})`);
  process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
