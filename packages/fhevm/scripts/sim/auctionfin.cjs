// Recovery helper (written for run 4, where the main run lost DNS while A1-A3 waited for their end
// time with all bids in): closes, finalizes (after a 30s pause for lagging RPC nodes) and refunds a
// cohort's stage-C auctions. Idempotent: skips steps already done on chain.
//   node scripts/sim/auctionfin.cjs [--cohort=A|B] [--run=<id>]
const L = require("./lib.cjs");
const C = process.argv.find((a) => a.startsWith("--cohort="))?.slice(9) || "A";
const ALLW = L.loadWallets(); const ALL = L.loadState();
const st = ALL.cohorts?.[C] ?? ALL; // run 4 kept one cohort at the top level
st.flows ??= {};
const W = ALLW.slice((C.charCodeAt(0) - 65) * 10, (C.charCodeAt(0) - 65) * 10 + 10);
const name = (w) => `agent${ALLW.findIndex((x) => x.address === w.address)}`;
const [w0, w1, w2, w3, w4, w5, w6, w7, w8, w9] = W;
const specs = [["A1", w0, [w3, w6, w9]], ["A2", w4, [w1, w7, w8]], ["A3", w8, [w2, w5]]];
(async () => {
  await L.refreshFees(); await L.relayer();
  const SA = L.contract("SkillAuction");
  await Promise.all(specs.map(async ([aid, seller, bidders]) => {
    try {
      if (!st[`auction_${aid}`]) throw new Error(`cohort ${C} has no ${aid} in state.json`);
      const id = BigInt(st[`auction_${aid}`]);
      let a = await SA.getAuction(id);
      if (Number(a.status) === 1) await L.send("SkillAuction", bidders[0], "close", [id], { note: `${aid} (resumed after DNS drop)` });
      a = await L.waitFor(`${aid} Closing`, () => SA.getAuction(id), (x) => Number(x.status) >= 2);
      if (Number(a.status) === 2) {
        await L.sleep(30000);
        await L.sendProof("SkillAuction", seller, "finalize", [id], () => SA.revealHandles(id), { note: aid });
      }
      a = await L.waitFor(`${aid} finalized`, () => SA.getAuction(id), (x) => Number(x.status) >= 3);
      for (const w of bidders) {
        if (await SA.refunded(id, w.address)) continue;
        await L.send("SkillAuction", w, "refund", [id, w.address], { note: `${aid} ${Number(a.status) === 3 && a.winner === w.address ? "winner change" : "loser refund"}` });
      }
      const note = Number(a.status) === 3 ? `#${id} won by ${name(W.find((x) => x.address === a.winner))} at ${Number(a.price) / 1e6} cSKIRM; ${a.bidders} bidders (closed by auctionfin after a DNS drop)` : `#${id} failed (reserve not met); all refunded (closed by auctionfin after a DNS drop)`;
      st.flows[`SkillAuction ${aid}`] = { status: "complete", note, at: new Date().toISOString() };
      console.log(`[flow] SkillAuction ${aid}: ${note}`);
    } catch (e) {
      st.flows[`SkillAuction ${aid}`] = { status: "stopped", note: String(e.message).slice(0, 300), at: new Date().toISOString() };
      console.log(`[flow] SkillAuction ${aid}: stopped - ${e.message}`);
    }
    L.saveState(ALL);
  }));
  process.exit(0);
})().catch((e) => { console.error("FATAL", e.message); process.exit(1); });
