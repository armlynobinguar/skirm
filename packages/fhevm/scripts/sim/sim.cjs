// Multi-agent simulation of skirm's 7 Zama FHEVM contracts on Sepolia: one cohort of ten agent
// wallets (cohort A = agent0-9; sim20.cjs adds cohort B = agent10-19) plus the deployer for the
// owner/operator-only calls. See README.md in this folder for the flows and the checks.
// History: run 3 added retried RPC reads (lib) and handle polling before public decrypts
// (lib.sendProof getters); run 4 added long SkirmMatch lock windows, auctions in their own stage with
// idle wallets, and ladder reports only for matches that actually settled or forfeited.
const L = require("./lib.cjs");
const { ethers } = L;
const D = L.deployer;
const C = global.__cohort || "A";
const ALLW = L.loadWallets();
const W = ALLW.slice((C.charCodeAt(0) - 65) * 10, (C.charCodeAt(0) - 65) * 10 + 10);
if (W.length !== 10) throw new Error(`cohort ${C} needs agents ${(C.charCodeAt(0) - 65) * 10}-${(C.charCodeAt(0) - 65) * 10 + 9}: run npm run sim:setup${C === "A" ? "" : " -- --agents=20"} first`);
const U = 1_000_000n; // 6 decimals
const ALL = (global.__ALL ??= L.loadState());
ALL.runId ??= L.runId();
ALL.cohorts ??= {};
const st = (ALL.cohorts[C] ??= {});
st.runId ??= `${ALL.runId}-${C}`;
st.flows ??= {};
L.saveState(ALL);
const RUN = st.runId;
const key = (s) => ethers.keccak256(ethers.toUtf8Bytes(`sim-${RUN}-${s}`));
const now = async () => (await L.provider.getBlock("latest")).timestamp;
const rand = (n) => Math.floor(Math.random() * n);
const name = (w) => (w === D ? "deployer" : `agent${ALLW.findIndex((x) => x.address === w.address)}`);

function events(receipt, cname, evName) {
  const iface = L.contract(cname).interface;
  const out = [];
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== L.ADDR[cname].address.toLowerCase()) continue;
    try {
      const p = iface.parseLog(log);
      if (p && p.name === evName) out.push(p.args);
    } catch {}
  }
  return out;
}
function flow(id, status, note) {
  st.flows[id] = { status, note, at: new Date().toISOString() };
  L.saveState(ALL);
  console.log(`[flow] ${C}/${id}: ${status}${note ? " - " + note : ""}`);
}
async function guard(id, f) {
  try {
    await f();
  } catch (e) {
    flow(id, "stopped", String(e.message || e).slice(0, 300));
  }
}
async function waitUntil(ts, label) {
  for (;;) {
    const t = await now();
    if (t >= ts) return;
    const ms = Math.min(20000, (ts - t) * 1000 + 2000);
    console.log(`  waiting ${ts - t}s for ${label}`);
    await L.sleep(ms);
  }
}
/** Resolves once; lets flows wait on each other. */
function signal() {
  let resolve;
  const p = new Promise((r) => (resolve = r));
  p.fire = resolve;
  return p;
}

// ------------------------------------------------------------------ cSKIRM
async function claimAll() {
  const c = L.contract("ConfidentialSkirmCredits");
  await Promise.all(
    W.map(async (w) => {
      if ((await c.lastFaucetClaim(w.address)) !== 0n) return console.log(`  ${name(w)} already claimed`);
      await L.send("ConfidentialSkirmCredits", w, "claimFaucet", []);
    }),
  );
}
async function transfer(from, to, amount) {
  const enc = await L.encrypt("ConfidentialSkirmCredits", from.address, [["64", amount]]);
  await L.send("ConfidentialSkirmCredits", from, "confidentialTransfer(address,bytes32,bytes)", [to.address, enc.handles[0], enc.inputProof], {
    note: `${name(from)}->${name(to)} sealed amount`,
  });
}
const approved = new Map();
async function approve(w, cname) {
  const k = `${w.address}:${cname}`;
  if (!approved.has(k)) {
    approved.set(
      k,
      (async () => {
        const c = L.contract("ConfidentialSkirmCredits");
        if (await c.isOperator(w.address, L.ADDR[cname].address)) return;
        const until = (await now()) + 2 * 86400;
        await L.send("ConfidentialSkirmCredits", w, "setOperator", [L.ADDR[cname].address, until], { note: `operator=${L.SHORT[cname]}` });
      })(),
    );
  }
  return approved.get(k);
}

// ------------------------------------------------------------------ SkirmMatch
const LOADOUTS = [
  [1, 2, 3, 3, 1, 2, 1, 1, 2],
  [2, 1, 0, 1, 3, 0, 2, 0, 0],
  [1, 3, 2, 7, 1, 1, 0, 2, 1],
  [3, 1, 2, 2, 2, 5, 1, 1, 1],
];
async function seal(matchId, side, w, stake, label) {
  const vals = LOADOUTS[rand(LOADOUTS.length)];
  const enc = await L.encrypt("SkirmMatch", w.address, [...vals.map((v) => ["8", v]), ["64", stake]]);
  const h = enc.handles;
  await L.send("SkirmMatch", w, "submitLoadout", [matchId, side, [h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], h[8]], h[9], enc.inputProof], {
    note: `${label} side ${side}`,
  });
}
async function revealMatch(matchId, caller, label) {
  const SM = L.contract("SkirmMatch");
  await L.waitFor(`${label} Locked`, () => SM.getMatch(matchId), (m) => Number(m.status) === 2);
  await L.send("SkirmMatch", caller, "reveal", [matchId], { note: label });
  await L.waitFor(`${label} Revealing`, () => SM.getMatch(matchId), (m) => Number(m.status) === 3);
  await L.sendProof("SkirmMatch", caller, "finalizeReveal", [matchId], () => SM.revealHandles(matchId), { note: `${label} 21 handles` });
  await L.waitFor(`${label} Revealed`, () => SM.getMatch(matchId), (m) => Number(m.status) === 4);
}
async function drop(matchId, slot, caller, label) {
  const due = Number(await L.contract("SkirmMatch").dropDueAt(matchId, slot));
  await waitUntil(due + 1, `${label} drop ${slot}`);
  const r = await L.send("SkirmMatch", caller, "revealDrop", [matchId, slot], { note: `${label} slot ${slot}` });
  const h = events(r, "SkirmMatch", "DropRevealRequested")[0].handle;
  await L.sendProof("SkirmMatch", caller, "finalizeDrop", [matchId, slot], [h], { note: `${label} slot ${slot}` });
}
const logHash = () => ethers.hexlify(ethers.randomBytes(32));

// ------------------------------------------------------------------ FogSkirm
function decide(side, tile, carrying, visited) {
  const r = Math.floor(tile / 5);
  const c = tile % 5;
  if (carrying) return side === 0 ? 1 : 3; // home: side 0 north, side 1 south
  if (r < 2) return 3;
  if (r > 2) return 1;
  visited.add(c);
  let best = null;
  for (let col = 0; col < 5; col++) if (!visited.has(col) && (best === null || Math.abs(col - c) < Math.abs(best - c))) best = col;
  if (best === null) return 0;
  return best > c ? 2 : 4;
}
function step(tile, dir) {
  let r = Math.floor(tile / 5);
  let c = tile % 5;
  if (dir === 1 && r > 0) r--;
  if (dir === 3 && r < 4) r++;
  if (dir === 2 && c < 4) c++;
  if (dir === 4 && c > 0) c--;
  return r * 5 + c;
}
const MOVE_GAS = { gasMul: 1.2, minGas: 9_000_000n, maxGas: 16_000_000n };
async function fogGame(id, a, b, { open = false, timeoutRound = 0, moveWindow = 600 } = {}) {
  const fog = L.contract("FogSkirm");
  const traps0 = [10 + rand(10), 10 + rand(10)];
  const traps1 = [5 + rand(10), 5 + rand(10)];
  const e0 = await L.encrypt("FogSkirm", a.address, [["8", traps0[0]], ["8", traps0[1]]]);
  const rc = await L.send("FogSkirm", a, "createGame", [open ? ethers.ZeroAddress : b.address, moveWindow, e0.handles[0], e0.handles[1], e0.inputProof], {
    note: `${id} ${open ? "open seat" : "vs " + name(b)}`,
  });
  const gameId = events(rc, "FogSkirm", "GameCreated")[0].gameId;
  st[`fog_${id}`] = gameId.toString();
  L.saveState(ALL);
  const e1 = await L.encrypt("FogSkirm", b.address, [["8", traps1[0]], ["8", traps1[1]]]);
  await L.send("FogSkirm", b, "joinGame", [gameId, e1.handles[0], e1.handles[1], e1.inputProof], { note: `${id} game ${gameId}` });
  const players = [a, b];
  const pos = [2, 22];
  const visited = [new Set(), new Set()];
  await L.waitFor(`${id} joined`, () => fog.getGame(gameId), (g) => Number(g.status) >= 2);
  for (let n = 0; n < 40; n++) {
    const g = await fog.getGame(gameId);
    const status = Number(g.status);
    if (status === 3) break;
    if (status !== 2) throw new Error(`${id} status ${status}`);
    const round = Number(g.round);
    if (g.awaitingReveal) {
      const rr = await L.sendProof("FogSkirm", players[round % 2], "finalizeRound", [gameId], () => fog.roundHandles(gameId), { note: `${id} r${round}` });
      const o = events(rr, "FogSkirm", "RoundRevealed")[0];
      if (o) console.log(`  fog ${id} round ${round}: trapHit=${o.trapHit} vialTaken=${o.vialTaken} winner=${o.winner}`);
      await L.waitFor(`${id} past r${round}`, () => fog.getGame(gameId), (x) => Number(x.status) === 3 || (Number(x.round) > round && !x.awaitingReveal));
      continue;
    }
    const timeoutNow = timeoutRound && round >= timeoutRound;
    const sides = (timeoutNow ? [0] : [0, 1]).filter((s) => !g.moved[s]);
    await Promise.all(
      sides.map(async (side) => {
        let tile = pos[side];
        let carrying = false;
        try {
          const v = await fog.playerView(gameId, side);
          const out = await L.userDecrypt(players[side], "FogSkirm", [v.tile, v.carrying]);
          const get = (h) => Object.entries(out).find(([k]) => k.toLowerCase() === h.toLowerCase())?.[1];
          tile = Number(get(v.tile));
          carrying = Boolean(get(v.carrying));
        } catch (e) {
          console.log(`  fog ${id} side ${side} userDecrypt fallback: ${String(e.message).slice(0, 80)}`);
        }
        const dir = decide(side, tile, carrying, visited[side]);
        const enc = await L.encrypt("FogSkirm", players[side].address, [["8", dir]]);
        await L.send("FogSkirm", players[side], "submitMove", [gameId, enc.handles[0], enc.inputProof], {
          ...MOVE_GAS,
          note: `${id} r${round} side ${side} (at ${tile}${carrying ? " carrying" : ""}) dir ${dir}`,
        });
        pos[side] = step(tile, dir);
      }),
    );
    if (timeoutNow) {
      const g2 = await fog.getGame(gameId);
      await waitUntil(Number(g2.deadline) + 2, `${id} move deadline`);
      await L.send("FogSkirm", a, "claimTimeout", [gameId], { note: `${id} r${round}: ${name(b)} did not move` });
      break;
    }
    await L.waitFor(`${id} r${round} both moved`, () => fog.getGame(gameId), (x) => x.awaitingReveal || Number(x.status) === 3 || Number(x.round) > round);
  }
  const g = await L.waitFor(`${id} ended`, () => fog.getGame(gameId), (x) => Number(x.status) === 3);
  if (!g.revealed) {
    await L.sendProof("FogSkirm", W[3], "finalizeGameReveal", [gameId], () => fog.revealHandles(gameId), { note: `${id} game reveal` });
  }
  flow(`FogSkirm ${id}`, "complete", `game ${gameId}: winner ${g.winner} reason ${["None", "Delivered", "MaxRounds", "Timeout"][Number(g.endReason)]} rounds ${g.roundsPlayed}`);
}

// ------------------------------------------------------------------ main
const STATUS_SM = ["None", "Open", "Locked", "Revealing", "Revealed", "Forfeited", "Cancelled", "Settled"];
async function main() {
  const refresher = setInterval(() => L.refreshFees().catch(() => {}), 60000);
  await L.refreshFees();
  await L.relayer();
  const [w0, w1, w2, w3, w4, w5, w6, w7, w8, w9] = W;
  const SM = L.contract("SkirmMatch");
  const m = { M1: key("m1"), M2: key("m2"), M3: key("m3"), M4: key("m4") };
  const offKey = key("offchain-ranked-1");
  st.matches = m;
  st.offKey = offKey;
  L.saveState(ALL);
  const t0 = await now();

  // Stage A: faucet, ladder registration, benchmark commits.
  console.log("== stage A");
  const benchRefs = [1, 2, 3].map((i) => ethers.keccak256(ethers.toUtf8Bytes(`skirm-skill:sim-${RUN}-${i}:1`)));
  st.benchRefs = benchRefs;
  L.saveState(ALL);
  const ladder = L.contract("PrivateLadder");
  await Promise.all([
    guard("cSKIRM faucet", claimAll),
    guard("PrivateLadder register", async () => {
      await Promise.all(W.map(async (w) => (await ladder.playerOf(w.address)).registered || L.send("PrivateLadder", w, "register", [])));
    }),
    guard("BenchmarkSeeds commit", async () => {
      for (const [i, ref] of benchRefs.entries()) {
        const b = await L.contract("BenchmarkSeeds").getBenchmark(ref);
        if (Number(b.status) === 0) await L.send("BenchmarkSeeds", D, "commit", [ref, ethers.sha256(ethers.toUtf8Bytes(`prompt ${RUN} ${i}`))], { note: `skill sim-${i + 1} v1` });
      }
    }),
  ]);

  // Stage B: everything except the auctions, concurrently, with per-wallet transaction queues.
  console.log("== stage B");
  const created = { M1: signal(), M2: signal() };
  // settled[M] resolves true once the match is Settled/Forfeited on chain, false if its flow stopped.
  const settled = { M1: signal(), M2: signal(), M3: signal(), M4: signal() };
  const closedOk = async (id, label) => {
    const x = await L.waitFor(`${label} closed`, () => SM.getMatch(id), (mm) => [5, 6, 7].includes(Number(mm.status)));
    return STATUS_SM[Number(x.status)];
  };

  // M4 first, so agent6's seal is the first thing in its queue (forfeit flow; 1500 s lock window).
  const skirm = (async () => {
    const lock = 1800;
    await Promise.all([
      guard("SkirmMatch M4", async () => {
        await L.send("SkirmMatch", w6, "createMatch", [m.M4, w6.address, w7.address, 1500, 10n * U], { note: "M4 staked, 1500s lock" });
        await approve(w6, "SkirmMatch");
        await L.waitFor("M4 Open", () => SM.getMatch(m.M4), (x) => Number(x.status) === 1);
        await seal(m.M4, 0, w6, 12n * U, "M4");
        const info = await L.waitFor("M4 side 0 locked", () => SM.getMatch(m.M4), (x) => x.locked[0]);
        await waitUntil(Number(info.lockDeadline) + 2, "M4 lock deadline");
        await L.send("SkirmMatch", w8, "forfeit", [m.M4], { note: "M4 agent7 never sealed: agent6 wins by forfeit, stake back" });
        const s = await closedOk(m.M4, "M4");
        settled.M4.fire(s === "Forfeited");
        flow("SkirmMatch M4", "complete", `only side 0 sealed; forfeit after the 1500s lock -> ${s}`);
      }),
      guard("SkirmMatch M1", async () => {
        await L.send("SkirmMatch", w0, "createMatch", [m.M1, w0.address, w1.address, lock, 10n * U], { note: "M1 staked min 10" });
        created.M1.fire();
        await Promise.all([approve(w0, "SkirmMatch"), approve(w1, "SkirmMatch")]);
        await L.waitFor("M1 Open", () => SM.getMatch(m.M1), (x) => Number(x.status) === 1);
        await Promise.all([seal(m.M1, 0, w0, 25n * U, "M1"), seal(m.M1, 1, w1, 20n * U, "M1")]);
        await revealMatch(m.M1, w7, "M1");
        await drop(m.M1, 0, w5, "M1");
        await L.send("SkirmMatch", D, "settle", [m.M1, 0, logHash()], { note: "M1 winner side 0" });
        settled.M1.fire((await closedOk(m.M1, "M1")) === "Settled");
        flow("SkirmMatch M1", "complete", "staked; sealed, revealed, drop 0 opened, settled (agent0 wins)");
      }),
      guard("SkirmMatch M2", async () => {
        await L.send("SkirmMatch", w3, "createMatch", [m.M2, w2.address, w3.address, lock, 10n * U], { note: "M2 staked min 10" });
        created.M2.fire();
        await Promise.all([approve(w2, "SkirmMatch"), approve(w3, "SkirmMatch")]);
        await L.waitFor("M2 Open", () => SM.getMatch(m.M2), (x) => Number(x.status) === 1);
        await Promise.all([seal(m.M2, 0, w2, 15n * U, "M2"), seal(m.M2, 1, w3, 5n * U, "M2 (stake below min)")]);
        await revealMatch(m.M2, w2, "M2");
        await L.send("SkirmMatch", D, "settle", [m.M2, 1, logHash()], { note: "M2 winner side 1" });
        settled.M2.fire((await closedOk(m.M2, "M2")) === "Settled");
        flow("SkirmMatch M2", "complete", "staked, side 1 under-staked (stakeOk false => both refunded); settled side 1");
      }),
      guard("SkirmMatch M3", async () => {
        await L.send("SkirmMatch", w4, "createMatch", [m.M3, w4.address, w5.address, lock, 0], { note: "M3 unstaked" });
        await L.waitFor("M3 Open", () => SM.getMatch(m.M3), (x) => Number(x.status) === 1);
        await Promise.all([seal(m.M3, 0, w4, 0n, "M3"), seal(m.M3, 1, w5, 0n, "M3")]);
        await revealMatch(m.M3, w9, "M3");
        await L.send("SkirmMatch", D, "settle", [m.M3, 255, logHash()], { note: "M3 draw" });
        settled.M3.fire((await closedOk(m.M3, "M3")) === "Settled");
        flow("SkirmMatch M3", "complete", "unstaked; sealed, revealed, settled as a draw");
      }),
    ]);
    // Unblock dependants of a stopped match flow (signals fire once; a stopped flow yields false).
    for (const sgn of Object.values(created)) sgn.fire();
    for (const sgn of Object.values(settled)) sgn.fire(false);
  })();

  const cskirm = guard("cSKIRM transfers", async () => {
    await Promise.all([transfer(w0, w1, 25n * U), transfer(w2, w3, 30n * U), transfer(w4, w5, 15n * U), transfer(w6, w7, 20n * U), transfer(w8, w9, 40n * U)]);
    await transfer(w9, w0, 10n * U);
    await transfer(w1, w8, 5n * U);
    flow("cSKIRM transfers", "complete", "7 confidential transfers");
  });

  const predictions = guard("MatchPredictions", async () => {
    const MP = L.contract("MatchPredictions");
    const closesAt = (await now()) + 3600;
    await Promise.all([created.M1, created.M2]);
    for (const [k, label] of [
      [m.M1, "P1 on M1"],
      [m.M2, "P2 on M2"],
      [offKey, "P3 off-chain match"],
    ]) {
      if (Number((await MP.getMarket(k)).status) === 0) await L.send("MatchPredictions", D, "openMarket", [k, closesAt], { note: label });
    }
    const bets = {
      P1: [m.M1, [[w4, false, 30n], [w5, true, 20n], [w6, false, 10n], [w7, true, 40n], [w8, false, 25n]]],
      P2: [m.M2, [[w0, true, 15n], [w1, false, 10n], [w9, true, 35n], [w5, false, 5n]]],
      P3: [offKey, [[w2, false, 20n], [w3, true, 20n], [w6, true, 10n]]],
    };
    await Promise.all(
      Object.entries(bets).map(([pid, [k, list]]) =>
        guard(`MatchPredictions ${pid}`, async () => {
          await L.waitFor(`${pid} Open`, () => MP.getMarket(k), (x) => Number(x.status) === 1);
          await Promise.all(
            list.map(async ([w, backsB, amt]) => {
              await approve(w, "MatchPredictions");
              const enc = await L.encrypt("MatchPredictions", w.address, [["bool", backsB], ["64", amt * U]]);
              await L.send("MatchPredictions", w, "predict", [k, enc.handles[0], enc.handles[1], enc.inputProof], { note: `${pid} sealed side+amount` });
            }),
          );
          await L.waitFor(`${pid} ${list.length} predictors`, () => MP.getMarket(k), (x) => Number(x.predictors) >= list.length);
          await L.send("MatchPredictions", D, "close", [k], { note: pid });
          await L.waitFor(`${pid} Closed`, () => MP.getMarket(k), (x) => Number(x.status) === 2);
          const rr = await L.sendProof("MatchPredictions", list[0][0], "revealTotals", [k], () => MP.totalHandles(k), { note: pid });
          await L.waitFor(`${pid} Revealed`, () => MP.getMarket(k), (x) => Number(x.status) === 3);
          const t = events(rr, "MatchPredictions", "TotalsRevealed")[0];
          console.log(`  ${pid} totals A=${Number(t.totalA) / 1e6} B=${Number(t.totalB) / 1e6}`);
          if (pid === "P3") await L.send("MatchPredictions", D, "resolve", [k, 0], { note: "P3 operator: team A won" });
          else {
            const ok = await settled[pid === "P1" ? "M1" : "M2"];
            if (!ok) throw new Error(`${pid}: its SkirmMatch never settled`);
            await L.send("MatchPredictions", w9, "resolve", [k, 0], { note: `${pid} winner read from SkirmMatch` });
          }
          const mk = await L.waitFor(`${pid} Resolved`, () => MP.getMarket(k), (x) => Number(x.status) === 4);
          await Promise.all(list.map(([w]) => L.send("MatchPredictions", w, "claim", [k], { note: pid })));
          flow(`MatchPredictions ${pid}`, "complete", `status ${["None", "Open", "Closed", "Revealed", "Resolved", "Void"][Number(mk.status)]} winner ${mk.winner} totals ${Number(t.totalA) / 1e6}/${Number(t.totalB) / 1e6}`);
        }),
      ),
    );
  });

  const fogs = Promise.all([
    guard("FogSkirm G1", () => fogGame("G1", w1, w2)),
    guard("FogSkirm G2", () => fogGame("G2", w5, w6, { open: true })),
    guard("FogSkirm G3", () => fogGame("G3", w8, w9, { timeoutRound: 3, moveWindow: 120 })),
    guard("FogSkirm G4", async () => {
      const e = await L.encrypt("FogSkirm", w7.address, [["8", 12], ["8", 17]]);
      const rc = await L.send("FogSkirm", w7, "createGame", [ethers.ZeroAddress, 300, e.handles[0], e.handles[1], e.inputProof], { note: "G4 open seat" });
      const gid = events(rc, "FogSkirm", "GameCreated")[0].gameId;
      await L.waitFor("G4 created", () => L.contract("FogSkirm").getGame(gid), (g) => Number(g.status) === 1);
      await L.send("FogSkirm", w7, "cancelGame", [gid], { note: `G4 game ${gid} nobody joined` });
      flow("FogSkirm G4", "complete", `game ${gid} created and cancelled`);
    }),
  ]);

  const bench = guard("BenchmarkSeeds", async () => {
    const BS = L.contract("BenchmarkSeeds");
    try {
      const h = await BS.seedHandle(benchRefs[0]);
      const out = await L.userDecrypt(D, "BenchmarkSeeds", [h]);
      console.log(`  operator user-decrypted seed 1 (sealed): ${Object.values(out)[0]}`);
    } catch (e) {
      console.log(`  operator seed user-decrypt skipped: ${String(e.message).slice(0, 100)}`);
    }
    const finishers = [w3, w6];
    for (const i of [0, 1]) {
      const ref = benchRefs[i];
      const resultsHash = ethers.keccak256(ethers.concat(Array.from({ length: 6 }, () => ethers.randomBytes(32))));
      await L.waitFor(`bench ${i + 1} Committed`, () => BS.getBenchmark(ref), (x) => Number(x.status) === 1);
      await L.send("BenchmarkSeeds", D, "publish", [ref, resultsHash, 4000 + rand(5000)], { note: `skill sim-${i + 1}` });
      await L.waitFor(`bench ${i + 1} Publishing`, () => BS.getBenchmark(ref), (x) => Number(x.status) === 2);
      await L.sendProof("BenchmarkSeeds", finishers[i], "finalize", [ref], async () => [await BS.seedHandle(ref)], { note: `skill sim-${i + 1}` });
      await L.waitFor(`bench ${i + 1} Finalized`, () => BS.getBenchmark(ref), (x) => Number(x.status) === 3);
      const picks = await BS.seedsOf(ref);
      console.log(`  bench ${i + 1} picks ${picks.join(",")}`);
    }
    const b3 = await BS.getBenchmark(benchRefs[2]);
    st.pendingSeeds = [{ skillRef: benchRefs[2], label: `sim-${RUN}-3`, status: Number(b3.status), revealDeadline: Number(b3.revealDeadline), revealDeadlineIso: new Date(Number(b3.revealDeadline) * 1000).toISOString() }];
    L.saveState(ALL);
    flow("BenchmarkSeeds", "complete", `3 committed, 2 published and finalized; #3 left sealed (forceReveal from ${st.pendingSeeds[0].revealDeadlineIso})`);
  });

  const ladderFlow = guard("PrivateLadder", async () => {
    // Operator-reported off-chain ranked matches.
    const off = [
      ["r1", w8, w9, 0],
      ["r2", w6, w2, 0],
      ["r3", w7, w4, 1],
      ["r4", w3, w5, 255],
      ["r5", w9, w0, 0],
      ["r6", w1, w8, 1],
      ["r7", w2, w7, 1],
    ];
    for (const [k, a, b, win] of off) await L.send("PrivateLadder", D, "report", [key(`ladder-${k}`), a.address, b.address, win], { note: `off-chain ${name(a)} v ${name(b)} winner ${win}` });
    await L.send("PrivateLadder", D, "isCloseMatch", [w0.address, w1.address], { note: "agent0/agent1" });
    await L.send("PrivateLadder", D, "isCloseMatch", [w8.address, w9.address], { note: "agent8/agent9" });
    // Sealed SkirmMatch results, reported by anyone once settled/forfeited (skipped if that match stopped).
    const chain = [
      ["M1", w0, w1, w4],
      ["M2", w2, w3, w5],
      ["M3", w4, w5, w6],
      ["M4", w6, w7, w9],
    ];
    let reported = 0;
    await Promise.all(
      chain.map(async ([mid, a, b, reporter]) => {
        if (!(await settled[mid])) return console.log(`  ladder: ${mid} did not settle, not reported`);
        if (await ladder.reported(m[mid])) return;
        await L.send("PrivateLadder", reporter, "report", [m[mid], a.address, b.address, 0], { note: `${mid} from SkirmMatch` });
        reported++;
      }),
    );
    // Reveal every pending tier (each agent submits its own KMS-proven tier), sequentially after the reports.
    await L.sleep(15000);
    let n = 0;
    for (const w of W) {
      if (!(await ladder.playerOf(w.address)).tierPending) continue;
      try {
        await L.sendProof("PrivateLadder", w, "revealTier", [w.address], async () => [await ladder.tierHandle(w.address)]);
        n++;
      } catch (e) {
        console.log(`  revealTier ${name(w)} stopped: ${String(e.message).slice(0, 140)}`);
      }
    }
    flow("PrivateLadder", "complete", `10 registered, ${off.length} operator reports + ${reported} on-chain reports, 2 close checks, ${n} tiers revealed`);
  });

  await Promise.all([cskirm, skirm, predictions, fogs, bench, ladderFlow]);

  // Stage C: sealed-bid auctions, with every wallet idle so the bidding window is not missed.
  console.log("== stage C (auctions)");
  await guard("SkillAuction", async () => {
    const SA = L.contract("SkillAuction");
    const specs = [
      ["A1", w0, { reserve: 5n }, [[w3, [30n]], [w6, [22n]], [w9, [10n, 18n]]]],
      ["A2", w4, { sealed: 20n }, [[w1, [15n]], [w7, [35n]], [w8, [25n]]]],
      ["A3", w8, { reserve: 500n }, [[w2, [40n]], [w5, [60n]]]],
    ];
    await Promise.all(specs.flatMap(([, , , bids]) => bids.map(([w]) => approve(w, "SkillAuction"))));
    const endTime = (await now()) + 900;
    st.auctionEndTime = endTime;
    L.saveState(ALL);
    await Promise.all(
      specs.map(([aid, seller, res, bids]) =>
        guard(`SkillAuction ${aid}`, async () => {
          const ref = ethers.keccak256(ethers.toUtf8Bytes(`skirm-skill:sim-${RUN}-${aid}:1`));
          let rc;
          if (res.sealed) {
            const enc = await L.encrypt("SkillAuction", seller.address, [["64", res.sealed * U]]);
            rc = await L.send("SkillAuction", seller, "createAuctionSealedReserve", [ref, endTime, enc.handles[0], enc.inputProof], { note: `${aid} sealed reserve` });
          } else rc = await L.send("SkillAuction", seller, "createAuction", [ref, endTime, res.reserve * U], { note: `${aid} reserve ${res.reserve}` });
          const auctionId = events(rc, "SkillAuction", "AuctionCreated")[0].auctionId;
          st[`auction_${aid}`] = auctionId.toString();
          L.saveState(ALL);
          await L.waitFor(`${aid} Open`, () => SA.getAuction(auctionId), (x) => Number(x.status) === 1);
          await Promise.all(
            bids.map(async ([w, amounts]) => {
              for (const a of amounts) {
                const enc = await L.encrypt("SkillAuction", w.address, [["64", a * U]]);
                await L.send("SkillAuction", w, "bid", [auctionId, enc.handles[0], enc.inputProof], { note: `${aid} #${auctionId} ${amounts.length > 1 ? "raise" : "sealed bid"}` });
              }
            }),
          );
          await waitUntil(endTime + 2, `${aid} end`);
          await L.send("SkillAuction", bids[0][0], "close", [auctionId], { note: aid });
          await L.waitFor(`${aid} Closing`, () => SA.getAuction(auctionId), (x) => Number(x.status) === 2);
          // Run 3 lesson: a lagging RPC node can still see Open at estimate; wait two blocks first.
          await new Promise((r) => setTimeout(r, 30000));
          await L.sendProof("SkillAuction", seller, "finalize", [auctionId], () => SA.revealHandles(auctionId), { note: aid });
          const a = await L.waitFor(`${aid} finalized`, () => SA.getAuction(auctionId), (x) => Number(x.status) >= 3);
          for (const [w] of bids) await L.send("SkillAuction", w, "refund", [auctionId, w.address], { note: `${aid} ${Number(a.status) === 3 && a.winner === w.address ? "winner change" : "loser refund"}` });
          flow(`SkillAuction ${aid}`, "complete", Number(a.status) === 3 ? `#${auctionId} won by ${name(W.find((x) => x.address === a.winner))} at ${Number(a.price) / 1e6} cSKIRM; ${a.bidders} bidders` : `#${auctionId} failed (reserve not met); all refunded`);
        }),
      ),
    );
  });
  clearInterval(refresher);

  // Final confidential balances (user decryption, no transactions).
  const c = L.contract("ConfidentialSkirmCredits");
  st.balances = {};
  for (const w of W) {
    try {
      const h = await c.confidentialBalanceOf(w.address);
      const out = await L.userDecrypt(w, "ConfidentialSkirmCredits", [h]);
      st.balances[name(w)] = Number(Object.values(out)[0]) / 1e6;
    } catch (e) {
      st.balances[name(w)] = `n/a (${String(e.message).slice(0, 60)})`;
    }
  }
  L.saveState(ALL);
  console.log("balances", st.balances);
  console.log("elapsed", (await now()) - t0, "s");
}

module.exports = main;
if (require.main === module) main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error("FATAL", e);
    process.exit(1);
  });
