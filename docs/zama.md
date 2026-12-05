# skirm on Zama: what is sealed, the contracts, and how to check it

The confidential half of skirm in detail. For the short version, see the [README](../README.md).

- [Why this needs Zama](#why-this-needs-zama)
- [Try it on Sepolia](#try-it-on-sepolia)
- [Zama contracts on Sepolia](#zama-contracts-on-sepolia)
- [How fairness works](#how-fairness-works)
- [Test evidence](#test-evidence)
- [Run the Zama features locally](#run-the-zama-features-locally)

## Why this needs Zama

Each contract hides something a transparent chain would leak, and opens only what has to go public, with a KMS proof the contract checks (`FHE.checkSignatures`).

| Contract | Sealed (FHE ciphertext) | Still public, by design |
| --- | --- | --- |
| **`ConfidentialSkirmCredits`** (cSKIRM, ERC-7984) | Every balance and every transfer amount. Only the holder can decrypt its own balance. A short balance moves 0 instead of reverting, so a failed transfer leaks nothing. | That an address sent a transfer to another, and faucet claims |
| **`SkirmMatch`** | Both crews (agents, skills, talk tiers) until **both** players have locked; the match seed and supply-drop values until they open; every stake, the matched pot and every payout, forever (each only to its owner) | The players' addresses; after the reveal, both loadouts, the seed and each drop value; one "stake ok" yes/no per side; the winner and the match log hash |
| **`FogSkirm`** | Each player's traps, both scouts' positions, every move and the vial's tile during the game; your own pings only to you | Per round: "a trap went off", "the vial is carried", the winner. Everything opens for replay when the game ends |
| **`SkillAuction`** | Every bid and raise, the running leader and runner-up, an optional sealed reserve; a losing bid and its refund stay sealed forever | How many addresses bid, the winner and the clearing price (a public reserve, if chosen) |
| **`BenchmarkSeeds`** | A skill version's benchmark seed, drawn after its prompt hash is committed; only the operator can read it until the publish | The prompt hash, the results hash and the score (bound before the seed opens), then the seed itself |
| **`MatchPredictions`** | A spectator's side and stake (forever), the running pool split while betting is open, each payout | How many predictions, who predicted and who claimed, and the two totals after the close at tick 30 |
| **`PrivateLadder`** | Each player's exact rating (only the player can decrypt it), every rating step, and the operator's one-bit "close enough to pair?" answer | The tier (Bronze to Master), the match results reported to it, and that a pairing check happened |
| **`CosmeticDrops`** | The rarity of each earned cosmetic drop, drawn under FHE at grant time; only the player can decrypt it, skirm included, and an unopened drop stays sealed for good | That a drop was granted (every 5th ranked win), the odds table, and the roll and rarity of a drop its player opened (with the KMS proof) |

Every Zama screen marks values with the same 🔒 sealed / ✅ open badge and a **Who can see this?** panel, and shows each confidential wait as a step (Encrypting → Signing → Confirming → Decrypting) with a retry when the relayer is slow.

## Try it on Sepolia

Everything below runs on the live site, **[playskirm.xyz](https://playskirm.xyz)**, against the contracts on Sepolia.

1. **Wallet.** Install a browser wallet such as MetaMask, switch it to **Sepolia** and get a little Sepolia ETH for gas: the **Get started on Sepolia** checklist on the sign-in page sends some (once a day), or use any public Sepolia faucet.
2. **Sign in** at [playskirm.xyz](https://playskirm.xyz).
3. **Claim cSKIRM.** Open **Account → Credits** ([/account/credits](https://playskirm.xyz/account/credits)), press **Connect EVM wallet** (or **Switch to Sepolia**), then **Get 1,000 test credits**: the cSKIRM faucet, once every 24 hours. Press **Reveal** to user-decrypt your balance; nobody else can.
4. **Check fairness, no wallet needed.** Open [/verify?id=fixture-sealed-round](https://playskirm.xyz/verify?id=fixture-sealed-round) to see every sealed-round check on a labelled fixture (and `~wrong-seed`, `~wrong-drop`, `~wrong-crew`, `~wrong-log-hash`, `~edited-log` fail one each).
5. **Seal a PvP match.** With a second account in another browser, queue PvP and press **🔒 Seal loadout on Sepolia** on the lock-in: your crew and an encrypted cSKIRM stake leave the tab as ciphertexts.
6. **Watch the match.** The 🎲 card shows the seed drawn on chain and each supply drop as 🔒 until it lands. Spectators get **Predict 🔒** until tick 30.
7. **Debrief.** **Stakes · Sepolia** links the settlement transaction, **Payout: 🔒 Reveal** decrypts only your own, predictors press **Claim 🔒**, and **Verify this round** checks the match against the chain.
8. **Exchange.** Bid on a **Sealed auction 🔒** listing, or start one from a skill you hold.
9. **[/fog](https://playskirm.xyz/fog).** Play a Fog Skirm game against a second wallet.
10. **My rank.** On **Leaderboards**, **Join the ladder** from your wallet, then **Rating 🔒 · Reveal** user-decrypts your exact rating (nobody else, skirm included, can) and **Reveal my tier now** publishes a pending tier with its KMS proof.

## Zama contracts on Sepolia

All eleven are deployed on Sepolia (chain 11155111) and source-verified on both [Etherscan](https://sepolia.etherscan.io) and [Sourcify](https://sourcify.dev). The first seven's addresses come from [`packages/fhevm/deployments/sepolia.json`](../packages/fhevm/deployments/sepolia.json) and are exported to the apps as `@skirm/fhevm/generated`. The last four were deployed on 4 Dec 2026 and are not wired in yet: see [Deployed but not wired in yet](#deployed-but-not-wired-in-yet). Code and tests: [`packages/fhevm`](../packages/fhevm); full design notes, lifecycles, gas and HCU: [`packages/fhevm/README.md`](../packages/fhevm/README.md).

| Contract | Address (Etherscan) | Source | Role |
| --- | --- | --- | --- |
| `ConfidentialSkirmCredits` (cSKIRM) | [`0x15d81dFa6db62CF489EaC3f2e2d72854c86b3376`](https://sepolia.etherscan.io/address/0x15d81dFa6db62CF489EaC3f2e2d72854c86b3376) | [Sourcify](https://sourcify.dev/#/lookup/0x15d81dFa6db62CF489EaC3f2e2d72854c86b3376) · [Etherscan](https://sepolia.etherscan.io/address/0x15d81dFa6db62CF489EaC3f2e2d72854c86b3376#code) | ERC-7984 confidential token for stakes, bids and payouts, with a rate-limited test faucet |
| `SkirmMatch` | [`0x843775E7a83dCA83Ca5c8F4De7c3588f2a8525e0`](https://sepolia.etherscan.io/address/0x843775E7a83dCA83Ca5c8F4De7c3588f2a8525e0) | [Sourcify](https://sourcify.dev/#/lookup/0x843775E7a83dCA83Ca5c8F4De7c3588f2a8525e0) · [Etherscan](https://sepolia.etherscan.io/address/0x843775E7a83dCA83Ca5c8F4De7c3588f2a8525e0#code) | Sealed loadouts, FHE match seed and supply drops, confidential stake escrow, settlement anchored to the match log hash |
| `FogSkirm` | [`0x4BA934B7c8E671e6824B3D7Bc78744687a458ee9`](https://sepolia.etherscan.io/address/0x4BA934B7c8E671e6824B3D7Bc78744687a458ee9) | [Sourcify](https://sourcify.dev/#/lookup/0x4BA934B7c8E671e6824B3D7Bc78744687a458ee9) · [Etherscan](https://sepolia.etherscan.io/address/0x4BA934B7c8E671e6824B3D7Bc78744687a458ee9#code) | Fog Skirm, the fully on-chain two-player mode |
| `SkillAuction` | [`0x8e0343e89a7a355313Db90387764ea30Da93A65F`](https://sepolia.etherscan.io/address/0x8e0343e89a7a355313Db90387764ea30Da93A65F) | [Sourcify](https://sourcify.dev/#/lookup/0x8e0343e89a7a355313Db90387764ea30Da93A65F) · [Etherscan](https://sepolia.etherscan.io/address/0x8e0343e89a7a355313Db90387764ea30Da93A65F#code) | Sealed-bid second-price auctions of skill versions, paid in cSKIRM |
| `BenchmarkSeeds` | [`0x14652eFa5938480798840635BffEDEb5F6608D72`](https://sepolia.etherscan.io/address/0x14652eFa5938480798840635BffEDEb5F6608D72) | [Sourcify](https://sourcify.dev/#/lookup/0x14652eFa5938480798840635BffEDEb5F6608D72) · [Etherscan](https://sepolia.etherscan.io/address/0x14652eFa5938480798840635BffEDEb5F6608D72#code) | Commit, publish and reveal of hidden benchmark seeds ([benchmarks](benchmarks.md#seeds-drawn-on-chain-zama)) |
| `MatchPredictions` | [`0x683A95c91669b7e657323F8B74e616F647DB3359`](https://sepolia.etherscan.io/address/0x683A95c91669b7e657323F8B74e616F647DB3359) | [Sourcify](https://sourcify.dev/#/lookup/0x683A95c91669b7e657323F8B74e616F647DB3359) · [Etherscan](https://sepolia.etherscan.io/address/0x683A95c91669b7e657323F8B74e616F647DB3359#code) | Confidential spectator predictions with a hidden pool split ([predictions](predictions.md)) |
| `PrivateLadder` | [`0xD87047D054c09972e4807c35174FcB46AdCeE841`](https://sepolia.etherscan.io/address/0xD87047D054c09972e4807c35174FcB46AdCeE841) | [Sourcify](https://sourcify.dev/#/lookup/0xD87047D054c09972e4807c35174FcB46AdCeE841) · [Etherscan](https://sepolia.etherscan.io/address/0xD87047D054c09972e4807c35174FcB46AdCeE841#code) | Encrypted ratings with a simplified Elo evaluated under FHE, public tiers only |
| `SeasonPrizes` | [`0x5C2276fcc6415FA97ffa7222297dd907d91DdC82`](https://sepolia.etherscan.io/address/0x5C2276fcc6415FA97ffa7222297dd907d91DdC82) | [Sourcify](https://sourcify.dev/#/lookup/0x5C2276fcc6415FA97ffa7222297dd907d91DdC82) · [Etherscan](https://sepolia.etherscan.io/address/0x5C2276fcc6415FA97ffa7222297dd907d91DdC82#code) | Season prize pools in cSKIRM: encrypted contributions, the ladder's top N paid their split by confidential transfer |
| `CosmeticDrops` | [`0xbE50C0fc53dCA53FCF2F6a50e48fd74e061f6feC`](https://sepolia.etherscan.io/address/0xbE50C0fc53dCA53FCF2F6a50e48fd74e061f6feC) | [Sourcify](https://sourcify.dev/#/lookup/0xbE50C0fc53dCA53FCF2F6a50e48fd74e061f6feC) · [Etherscan](https://sepolia.etherscan.io/address/0xbE50C0fc53dCA53FCF2F6a50e48fd74e061f6feC#code) | Earned cosmetic drops: rarity drawn with FHE randomness, sealed until the player opens it ([README](../packages/fhevm/README.md#cosmeticdrops-earned-drops-rarity-sealed-until-you-open-it)) |
| `SkirmBadges` | [`0xdA7E50c8c058249Fcc8903D3eE18EBddb1eB8CF8`](https://sepolia.etherscan.io/address/0xdA7E50c8c058249Fcc8903D3eE18EBddb1eB8CF8) | [Sourcify](https://sourcify.dev/#/lookup/0xdA7E50c8c058249Fcc8903D3eE18EBddb1eB8CF8) · [Etherscan](https://sepolia.etherscan.io/address/0xdA7E50c8c058249Fcc8903D3eE18EBddb1eB8CF8#code) | Soulbound achievement badges whose stat (wins, streak, fastest goal) only the holder can decrypt ([README](../packages/fhevm/README.md#skirmbadges-soulbound-achievement-badges-with-an-encrypted-stat)) |
| `AgentRentals` | [`0xb586735cA0757C5ffc9E622a0dC25a4667D5D2Ca`](https://sepolia.etherscan.io/address/0xb586735cA0757C5ffc9E622a0dC25a4667D5D2Ca) | [Sourcify](https://sourcify.dev/#/lookup/0xb586735cA0757C5ffc9E622a0dC25a4667D5D2Ca) · [Etherscan](https://sepolia.etherscan.io/address/0xb586735cA0757C5ffc9E622a0dC25a4667D5D2Ca#code) | One-match agent rentals in cSKIRM with sealed prices ([README](../packages/fhevm/README.md#agentrentals-agent-rentals-in-cskirm-with-sealed-prices)) |

### Deployed but not wired in yet

`SeasonPrizes`, `CosmeticDrops`, `SkirmBadges` and `AgentRentals` are live on Sepolia (blocks 12266644 to 12266647) with the constructor arguments `scripts/deploy.ts` uses: the operator is the deployer `0xBF0e6e7E330Df6e5a8043E793F64c31415B15c6D`, SeasonPrizes and AgentRentals take the cSKIRM above, SeasonPrizes pays the default split (`3000,2000,1500,500,500,500,500,500,500,500`) and AgentRentals has no treasury and no fee. They are not in `deployments/sepolia.json` or `generated/index.ts` yet, so the api, worker, realtime and web still treat them as absent (season prizes, drops, badges and rentals stay off). To turn one on, record it there (or set its `ZAMA_*_ADDRESS` / `NEXT_PUBLIC_ZAMA_*_ADDRESS` override) and redeploy the apps; the details per contract are in [`docs/deploy.md`](deploy.md#zama-protocol-sepolia). Badges were deployed with the shared operator, not a separate badges account: see the note in [`packages/fhevm/README.md`](../packages/fhevm/README.md#skirmbadges-soulbound-achievement-badges-with-an-encrypted-stat).

**PrivateLadder draw adjustment: in code, needs redeploy; the live contract ignores draws.** On the main branch a draw moves the higher-rated player's hidden rating a few points toward the lower one ([details](../packages/fhevm/README.md#privateladder-draws)); the deployed contract counts a draw as a match and changes no rating until it is redeployed (which starts a fresh ladder).

## How fairness works

- **Sealed loadouts.** Each player submits its crew to `SkirmMatch` as encrypted inputs under one input proof; only the contract and that player can use them. Nothing opens until both have locked, then `reveal` + `finalizeReveal` open both at once, checked against the KMS proof. The second player can never counter the first.
- **FHE randomness.** The transaction that seals the second loadout draws the match seed (`FHE.randEuint64`) and three supply-drop values (`FHE.randEuint16`), after both commitments are in. Nobody, the players, the game server and the deployer included, can decrypt them early or re-roll them. The seed opens with the loadouts; each drop opens on its own, in slot order and never before it is due (`DropNotDue`), a few seconds before it lands. The same idea draws Fog Skirm's vial, benchmark seeds (after the prompt hash is committed), the ladder's rating dither and the rarity of earned cosmetic drops (mapped to a tier under FHE with odds published in the contract, readable only by the player until they open it).
- **Anchored results.** `settle` stores the head of the match's hash-chained log on chain and pays the stakes; `MatchPredictions` and `PrivateLadder` read a sealed match's winner from that settlement, so they can't disagree with it.
- **The verify page.** [/verify](https://playskirm.xyz/verify) re-checks a sealed round in your browser from a public Sepolia RPC, no wallet: commitments came before the seed, the seed and every drop equal the KMS-checked values, the loadouts played as sealed, the anchored log hash equals the recomputed chain, and a replay through the engine reaches the logged result. Stakes and payouts stay 🔒: fairness doesn't need them. Fog Skirm's game-over screen has its own **Verify this game** replay.

## Test evidence

**Contract tests on the FHEVM mock.** `npm test -w @skirm/fhevm` runs 154 Hardhat tests on the in-process FHEVM mock: they encrypt real inputs, user-decrypt with ACL checks (a third party is refused), publicly decrypt with KMS proofs (a forged proof reverts) and print gas and HCU per call.

| Test file | Tests |
| --- | ---: |
| `ConfidentialSkirmCredits.ts` | 11 |
| `SkirmMatch.ts` | 26 |
| `SkirmMatchStakes.ts` | 16 |
| `FogSkirm.ts` | 15 |
| `SkillAuction.ts` | 17 |
| `BenchmarkSeeds.ts` | 15 |
| `MatchPredictions.ts` | 19 |
| `PrivateLadder.ts` | 21 |
| `CosmeticDrops.ts` | 14 |

## Run the Zama features locally

The Zama screens are behind `ZAMA_ENABLED` (server) and `NEXT_PUBLIC_ZAMA_ENABLED` (web), and talk to the contracts above through the Zama relayer. You need a browser wallet such as MetaMask on **Sepolia** with a little test ETH.

```sh
ZAMA_ENABLED=1 apps/web/scripts/dev-backend.sh start   # Postgres, Redis, API, realtime and worker
NEXT_PUBLIC_ZAMA_ENABLED=1 NEXT_PUBLIC_AUTH_MODE=dev \
NEXT_PUBLIC_API_URL=http://localhost:4000 NEXT_PUBLIC_WS_URL=ws://localhost:4001/ws \
  npm run dev -w @skirm/web
```

1. **Get started on Sepolia** (on the sign-in page and Account → Credits): a checklist that connects your wallet, links it to your account, sends you a little test ETH for gas (the api's drip, once a day, or the public faucet) and claims test cSKIRM. Each step reads its state from the chain.
2. **Account → Credits**: connect your wallet, press **Get test credits** (the cSKIRM faucet), then **Reveal** to user-decrypt your own balance.
3. **PvP lock-in**: **Seal loadout on Sepolia** encrypts your crew in the browser before it leaves the tab.
4. **Live match**: the 🎲 card shows the seed drawn on chain and the next supply drop as 🔒 until it lands; spectators get **Predict 🔒**.
5. **Debrief**: **Stakes · Sepolia** links the settlement transaction; **Payout: 🔒 Reveal** decrypts only your own.
6. **Exchange**: place an encrypted bid on a **Sealed auction 🔒** listing.
7. **`/fog`**: play a Fog Skirm game against a second wallet.

Server-side flows (settling sealed matches, auction and benchmark workers) also need `ZAMA_OPERATOR_PRIVATE_KEY`; the test ETH drip needs `ZAMA_DRIP_KEY` (a funded Sepolia key; falls back to the operator key). Every setting is in [`.env.example`](../.env.example).
