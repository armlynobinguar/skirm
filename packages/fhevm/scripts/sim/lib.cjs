// Shared helpers for the multi-agent Sepolia simulation (see README.md in this folder).
// Requiring this file sends nothing and reads no key: the RPC client, the deployer wallet and the
// run folder are all created lazily, on first use.
const path = require("path");
const fs = require("fs");
const ethers = require("ethers");
const dotenv = require("dotenv");

const FHEVM = path.resolve(__dirname, "..", "..");
const RUNS = path.join(FHEVM, "sim-runs");

// packages/fhevm/.env is loaded at runtime, like hardhat.config.ts does; process env wins.
let _env;
function env() {
  if (!_env) {
    const file = path.join(FHEVM, ".env");
    _env = { ...(fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {}), ...process.env };
  }
  return _env;
}
const rpcUrl = () => env().SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Run 3 lesson 1: retry every read (eth_call, estimateGas, getBalance, receipts, blocks) on RPC
// timeouts / 429 / 5xx. Broadcasts are not retried here (a resend could double-submit).
function isTransientRpc(e) {
  if (!e) return false;
  if (e.code === "CALL_EXCEPTION" || e.code === "INSUFFICIENT_FUNDS" || e.code === "NONCE_EXPIRED" || e.code === "REPLACEMENT_UNDERPRICED") return false;
  const m = `${e.code || ""} ${e.shortMessage || ""} ${e.message || ""} ${e?.info?.responseStatus || ""} ${e?.error?.message || ""}`;
  if (/revert/i.test(m)) return false;
  return /TIMEOUT|SERVER_ERROR|NETWORK_ERROR|timeout|timed out|429|too many requests|rate.?limit|\b5\d\d\b|bad gateway|service unavailable|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|missing response|fetch failed/i.test(m);
}
class RetryProvider extends ethers.JsonRpcProvider {
  async send(method, params) {
    for (let i = 0; ; i++) {
      try {
        return await super.send(method, params);
      } catch (e) {
        if (method === "eth_sendRawTransaction" || i >= 7 || !isTransientRpc(e)) throw e;
        console.log(`  rpc retry ${method} (${i + 1}): ${String(e.shortMessage || e.message).slice(0, 100)}`);
        await sleep(Math.min(30000, 3000 * 2 ** i));
      }
    }
  }
}
let _provider, _deployer;
function getProvider() {
  return (_provider ??= new RetryProvider(rpcUrl(), 11155111, { staticNetwork: true }));
}
function getDeployer() {
  if (!_deployer) {
    const pk = env().DEPLOYER_PRIVATE_KEY;
    if (!pk) throw new Error("DEPLOYER_PRIVATE_KEY is not set (packages/fhevm/.env or the environment)");
    _deployer = new ethers.Wallet(pk, getProvider());
  }
  return _deployer;
}

// Addresses from deployments/sepolia.json; ABIs from the Hardhat artifacts when compiled, else from
// generated/index.ts (the export written by scripts/export.ts, which is JSON inside a TS module).
const NAMES = ["ConfidentialSkirmCredits", "SkirmMatch", "FogSkirm", "SkillAuction", "BenchmarkSeeds", "MatchPredictions", "PrivateLadder"];
const ADDR = JSON.parse(fs.readFileSync(path.join(FHEVM, "deployments", "sepolia.json"), "utf8")).contracts;
for (const n of NAMES) if (!ADDR[n]?.address) throw new Error(`deployments/sepolia.json has no ${n}`);
let _generated;
function generatedAbi(name) {
  _generated ??= fs.readFileSync(path.join(FHEVM, "generated", "index.ts"), "utf8");
  const m = new RegExp(`export const ${name}Abi = (\\[[\\s\\S]*?\\n\\]) as const;`).exec(_generated);
  if (!m) throw new Error(`generated/index.ts has no ${name}Abi (run npm run export -w @skirm/fhevm)`);
  return JSON.parse(m[1]);
}
function loadAbi(name) {
  const artifact = path.join(FHEVM, "artifacts", "contracts", `${name}.sol`, `${name}.json`);
  if (fs.existsSync(artifact)) return JSON.parse(fs.readFileSync(artifact, "utf8")).abi;
  return generatedAbi(name);
}
const ABI = {};
for (const n of NAMES) ABI[n] = loadAbi(n);
const SHORT = { ConfidentialSkirmCredits: "cSKIRM", SkirmMatch: "SkirmMatch", FogSkirm: "FogSkirm", SkillAuction: "SkillAuction", BenchmarkSeeds: "BenchmarkSeeds", MatchPredictions: "MatchPredictions", PrivateLadder: "PrivateLadder" };

function contract(name, signer) {
  return new ethers.Contract(ADDR[name].address, ABI[name], signer || getProvider());
}

// Each run lives in packages/fhevm/sim-runs/<runId>/ (git-ignored): wallets.json (the agents' keys),
// state.json, activity.csv and one .log per script. The run id comes from --run=<id> or SIM_RUN_ID;
// setup.cjs starts a new one when neither is given, and the other scripts default to the latest.
const LATEST = path.join(RUNS, "LATEST");
const argRun = () => process.argv.find((a) => a.startsWith("--run="))?.slice(6);
let _runDir;
function runDir({ create = false } = {}) {
  if (_runDir) return _runDir;
  let id = argRun() || process.env.SIM_RUN_ID;
  if (!id && !create && fs.existsSync(LATEST)) id = fs.readFileSync(LATEST, "utf8").trim();
  if (!id && create) id = Date.now().toString(36);
  if (!id) throw new Error("no simulation run: start one with npm run sim:setup, or pass --run=<id>");
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`bad run id ${id}`);
  const dir = path.join(RUNS, id);
  if (!create && !fs.existsSync(dir)) throw new Error(`no run folder ${dir}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(LATEST, id);
  _runDir = dir;
  teeConsole(dir);
  console.log(`run ${id}: ${dir}`);
  return dir;
}
const runId = () => path.basename(runDir());
/** Copies console output to <runDir>/<script>.log (no keys are ever printed). */
function teeConsole(dir) {
  const file = path.join(dir, `${path.basename(require.main?.filename || "script", ".cjs")}.log`);
  for (const k of ["log", "error"]) {
    const orig = console[k].bind(console);
    console[k] = (...a) => {
      orig(...a);
      try {
        fs.appendFileSync(file, a.map((x) => (typeof x === "string" ? x : require("util").inspect(x, { depth: 4 }))).join(" ") + "\n");
      } catch {}
    };
  }
}
const walletsFile = () => path.join(runDir(), "wallets.json");
function loadWallets() {
  const f = walletsFile();
  if (!fs.existsSync(f)) return [];
  return JSON.parse(fs.readFileSync(f, "utf8")).map((w) => new ethers.Wallet(w.privateKey, getProvider()));
}

// Fees: tiny tip, modest cap (Sepolia base fee is ~0.0006 gwei).
let FEES = { maxFeePerGas: ethers.parseUnits("0.05", "gwei"), maxPriorityFeePerGas: ethers.parseUnits("0.002", "gwei") };
async function refreshFees() {
  const b = await getProvider().getBlock("latest");
  const base = b.baseFeePerGas ?? 0n;
  const tip = ethers.parseUnits("0.002", "gwei");
  let max = base * 3n + tip;
  const floor = ethers.parseUnits("0.02", "gwei");
  if (max < floor) max = floor;
  FEES = { maxFeePerGas: max, maxPriorityFeePerGas: tip };
  return { base, ...FEES };
}

const csvFile = () => {
  const f = path.join(runDir(), "activity.csv");
  if (!fs.existsSync(f)) fs.writeFileSync(f, "timestamp,wallet,contract,function,tx_hash,status,gas_used,note\n");
  return f;
};
// Run 3 lesson 6: RFC-4180 quoting, so signatures like confidentialTransfer(address,bytes32,bytes) stay one field.
const csvField = (v) => {
  const s = String(v ?? "");
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
function logRow(wallet, cname, fn, hash, status, gas, note) {
  const line = [new Date().toISOString(), wallet, SHORT[cname] || cname, fn, hash || "", status, gas ?? "", (note || "").replace(/[\r\n]+/g, " ").slice(0, 240)].map(csvField).join(",");
  fs.appendFileSync(csvFile(), line + "\n");
}

/** Sends c[fn](...args) from signer, waits for the receipt, logs it. Returns receipt (or throws). */
const _locks = new Map();
function withLock(addr, f) {
  const prev = _locks.get(addr) || Promise.resolve();
  const next = prev.then(f, f);
  _locks.set(addr, next.catch(() => {}));
  return next;
}
function send(name, signer, fn, args, opts = {}) {
  return withLock(signer.address, () => _send(name, signer, fn, args, opts));
}
async function _send(name, signer, fn, args, opts = {}) {
  const c = contract(name, signer);
  const who = signer.address;
  let lastErr;
  for (let attempt = 0; attempt < 5; attempt++) {
    // Estimate on every attempt: state may have changed (e.g. the rival's move landed first and this
    // move now resolves the round, which needs far more gas).
    let gasLimit;
    try {
      const est = await c.getFunction(fn).estimateGas(...args);
      gasLimit = opts.gasMul ? (est * BigInt(Math.round(opts.gasMul * 100))) / 100n : (est * 13n) / 10n + 20000n;
      if (opts.minGas && gasLimit < opts.minGas) gasLimit = opts.minGas;
      if (opts.maxGas && gasLimit > opts.maxGas) gasLimit = opts.maxGas;
    } catch (e) {
      const msg = decodeErr(name, e);
      const transient = /timeout|ECONNRESET|socket|network|503|502|429|rate|missing response/i.test(msg) && !/^[A-Z][A-Za-z]+\(/.test(msg);
      // KMSInvalidSigner: the proof itself is bad; the caller fetches a fresh one, so don't burn time here.
      if (/0x6475522d|KMSInvalidSigner/i.test(msg)) {
        logRow(who, name, fn, "", "estimate-reverted", "", `KMSInvalidSigner; ${msg}`);
        const err = new Error(`${SHORT[name]}.${fn} from ${who.slice(0, 8)} reverted at estimate: KMSInvalidSigner ${msg}`);
        err.kmsInvalid = true;
        throw err;
      }
      // A revert can be a stale read from a load-balanced RPC right after our previous tx: retry twice.
      // Run 3: a WrongStatus/stale revert right after our own state change can persist ~30 s on the load-balanced RPC.
      if ((transient && attempt < 3) || (!transient && attempt < 4)) {
        console.log(`  estimate retry ${SHORT[name]}.${fn}: ${msg}`);
        await sleep(5000 * (attempt + 1));
        continue;
      }
      logRow(who, name, fn, "", "estimate-reverted", "", msg);
      throw new Error(`${SHORT[name]}.${fn} from ${who.slice(0, 8)} reverted at estimate: ${msg}`);
    }
    let hash;
    try {
      const tx = await c.getFunction(fn)(...args, { ...FEES, gasLimit, ...(opts.value ? { value: opts.value } : {}) });
      hash = tx.hash;
      const r = await tx.wait(1, 300000);
      logRow(who, name, fn, tx.hash, "success", r.gasUsed.toString(), opts.note);
      console.log(`  ok  ${SHORT[name]}.${fn} ${who.slice(0, 8)} ${tx.hash} gas=${r.gasUsed}${opts.note ? " " + opts.note : ""}`);
      return r;
    } catch (e) {
      lastErr = e;
      const m = String(e.shortMessage || e.message);
      if (e.receipt) {
        logRow(who, name, fn, e.receipt.hash, "reverted", e.receipt.gasUsed.toString(), `gasLimit ${gasLimit}; ${opts.note || ""}`);
        console.log(`  FAIL ${SHORT[name]}.${fn} ${who.slice(0, 8)} ${e.receipt.hash} gasUsed=${e.receipt.gasUsed}/${gasLimit}; re-estimating`);
      } else console.log(`  retry ${SHORT[name]}.${fn}${hash ? " " + hash : ""}: ${m.slice(0, 160)}`);
      await sleep(4000 * (attempt + 1));
      await refreshFees();
    }
  }
  throw lastErr;
}

function sendEth(from, to, value, note, fees) {
  return withLock(from.address, () => _sendEth(from, to, value, note, fees));
}
async function _sendEth(from, to, value, note, fees) {
  // Run 3 lesson 3: value sent to a fresh address costs more than 21000 on Sepolia, so always
  // eth_estimateGas and add 25% headroom (unused gas is not charged).
  const gasLimit = await ethGasLimit(from.address, to, value);
  const tx = await from.sendTransaction({ to, value, ...(fees || FEES), gasLimit });
  const r = await tx.wait(1, 300000);
  logRow(from.address, "ETH", "transfer", tx.hash, r.status === 1 ? "success" : "failed", r.gasUsed.toString(), note);
  return r;
}

async function ethGasLimit(from, to, value) {
  const est = await getProvider().estimateGas({ from, to, value });
  return (est * 125n) / 100n;
}

function decodeErr(name, e) {
  const data = e?.data || e?.info?.error?.data || e?.error?.data;
  if (data && typeof data === "string") {
    for (const n of [name, ...NAMES]) {
      try {
        const p = contract(n).interface.parseError(data);
        if (p) return `${p.name}(${p.args.map(String).join(";")})`;
      } catch {}
    }
    return `data ${data.slice(0, 74)}`;
  }
  return String(e?.shortMessage || e?.message || e).slice(0, 200);
}

// Relayer (Zama) node SDK, created once.
let _inst;
async function relayer() {
  if (!_inst) {
    const sdk = require("@zama-fhe/relayer-sdk/node");
    _inst = await sdk.createInstance({ ...sdk.SepoliaConfig, network: rpcUrl() });
  }
  return _inst;
}
async function withRetry(label, f, tries = 6) {
  let err;
  for (let i = 0; i < tries; i++) {
    try {
      return await f();
    } catch (e) {
      err = e;
      console.log(`  relayer ${label} attempt ${i + 1} failed: ${String(e.message || e).slice(0, 160)}`);
      await sleep(5000 * (i + 1));
    }
  }
  throw err;
}
const hex = (v) => (typeof v === "string" ? v : ethers.hexlify(v));
/** spec: array of [kind, value], kind in bool|8|16|64 */
async function encrypt(cname, user, spec) {
  const inst = await relayer();
  return withRetry("encrypt", async () => {
    const input = inst.createEncryptedInput(ADDR[cname].address, user);
    for (const [k, v] of spec) {
      if (k === "bool") input.addBool(v);
      else if (k === "8") input.add8(v);
      else if (k === "16") input.add16(v);
      else if (k === "64") input.add64(v);
    }
    const r = await input.encrypt();
    return { handles: r.handles.map(hex), inputProof: hex(r.inputProof) };
  });
}
async function publicDecrypt(handles) {
  const inst = await relayer();
  // The coprocessor may need a little time after makePubliclyDecryptable.
  return withRetry("publicDecrypt", async () => {
    const r = await inst.publicDecrypt(handles.map(hex));
    return r;
  }, 10);
}
async function userDecrypt(wallet, cname, handles) {
  const inst = await relayer();
  return withRetry("userDecrypt", async () => {
    const { publicKey, privateKey } = inst.generateKeypair();
    const start = Math.floor(Date.now() / 1000);
    const contracts = [ADDR[cname].address];
    const eip = inst.createEIP712(publicKey, contracts, start, 1);
    const sig = await wallet.signTypedData(eip.domain, { UserDecryptRequestVerification: eip.types.UserDecryptRequestVerification }, eip.message);
    return inst.userDecrypt(handles.map((h) => ({ handle: h, contractAddress: contracts[0] })), privateKey, publicKey, sig.replace(/^0x/, ""), contracts, wallet.address, start, 1);
  }, 4);
}

const ZERO = /^0x0{64}$/i;
/** Run 3 lesson 2: reads lag behind our own txs on the load-balanced RPC and the relayer refuses
 *  zero handles, so `handles` may be an async getter that is polled until every handle is non-zero. */
async function liveHandles(label, handles) {
  if (typeof handles !== "function") {
    if (handles.some((h) => ZERO.test(hex(h)))) throw new Error(`${label}: zero handle passed`);
    return handles;
  }
  return waitFor(`${label} handles`, async () => [...(await handles())].map(hex), (hs) => hs.length > 0 && hs.every((h) => !ZERO.test(h)), 40);
}
/** Public-decrypts `handles` (array or async getter), then sends fn(...preArgs, clear, proof).
 *  Run 3 lesson 4: on KMSInvalidSigner (0x6475522d) fetches a fresh proof and resends, up to 3 tries. */
async function sendProof(name, signer, fn, preArgs, handles, opts = {}) {
  let err;
  for (let i = 0; i < 3; i++) {
    const hs = await liveHandles(`${SHORT[name]}.${fn}`, handles);
    const res = await publicDecrypt(hs);
    try {
      return await send(name, signer, fn, [...preArgs, res.abiEncodedClearValues, res.decryptionProof], { ...opts, note: `${opts.note || ""}${i ? ` (proof try ${i + 1})` : ""}` });
    } catch (e) {
      err = e;
      if (!e.kmsInvalid) throw e;
      console.log(`  KMSInvalidSigner on ${SHORT[name]}.${fn}; fresh proof (try ${i + 2})`);
      await sleep(8000);
    }
  }
  throw err;
}
/** Polls f() until pred(value) (load-balanced RPC can lag behind our own tx). */
async function waitFor(label, f, pred, tries = 20) {
  for (let i = 0; i < tries; i++) {
    const v = await f();
    if (pred(v)) return v;
    console.log(`  waiting for ${label} (stale read ${i + 1})`);
    await sleep(4000);
  }
  throw new Error(`timed out waiting for ${label}`);
}

const stateFile = () => path.join(runDir(), "state.json");
function loadState() {
  return fs.existsSync(stateFile()) ? JSON.parse(fs.readFileSync(stateFile(), "utf8")) : {};
}
function saveState(s) {
  fs.writeFileSync(stateFile(), JSON.stringify(s, (k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
}

module.exports = {
  ethers, ADDR, ABI, NAMES, SHORT, FHEVM, RUNS,
  get provider() { return getProvider(); },
  get deployer() { return getDeployer(); },
  get DIR() { return runDir(); },
  get WALLETS_FILE() { return walletsFile(); },
  runDir, runId, contract, loadWallets, refreshFees, getFees: () => FEES, send, sendEth, logRow, sleep, encrypt, publicDecrypt, userDecrypt, relayer, decodeErr, sendProof, waitFor, ethGasLimit, isTransientRpc, csvField, loadState, saveState,
};
