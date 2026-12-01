// Read only. Replays each revealed FogSkirm game in the clear (rules from FogSkirm.sol) and compares every
// round's public outcome and the final tiles with what the contract stored.
const L = require("./lib.cjs");
const ALL = L.loadState();
const fog = L.contract("FogSkirm");
(async () => {
  let bad = 0;
  // Run 4 kept its single cohort at the top level of state.json; runs 5+ keep one entry per cohort.
  for (const [C, st] of Object.entries(ALL.cohorts || { A: ALL })) for (const id of ["G1", "G2", "G3"]) {
    if (!st[`fog_${id}`]) continue;
    const gid = BigInt(st[`fog_${id}`]);
    const g = await fog.getGame(gid);
    if (!g.revealed) { console.log(id, "not revealed"); continue; }
    const r = await fog.replay(gid);
    const traps = r.traps.map((t) => t.map(Number));
    const vialTile = 10 + Number(r.vialCol);
    const live = traps.map((t) => [...t]);
    const pos = [[0, 2], [4, 2]];
    const home = [0, 4];
    let carry = [false, false];
    let ok = true;
    console.log(`${C}/${id} game ${gid}: traps0 ${traps[0]} traps1 ${traps[1]} vialCol ${r.vialCol} rounds ${g.roundsPlayed} winner ${g.winner} reason ${g.endReason}`);
    for (let i = 0; i < Number(g.roundsPlayed); i++) {
      const mv = r.moves[i].map(Number);
      for (const s of [0, 1]) {
        let [row, col] = pos[s];
        const d = mv[s];
        if (d === 1 && row > 0) row--;
        if (d === 3 && row < 4) row++;
        if (d === 2 && col < 4) col++;
        if (d === 4 && col > 0) col--;
        pos[s] = [row, col];
      }
      const tile = (s) => pos[s][0] * 5 + pos[s][1];
      const hit = [false, false];
      for (const s of [0, 1]) {
        const rv = 1 - s;
        const e0 = tile(s) === live[rv][0], e1 = tile(s) === live[rv][1];
        hit[s] = e0 || e1;
        if (e0) live[rv][0] = 255;
        if (e1) live[rv][1] = 255;
        if (hit[s]) { pos[s] = [home[s], 2]; carry[s] = false; }
      }
      if (tile(0) === tile(1)) carry = [false, false];
      const free = !carry[0] && !carry[1];
      const on0 = tile(0) === vialTile, on1 = tile(1) === vialTile;
      if (free && on0 && !on1) carry[0] = true;
      if (free && on1 && !on0) carry[1] = true;
      const won0 = carry[0] && pos[0][0] === 0, won1 = carry[1] && pos[1][0] === 4;
      const exp = { trapHit: hit[0] || hit[1], vialTaken: carry[0] || carry[1], winner: won0 ? 1 : won1 ? 2 : 0 };
      const o = await fog.outcome(gid, i + 1);
      const got = { trapHit: o.trapHit, vialTaken: o.vialTaken, winner: Number(o.winner) };
      const same = JSON.stringify(exp) === JSON.stringify(got);
      ok &&= same;
      console.log(`  r${i + 1} moves ${mv} tiles ${tile(0)},${tile(1)} hit ${hit} expected ${JSON.stringify(exp)} chain ${JSON.stringify(got)} ${same ? "" : "MISMATCH"}`);
    }
    const ft = r.finalTiles.map(Number);
    const fsame = ft[0] === pos[0][0] * 5 + pos[0][1] && ft[1] === pos[1][0] * 5 + pos[1][1];
    console.log(`  final tiles chain ${ft} replay ${pos.map((p) => p[0] * 5 + p[1])} ${fsame ? "" : "MISMATCH"} => ${ok && fsame ? "consistent" : "INCONSISTENT"}`);
    if (!(ok && fsame)) bad++;
  }
  console.log(bad ? `FOG REPLAY: ${bad} game(s) INCONSISTENT` : "FOG REPLAY: every revealed game consistent");
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e.message); process.exit(1); });
