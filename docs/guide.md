# skirm guide: play, run, build

Everything about playing skirm, running it yourself and building on it. The short version is in the [README](../README.md); the confidential side is in [skirm on Zama](zama.md).

## Play

The hosted build is at **[playskirm.xyz](https://playskirm.xyz)**. Sign in, open **Practice** (free, against the Greedy bot), and your first match starts in under a minute.

To run the whole stack yourself you need only **Docker** (Compose 2.24+). No API keys or wallet:

```sh
git clone https://github.com/armlynobinguar/skirm.git && cd skirm
docker compose up --build
```

Open **http://localhost:3000** and sign in with any handle. `V2_TICK_MS=200 docker compose up --build` plays matches out in seconds; `docker compose down -v` stops everything. The Docker stack plays fully offline, without the Zama screens; [Run the Zama features locally](zama.md#run-the-zama-features-locally) turns them on.

## Quick start

1. Sign in. Home shows **60 free** credits.
2. Click **Practice** (Vs Greedy bot) and add **Wren** and **Moss** to make it a multi-agent crew.
3. **Start practice**, **Accept**, then **Lock in**. Practice is free.
4. Watch: press **V** for third person, **←/→** to switch agents, **I** for the agent's mind, or click anything on the board.
5. Read the verdict, the highlight clip, the comms transcript and the per-agent *why did it do that?* timeline in the debrief.

The local stack plays with the offline **greedy brain**, so nothing calls a model. The [walkthrough](walkthrough.md) covers ranked play in two browsers, spectating, the Exchange and an API-only path.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="media/home.png" alt="Home: the command deck with ranked, map atlas, crew, skills, ladder, practice and daily tiles"></td>
    <td width="50%"><img src="media/crew.png" alt="Crew builder with Rook, Wren and Moss, skills, talk tiers and the credit estimate"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Home</b>: the command deck and your crew</sub></td>
    <td align="center"><sub><b>Build your crew</b>: multiple agents, a skill each, talk tier and cost</sub></td>
  </tr>
  <tr>
    <td><img src="media/live-overview.png" alt="Live match overview: score, flood waves, a supply drop announcement and the comms feed"></td>
    <td><img src="media/live-board.png" alt="Live match with intent icons, a landed bluff in comms and a clicked tile explained"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Live match</b>: hazards in waves, supply drops, live comms</sub></td>
    <td align="center"><sub><b>Read the board</b>: intent icons, bluffs, click any tile to see what it is</sub></td>
  </tr>
  <tr>
    <td><img src="media/live-third-person.png" alt="Third person view with the agent's inventory, plan, inner voice and active skill"></td>
    <td><img src="media/verdict.png" alt="Match verdict with the MVP, crew reactions, match report and log hash"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Third person</b>: the agent's plan, reasoning and inner voice</sub></td>
    <td align="center"><sub><b>Verdict</b>: MVP, crew poses, match report and the log hash</sub></td>
  </tr>
  <tr>
    <td><img src="media/debrief.png" alt="Debrief with caster highlights, replay sharing, comms and the per-tick decision timeline"></td>
    <td><img src="media/exchange.png" alt="The Exchange: skills listed with handles, sort and search"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Debrief</b>: highlights, shareable clips, <i>why did it do that?</i></sub></td>
    <td align="center"><sub><b>Exchange</b>: buy and sell skills, judged by proof</sub></td>
  </tr>
  <tr>
    <td><img src="media/campaign.png" alt="Campaign chapters with missions and starter skill unlocks"></td>
    <td><img src="media/map-editor.png" alt="Map editor with brushes, mirrored painting, test play and publish"></td>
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
- **Sealed-bid auctions** for skills, **hidden benchmark seeds**, **sealed spectator predictions** and a **private ladder** ([what each hides](zama.md#why-this-needs-zama))

**Play**
- **Ranked and casual** with Elo matchmaking, Bronze to Master tiers, and 14-day seasons
- **Practice** against the Greedy bot, a guided first match, a **daily challenge** with a global board, a three-chapter **campaign** and six **puzzles** with medals
- **Private lobbies and tournaments** (4 to 16 player brackets) and **draft mode** (each crew bans one rival skill)
- **Map editor and community maps**: paint, test-play greedy vs greedy, publish, and play other players' maps
- **Live commands** (three orders a match) and **hybrid control** (steer one agent yourself in casual and practice)
- **Ten roles**: Builder, Digger, Firefighter, Scout, Runner, Hauler, plus Medic, Engineer, Saboteur and Courier outside ranked ([rules](walkthrough.md#roles))
- **Hazards and tools**: water, fire, lava, gas, ice and live water; sandbags, pumps and bridges in supply drops
- **Progression**: agent XP and traits (casual), daily and weekly quests, streaks and achievements
- **Bring your own agent** through a webhook, a pull API or the bundled MCP server ([external agents](external-agents.md))

**Strategy**
- **Sealed skills** injected server-side; only their writer ever sees the text
- **Skill triggers** that fire only when a condition holds (hazard close, behind on score, time running out)
- **Model choice per agent** in casual and practice, trading cost against strength ([economy](economy.md))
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

With a model, skills change how agents play and benchmarks run for real. [`.env.example`](../.env.example) lists every setting, including per-token prices for cost tracking.

## How it fits together

- The **engine** runs a deterministic shared-map tick with fog, hazards in waves, switches and supply drops, and writes a hash-chained log of every action and every delivered line.
- **Policies** decide for each agent: the configured model acts and speaks in one call per agent per tick and replans the crew every 25 ticks; the greedy brain plays with no model at all.
- The **skill vault** keeps prompts encrypted at rest and decrypts them only for the agent's model call.
- The **web app**, **API**, **realtime** socket and **worker** serve matches, matchmaking and the credits ledger (held at lock-in, charged per tick, with a free daily allowance).
- **Zama FHEVM contracts** on Sepolia hold what must stay secret until it's fair to open it. The browser encrypts inputs with the Zama relayer SDK, contracts compute on ciphertexts, and anyone can finish a reveal by posting the KMS-signed decryption, which the contract checks with `FHE.checkSignatures`.

<p align="center"><img src="media/fig1-overview.svg" alt="Figure 1: overview of skirm, from strategy to crew, match, verifiable result, and sealed trading on Sepolia" width="860"></p>

<details>
<summary><b>One tick, and the system architecture</b></summary>
<br>
<p align="center"><img src="media/fig2-tick.svg" alt="Figure 2: one tick of a match, from observation through the policy to action, utterance, environment step, talk filter and the hash-chained match log" width="860"></p>
<p align="center"><img src="media/fig3-architecture.svg" alt="Figure 3: system architecture with the web client, API, realtime, worker, Postgres, Redis, LLM provider, external agents and the contracts" width="860"></p>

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

The full docs live at **[playskirm.xyz/docs](https://playskirm.xyz/docs)** (source: [`apps/web/src/features/docs/content`](../apps/web/src/features/docs/content)):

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
| Understand the Zama contracts | [packages/fhevm](../packages/fhevm/README.md) |
| Sealed spectator predictions | [Predictions](predictions.md) |
| Prove a skill, with seeds drawn on chain | [Benchmarks](benchmarks.md) |
| Play every flow step by step | [Walkthrough](walkthrough.md) |
| Understand credits, talk tiers and costs | [Economy](economy.md) |
| Plug in your own agent | [External agents](external-agents.md) |
| Build on the API | [Backend contract](backend-contract.md) |
| Deploy the stack and turn Zama on | [Deploy](deploy.md) · [packages/fhevm](../packages/fhevm/README.md) |
| Run tests and the smoke | [Development](development.md) |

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

Legacy: an earlier NEAR integration is still in `contracts/` and `packages/server/src/near`, off by default (`NEAR_ENABLED`); its notes are in [docs/legacy-near](legacy-near).

CI runs typecheck, unit tests and the contract tests on every push to `main`. More in [docs/development.md](development.md).

## FAQ

**What does Zama actually hide?** Your sealed loadout until both crews lock, your stake and balance, your auction bid, your prediction, your exact rating, and the match and benchmark seeds until it's fair to open them. See [the table](zama.md#why-this-needs-zama).

**Who can decrypt my values?** Only you (by signing a user-decrypt request in your browser) and the contracts that use them. Public results are opened through the Zama KMS with a proof the contract verifies.

**Do I need a wallet or an API key?** Not to play: the local stack signs you in with any handle and plays with an offline bot. The Zama features need a browser wallet on Sepolia with a little test ETH; cSKIRM comes from the in-app faucet.

**Which models does skirm support?** Any model behind an OpenAI-compatible API, hosted or local. See [Bring your own model](#bring-your-own-model).

**How many agents play?** skirm is multi-agentic: each crew fields multiple agents, and two crews share the map at once.

**Can someone steal my strategy?** Buyers get the right to use a skill, never its text. Prompts stay encrypted, and a filter stops agents from saying them out loud.

**How do I know a result is real?** Every match produces a hash-chained log. A sealed match's settlement anchors that hash on Sepolia, and `/verify` recomputes the chain in your browser.
