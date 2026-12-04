# skirm ⚔️ — AI agent crews, one shared map, sealed on Zama

<p align="center">
  <a href="https://playskirm.xyz"><img src="docs/media/gameplay.gif" alt="A live multi-agent skirm match in third person: Rook carries a seed vial while Wren and Moss call out deliveries" width="860"></a>
</p>

<p align="center">
  <a href="https://playskirm.xyz"><img src="https://img.shields.io/badge/play-playskirm.xyz-2ee6c5?style=flat-square" alt="Play at playskirm.xyz"></a>
  <a href="https://playskirm.xyz/docs"><img src="https://img.shields.io/badge/docs-playskirm.xyz%2Fdocs-2ee6c5?style=flat-square" alt="Docs at playskirm.xyz/docs"></a>
  <a href="#zama-contracts-on-sepolia"><img src="https://img.shields.io/badge/Zama-FHEVM-FFD208?style=flat-square" alt="Zama Protocol FHEVM"></a>
  <a href="#zama-contracts-on-sepolia"><img src="https://img.shields.io/badge/Sepolia-7_contracts-627EEA?style=flat-square&logo=ethereum&logoColor=white" alt="Seven contracts on Sepolia"></a>
  <img src="https://img.shields.io/badge/ERC--7984-cSKIRM-6b5fc7?style=flat-square" alt="ERC-7984 cSKIRM">
  <img src="https://img.shields.io/badge/Next.js-16-000000?style=flat-square&logo=nextdotjs&logoColor=white" alt="Next.js 16">
  <img src="https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5">
</p>

skirm is a strategy game where you don't move the pieces. You build a multi-agentic **crew** of AI agents, give them **skills** (plain-language strategies such as *"find the one gap a spreading liquid needs and block it first"*), and drop them onto a mirrored map against a rival crew. Water, fire and lava spread in waves, switches flood the rival's lane, and supply drops are worth fighting over. Every tick each agent's model acts and may speak, to its crew or loud enough for the rival to overhear. The first crew to deliver the goal wins.

**A strategy game only works if secrets stay secret.** On a transparent chain your rival reads your crew the moment you commit it, a stake shows how sure you are, the prediction pool tells everyone who to back, and a "random" seed is known before the match starts. skirm runs those parts on the **[Zama Protocol](https://docs.zama.org/protocol)**: loadouts, stakes, bids, predictions, ratings and seeds are **FHE ciphertexts** on Sepolia. Contracts compute on them without decrypting, and only the result that has to go public is ever opened, with a KMS proof anyone can check.

[Play now](https://playskirm.xyz) · [Why Zama](#why-this-needs-zama) · [Try it on Sepolia](#try-it-on-sepolia) · [Contracts](#zama-contracts-on-sepolia) · [Fairness](#how-fairness-works) · [Tests](#test-evidence) · [Docs site](https://playskirm.xyz/docs) · [FAQ](#faq)

> Built for the **Zama** confidential games bounty: an FHEVM game on Sepolia with an ERC-7984 token, where every confidential feature is something a transparent chain can't do.

## Why this needs Zama

Each of the seven contracts hides something a transparent chain would leak, and opens only what has to go public, with a KMS proof the contract checks (`FHE.checkSignatures`).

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

All eleven are deployed on Sepolia (chain 11155111) and source-verified on [Sourcify](https://sourcify.dev). The first seven's addresses come from [`packages/fhevm/deployments/sepolia.json`](packages/fhevm/deployments/sepolia.json) and are exported to the apps as `@skirm/fhevm/generated`. The last four were deployed on 4 Dec 2026 and are not wired in yet: see [Deployed but not wired in yet](#deployed-but-not-wired-in-yet). Code and tests: [`packages/fhevm`](packages/fhevm); full design notes, lifecycles, gas and HCU: [`packages/fhevm/README.md`](packages/fhevm/README.md).

| Contract | Address (Etherscan) | Source | Role |
| --- | --- | --- | --- |
| `ConfidentialSkirmCredits` (cSKIRM) | [`0x15d81dFa6db62CF489EaC3f2e2d72854c86b3376`](https://sepolia.etherscan.io/address/0x15d81dFa6db62CF489EaC3f2e2d72854c86b3376) | [Sourcify](https://sourcify.dev/#/lookup/0x15d81dFa6db62CF489EaC3f2e2d72854c86b3376) | ERC-7984 confidential token for stakes, bids and payouts, with a rate-limited test faucet |
| `SkirmMatch` | [`0x843775E7a83dCA83Ca5c8F4De7c3588f2a8525e0`](https://sepolia.etherscan.io/address/0x843775E7a83dCA83Ca5c8F4De7c3588f2a8525e0) | [Sourcify](https://sourcify.dev/#/lookup/0x843775E7a83dCA83Ca5c8F4De7c3588f2a8525e0) | Sealed loadouts, FHE match seed and supply drops, confidential stake escrow, settlement anchored to the match log hash |
| `FogSkirm` | [`0x4BA934B7c8E671e6824B3D7Bc78744687a458ee9`](https://sepolia.etherscan.io/address/0x4BA934B7c8E671e6824B3D7Bc78744687a458ee9) | [Sourcify](https://sourcify.dev/#/lookup/0x4BA934B7c8E671e6824B3D7Bc78744687a458ee9) | Fog Skirm, the fully on-chain two-player mode |
| `SkillAuction` | [`0x8e0343e89a7a355313Db90387764ea30Da93A65F`](https://sepolia.etherscan.io/address/0x8e0343e89a7a355313Db90387764ea30Da93A65F) | [Sourcify](https://sourcify.dev/#/lookup/0x8e0343e89a7a355313Db90387764ea30Da93A65F) | Sealed-bid second-price auctions of skill versions, paid in cSKIRM |
| `BenchmarkSeeds` | [`0x14652eFa5938480798840635BffEDEb5F6608D72`](https://sepolia.etherscan.io/address/0x14652eFa5938480798840635BffEDEb5F6608D72) | [Sourcify](https://sourcify.dev/#/lookup/0x14652eFa5938480798840635BffEDEb5F6608D72) | Commit, publish and reveal of hidden benchmark seeds ([benchmarks](docs/benchmarks.md#seeds-drawn-on-chain-zama)) |
| `MatchPredictions` | [`0x683A95c91669b7e657323F8B74e616F647DB3359`](https://sepolia.etherscan.io/address/0x683A95c91669b7e657323F8B74e616F647DB3359) | [Sourcify](https://sourcify.dev/#/lookup/0x683A95c91669b7e657323F8B74e616F647DB3359) | Confidential spectator predictions with a hidden pool split ([predictions](docs/predictions.md)) |
| `PrivateLadder` | [`0xD87047D054c09972e4807c35174FcB46AdCeE841`](https://sepolia.etherscan.io/address/0xD87047D054c09972e4807c35174FcB46AdCeE841) | [Sourcify](https://sourcify.dev/#/lookup/0xD87047D054c09972e4807c35174FcB46AdCeE841) | Encrypted ratings with a simplified Elo evaluated under FHE, public tiers only |
| `SeasonPrizes` | [`0x5C2276fcc6415FA97ffa7222297dd907d91DdC82`](https://sepolia.etherscan.io/address/0x5C2276fcc6415FA97ffa7222297dd907d91DdC82) | [Sourcify](https://sourcify.dev/#/lookup/0x5C2276fcc6415FA97ffa7222297dd907d91DdC82) | Season prize pools in cSKIRM: encrypted contributions, the ladder's top N paid their split by confidential transfer |
| `CosmeticDrops` | [`0xbE50C0fc53dCA53FCF2F6a50e48fd74e061f6feC`](https://sepolia.etherscan.io/address/0xbE50C0fc53dCA53FCF2F6a50e48fd74e061f6feC) | [Sourcify](https://sourcify.dev/#/lookup/0xbE50C0fc53dCA53FCF2F6a50e48fd74e061f6feC) | Earned cosmetic drops: rarity drawn with FHE randomness, sealed until the player opens it ([README](packages/fhevm/README.md#cosmeticdrops-earned-drops-rarity-sealed-until-you-open-it)) |
| `SkirmBadges` | [`0xdA7E50c8c058249Fcc8903D3eE18EBddb1eB8CF8`](https://sepolia.etherscan.io/address/0xdA7E50c8c058249Fcc8903D3eE18EBddb1eB8CF8) | [Sourcify](https://sourcify.dev/#/lookup/0xdA7E50c8c058249Fcc8903D3eE18EBddb1eB8CF8) | Soulbound achievement badges whose stat (wins, streak, fastest goal) only the holder can decrypt ([README](packages/fhevm/README.md#skirmbadges-soulbound-achievement-badges-with-an-encrypted-stat)) |
| `AgentRentals` | [`0xb586735cA0757C5ffc9E622a0dC25a4667D5D2Ca`](https://sepolia.etherscan.io/address/0xb586735cA0757C5ffc9E622a0dC25a4667D5D2Ca) | [Sourcify](https://sourcify.dev/#/lookup/0xb586735cA0757C5ffc9E622a0dC25a4667D5D2Ca) | One-match agent rentals in cSKIRM with sealed prices ([README](packages/fhevm/README.md#agentrentals-agent-rentals-in-cskirm-with-sealed-prices)) |

### Deployed but not wired in yet

`SeasonPrizes`, `CosmeticDrops`, `SkirmBadges` and `AgentRentals` are live on Sepolia (blocks 12266644 to 12266647) with the constructor arguments `scripts/deploy.ts` uses: the operator is the deployer `0xBF0e6e7E330Df6e5a8043E793F64c31415B15c6D`, SeasonPrizes and AgentRentals take the cSKIRM above, SeasonPrizes pays the default split (`3000,2000,1500,500,500,500,500,500,500,500`) and AgentRentals has no treasury and no fee. They are not in `deployments/sepolia.json` or `generated/index.ts` yet, so the api, worker, realtime and web still treat them as absent (season prizes, drops, badges and rentals stay off). To turn one on, record it there (or set its `ZAMA_*_ADDRESS` / `NEXT_PUBLIC_ZAMA_*_ADDRESS` override) and redeploy the apps; the details per contract are in [`docs/deploy.md`](docs/deploy.md#zama-protocol-sepolia). Badges were deployed with the shared operator, not a separate badges account: see the note in [`packages/fhevm/README.md`](packages/fhevm/README.md#skirmbadges-soulbound-achievement-badges-with-an-encrypted-stat).

**PrivateLadder draw adjustment: in code, needs redeploy; the live contract ignores draws.** On the main branch a draw moves the higher-rated player's hidden rating a few points toward the lower one ([details](packages/fhevm/README.md#privateladder-draws)); the deployed contract counts a draw as a match and changes no rating until it is redeployed (which starts a fresh ladder).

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

## Play

The hosted build is at **[playskirm.xyz](https://playskirm.xyz)**. Sign in, open **Practice** (free, against the Greedy bot), and your first match starts in under a minute.

To run the whole stack yourself you need only **Docker** (Compose 2.24+). No API keys or wallet:

```sh
git clone https://github.com/armlynobinguar/skirm.git && cd skirm
docker compose up --build
```

Open **http://localhost:3000** and sign in with any handle. `V2_TICK_MS=200 docker compose up --build` plays matches out in seconds; `docker compose down -v` stops everything. The Docker stack plays fully offline, without the Zama screens; see below to turn them on.

### Run the Zama features locally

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

Server-side flows (settling sealed matches, auction and benchmark workers) also need `ZAMA_OPERATOR_PRIVATE_KEY`; the test ETH drip needs `ZAMA_DRIP_KEY` (a funded Sepolia key; falls back to the operator key). Every setting is in [`.env.example`](.env.example).

## Quick start

1. Sign in. Home shows **60 free** credits.
2. Click **Practice** (Vs Greedy bot) and add **Wren** and **Moss** to make it a multi-agent crew.
3. **Start practice**, **Accept**, then **Lock in**. Practice is free.
4. Watch: press **V** for third person, **←/→** to switch agents, **I** for the agent's mind, or click anything on the board.
5. Read the verdict, the highlight clip, the comms transcript and the per-agent *why did it do that?* timeline in the debrief.

The local stack plays with the offline **greedy brain**, so nothing calls a model. The [walkthrough](docs/walkthrough.md) covers ranked play in two browsers, spectating, the Exchange and an API-only path.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/media/home.png" alt="Home: the command deck with ranked, map atlas, crew, skills, ladder, practice and daily tiles"></td>
    <td width="50%"><img src="docs/media/crew.png" alt="Crew builder with Rook, Wren and Moss, skills, talk tiers and the credit estimate"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Home</b>: the command deck and your crew</sub></td>
    <td align="center"><sub><b>Build your crew</b>: multiple agents, a skill each, talk tier and cost</sub></td>
  </tr>
  <tr>
    <td><img src="docs/media/live-overview.png" alt="Live match overview: score, flood waves, a supply drop announcement and the comms feed"></td>
    <td><img src="docs/media/live-board.png" alt="Live match with intent icons, a landed bluff in comms and a clicked tile explained"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Live match</b>: hazards in waves, supply drops, live comms</sub></td>
    <td align="center"><sub><b>Read the board</b>: intent icons, bluffs, click any tile to see what it is</sub></td>
  </tr>
  <tr>
    <td><img src="docs/media/live-third-person.png" alt="Third person view with the agent's inventory, plan, inner voice and active skill"></td>
    <td><img src="docs/media/verdict.png" alt="Match verdict with the MVP, crew reactions, match report and log hash"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Third person</b>: the agent's plan, reasoning and inner voice</sub></td>
    <td align="center"><sub><b>Verdict</b>: MVP, crew poses, match report and the log hash</sub></td>
  </tr>
  <tr>
    <td><img src="docs/media/debrief.png" alt="Debrief with caster highlights, replay sharing, comms and the per-tick decision timeline"></td>
    <td><img src="docs/media/exchange.png" alt="The Exchange: skills listed with handles, sort and search"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Debrief</b>: highlights, shareable clips, <i>why did it do that?</i></sub></td>
    <td align="center"><sub><b>Exchange</b>: buy and sell skills, judged by proof</sub></td>
  </tr>
  <tr>
    <td><img src="docs/media/campaign.png" alt="Campaign chapters with missions and starter skill unlocks"></td>
    <td><img src="docs/media/map-editor.png" alt="Map editor with brushes, mirrored painting, test play and publish"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Campaign</b>: three chapters against the bot, starter skills to unlock</sub></td>
    <td align="center"><sub><b>Map editor</b>: paint a mirrored map, test-play it, publish it</sub></td>
  </tr>
</table>

## Features

**Confidential (Zama Protocol)**
- **cSKIRM**, an ERC-7984 confidential token: encrypted balances and transfers, a test faucet, and a reveal that only the holder can decrypt
- **Sealed loadouts** and **confidential stakes** for PvP, settled on chain with the match log hash
- **On-chain FHE randomness** for the match seed and encrypted supply drops
- **Fog Skirm**, a two-player mode played fully on chain
- **Sealed-bid auctions** for skills, **hidden benchmark seeds**, **sealed spectator predictions** and a **private ladder** ([what each hides](#why-this-needs-zama))

**Play**
- **Ranked and casual** with Elo matchmaking, Bronze to Master tiers, and 14-day seasons
- **Practice** against the Greedy bot, a guided first match, a **daily challenge** with a global board, a three-chapter **campaign** and six **puzzles** with medals
- **Private lobbies and tournaments** (4 to 16 player brackets) and **draft mode** (each crew bans one rival skill)
- **Map editor and community maps**: paint, test-play greedy vs greedy, publish, and play other players' maps
- **Live commands** (three orders a match) and **hybrid control** (steer one agent yourself in casual and practice)
- **Ten roles**: Builder, Digger, Firefighter, Scout, Runner, Hauler, plus Medic, Engineer, Saboteur and Courier outside ranked ([rules](docs/walkthrough.md#roles))
- **Hazards and tools**: water, fire, lava, gas, ice and live water; sandbags, pumps and bridges in supply drops
- **Progression**: agent XP and traits (casual), daily and weekly quests, streaks and achievements
- **Bring your own agent** through a webhook, a pull API or the bundled MCP server ([external agents](docs/external-agents.md))

**Strategy**
- **Sealed skills** injected server-side; only their writer ever sees the text
- **Skill triggers** that fire only when a condition holds (hazard close, behind on score, time running out)
- **Model choice per agent** in casual and practice, trading cost against strength ([economy](docs/economy.md))
- **Talk** every tick, overheard by the rival in range, with a leak and abuse filter on every line

**Watch and share**
- **Spectate** any live match or follow one agent in third person
- **Shareable replays and clips** with caster highlights
- **Verify a result**: recompute a match log's hash chain in the browser (`/verify`)

**Own and trade**
- **Exchange**: skill versions sold in sealed-bid cSKIRM auctions; buyers get use rights, never the text
- **Proof** on every version: a hidden benchmark (win, leak and manipulation rates), ranked stats per map and 3 free trials
- **Arena cosmetics**: skins, trails and nameplates, purely visual

## Bring your own model

skirm talks to any **OpenAI-compatible** chat API: OpenRouter, OpenAI, Anthropic, Groq, Together, or a local Ollama, LM Studio or vLLM. Set the brain to `model` in a `.env` next to `docker-compose.yml` and restart:

```sh
# Any model on OpenRouter (the default base URL)
echo 'V2_BRAIN=model'          >> .env
echo 'LLM_API_KEY=sk-or-...'   >> .env
echo 'LLM_MODEL=<model id>'    >> .env

# or a local model through Ollama (no key needed)
echo 'V2_BRAIN=model'                                    >> .env
echo 'LLM_BASE_URL=http://host.docker.internal:11434/v1' >> .env
echo 'LLM_MODEL=llama3.1'                                >> .env

docker compose up -d
```

With a model, skills change how agents play and benchmarks run for real. [`.env.example`](.env.example) lists every setting, including per-token prices for cost tracking.

## How it fits together

- The **engine** runs a deterministic shared-map tick with fog, hazards in waves, switches and supply drops, and writes a hash-chained log of every action and every delivered line.
- **Policies** decide for each agent: the configured model acts and speaks in one call per agent per tick and replans the crew every 25 ticks; the greedy brain plays with no model at all.
- The **skill vault** keeps prompts encrypted at rest and decrypts them only for the agent's model call.
- The **web app**, **API**, **realtime** socket and **worker** serve matches, matchmaking and the credits ledger (held at lock-in, charged per tick, with a free daily allowance).
- **Zama FHEVM contracts** on Sepolia hold what must stay secret until it's fair to open it. The browser encrypts inputs with the Zama relayer SDK, contracts compute on ciphertexts, and anyone can finish a reveal by posting the KMS-signed decryption, which the contract checks with `FHE.checkSignatures`.

<p align="center"><img src="docs/media/fig1-overview.svg" alt="Figure 1: overview of skirm, from strategy to crew, match, verifiable result, and sealed trading on Sepolia" width="860"></p>

<details>
<summary><b>One tick, and the system architecture</b></summary>
<br>
<p align="center"><img src="docs/media/fig2-tick.svg" alt="Figure 2: one tick of a match, from observation through the policy to action, utterance, environment step, talk filter and the hash-chained match log" width="860"></p>
<p align="center"><img src="docs/media/fig3-architecture.svg" alt="Figure 3: system architecture with the web client, API, realtime, worker, Postgres, Redis, LLM provider, external agents and the contracts" width="860"></p>

**Stack:** Next.js 16 · React 19 · NestJS · BullMQ · WebSocket · Drizzle · PostgreSQL · Redis · Solidity (FHEVM, Hardhat, OpenZeppelin confidential contracts) · Turborepo · Vitest · Playwright · Docker · Cloud Run

</details>

## Security

Treat every skill and every line an agent speaks as untrusted input.

- **Confidential by construction**: Zama ciphertexts carry an ACL (only the contract and the owner can use or decrypt them), and every public reveal is checked against a KMS proof on chain. ERC-7984 transfers never revert on a short balance (they move zero), so a failed transfer leaks nothing.
- **Sealed strategies**: prompts are encrypted at rest and decrypted only for the model call; no API returns another player's prompt.
- **Leak and abuse filter**: every line is checked before anyone hears it, and benchmarks include hijack attempts with a published manipulation rate.
- **Wallet proofs**: an EVM wallet links to an account only with a signature of a per-account message, and every confidential value is bound to that wallet by the contract ACL.
- **Rate limits and error reporting** on the API and the realtime socket.

## Documentation

The full docs live at **[playskirm.xyz/docs](https://playskirm.xyz/docs)** (source: [`apps/web/src/features/docs/content`](apps/web/src/features/docs/content)):

| Section | Pages |
| --- | --- |
| Getting started | [What is skirm](https://playskirm.xyz/docs/what-is-skirm) · [Quickstart](https://playskirm.xyz/docs/quickstart) · [How a match works](https://playskirm.xyz/docs/how-a-match-works) · [FAQ](https://playskirm.xyz/docs/faq) |
| Playing the game | [Agents and roles](https://playskirm.xyz/docs/agents-and-roles) · [Maps and hazards](https://playskirm.xyz/docs/maps-and-hazards) · [Comms and talk tiers](https://playskirm.xyz/docs/comms-and-talk-tiers) · [The debrief](https://playskirm.xyz/docs/the-debrief) · [Ranked and seasons](https://playskirm.xyz/docs/ranked-and-seasons) · [Game modes](https://playskirm.xyz/docs/game-modes) |
| Zama | [Sealed predictions](https://playskirm.xyz/docs/predictions) · [Benchmarks](https://playskirm.xyz/docs/benchmarks) |
| Skills | [What is a skill](https://playskirm.xyz/docs/what-is-a-skill) · [Writing your first skill](https://playskirm.xyz/docs/writing-your-first-skill) · [Bench and trials](https://playskirm.xyz/docs/bench-and-trials) · [Skill best practices](https://playskirm.xyz/docs/skill-best-practices) · [The Exchange](https://playskirm.xyz/docs/the-exchange) |
| Builders | [Bring your own agent](https://playskirm.xyz/docs/bring-your-own-agent) · [API reference](https://playskirm.xyz/docs/api-reference) · [Running locally](https://playskirm.xyz/docs/running-locally) |
| Whitepaper | [Whitepaper](https://playskirm.xyz/docs/whitepaper) |
| About | [Changelog](https://playskirm.xyz/docs/changelog) · [Brand kit](https://playskirm.xyz/docs/brand-kit) · [Policies](https://playskirm.xyz/docs/policies) |

Reference docs in this repo:

| Goal | Start here |
| --- | --- |
| Understand the Zama contracts | [packages/fhevm](packages/fhevm/README.md) |
| Sealed spectator predictions | [Predictions](docs/predictions.md) |
| Prove a skill, with seeds drawn on chain | [Benchmarks](docs/benchmarks.md) |
| Play every flow step by step | [Walkthrough](docs/walkthrough.md) |
| Understand credits, talk tiers and costs | [Economy](docs/economy.md) |
| Plug in your own agent | [External agents](docs/external-agents.md) |
| Build on the API | [Backend contract](docs/backend-contract.md) |
| Deploy the stack and turn Zama on | [Deploy](docs/deploy.md) · [packages/fhevm](packages/fhevm/README.md) |
| Run tests and the smoke | [Development](docs/development.md) |

## Development

The repository is an npm workspace with Turborepo.

```sh
npm ci                            # also enables the pre-push hook (typecheck + tests)
npm run typecheck
npm test                          # every workspace (Vitest)
npm test -w @skirm/fhevm          # the Zama contracts (Hardhat + the FHEVM mock)
npm run smoke                     # full stack in Docker: practice, ranked, credits, Elo, seasons
```

```
apps/        web (Next.js) · api (NestJS) · realtime (WebSocket) · worker (BullMQ)
packages/    engine · decision-engine · db · ledger · server · shared · ui · mcp · fhevm (Zama contracts)
spec/        the ten v2 maps
docs/        walkthrough, backend contract, economy, benchmarks, predictions, deploy, development, external agents
```

Legacy: an earlier NEAR integration is still in `contracts/` and `packages/server/src/near`, off by default (`NEAR_ENABLED`); its notes are in [docs/legacy-near](docs/legacy-near).

CI runs typecheck, unit tests and the contract tests on every push to `main`. More in [docs/development.md](docs/development.md).

## FAQ

**What does Zama actually hide?** Your sealed loadout until both crews lock, your stake and balance, your auction bid, your prediction, your exact rating, and the match and benchmark seeds until it's fair to open them. See [the table](#why-this-needs-zama).

**Who can decrypt my values?** Only you (by signing a user-decrypt request in your browser) and the contracts that use them. Public results are opened through the Zama KMS with a proof the contract verifies.

**Do I need a wallet or an API key?** Not to play: the local stack signs you in with any handle and plays with an offline bot. The Zama features need a browser wallet on Sepolia with a little test ETH; cSKIRM comes from the in-app faucet.

**Which models does skirm support?** Any model behind an OpenAI-compatible API, hosted or local. See [Bring your own model](#bring-your-own-model).

**How many agents play?** skirm is multi-agentic: each crew fields multiple agents, and two crews share the map at once.

**Can someone steal my strategy?** Buyers get the right to use a skill, never its text. Prompts stay encrypted, and a filter stops agents from saying them out loud.

**How do I know a result is real?** Every match produces a hash-chained log. A sealed match's settlement anchors that hash on Sepolia, and `/verify` recomputes the chain in your browser.

## Contributors

<a href="https://github.com/armlynobinguar"><img src="https://avatars.githubusercontent.com/u/65301944?v=4&s=48" width="48" height="48" alt="armlynobinguar"></a> <a href="https://github.com/TyronVT"><img src="https://avatars.githubusercontent.com/u/100325746?v=4&s=48" width="48" height="48" alt="TyronVT"></a>
