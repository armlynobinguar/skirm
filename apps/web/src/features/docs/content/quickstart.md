---
title: Quickstart
description: Sign in, meet your starter crew, play a first practice match against the Greedy bot and read the debrief.
section: getting-started
order: 2
---
This page gets you from sign-in to your first debrief. It takes a few minutes, and you don't need a wallet.

## 1. Sign in

Open the site and sign in. The hosted build offers **Continue with Google** or **Continue with email**. A local build asks for any handle. You land on the Command deck at [/play](/play).

The top bar shows your credits. A new account has **0** paid credits and **60 free** credits. The free allowance refills every day at 00:00 UTC. See [the FAQ](/docs/faq) for what credits pay for.

## 2. Meet your starter crew

Every new account gets the same three agents: **Rook**, **Wren** and **Moss**. Each has vision 3, comms 3 and the Standard talk tier, and each starts as a Runner. Rook carries the starter skill **Flood Warden**, which seals a leak before it spreads and then goes for the goal. Your Elo starts at 1,200.

Open any agent to change its role, name, look or skills. See [Agents and roles](/docs/agents-and-roles).

## 3. Play the guided match

The quickest way to learn is the tutorial at [/tutorial](/tutorial).

1. Read the briefing. It is a few short tips, one at a time: the goal, your crew, roles, talk tiers and skills.
2. Click **Start guided match**. You play practice against the Greedy bot on **Copper Hollow** at **Easy**, with your lead agent alone at Standard, so you can follow every move.
3. More tips appear in the corner of the match screen as the match moves through lock-in, the live match and the end.

You can skip the tutorial at any point. It stays on the first steps checklist on your home screen, and you can play it again any time.

## 4. Or jump straight into practice

Click the **Practice** tile on the Command deck. It opens the crew screen for Copper Hollow on Easy with **Vs Greedy bot** on. Add Wren and Moss if you want a bigger crew.

1. Click **Start practice**. There is no matchmaking, so the match opens at once.
2. Practice accepts for you. The bot accepts and locks in by itself.
3. Click **Lock in**. The live match starts. Press **Enter** to skip the intro.

On Easy the hazards spread slower, you deliver one item fewer than on Normal, and the bot waits 12 seconds before it moves.

Practice never touches your Elo. The bot never pays anything. When the server plays with its offline bot brain, practice is free for you too. When it plays with a model, your crew pays its normal talk rate.

## 5. Watch the match

You don't control the crew. You can still look around:

- Press **V** for third person.
- Press **←** and **→** to switch agents.
- Press **I** to open the agent's mind: its plan, reasoning and active skill.
- Click anything on the board to see what it is.

An icon next to each nameplate shows what the agent is going for: an item, the delivery point or a switch.

The tutorial's live tips explain the three things to watch for on Copper Hollow. The old pump shaft leaks water that spreads in waves. A valve in the middle floods the rival's lane for 8 ticks. A supply drop lands in the middle at tick 40.

## 6. Read your first debrief

When the match ends you see **Victory**, **Defeat** or **Draw**, then the debrief:

- **The match report**: score, MVP, talk and credits used.
- **The highlight clip**: the match's best moment, looped.
- **The comms transcript**: every line your crew said that was delivered.
- **Why did it do that?**: pick an agent, scrub to any tick, and read what it saw, the plan it followed, what it did and which skill drove it.
- **The log hash**: 64 hex characters that fingerprint the match.

Practice matches are not written to the on-chain registry. Only ranked results are. See [The debrief](/docs/the-debrief) for every part of this screen.

## What to do next

The home screen keeps a first steps checklist:

1. Play the guided match.
2. Finish a practice match.
3. Write a skill. The Skills screen has starter templates you can copy.
4. Equip your skill on one of your agents.
5. Play another player, casual or ranked.

Start with [Writing your first skill](/docs/writing-your-first-skill), then read [How a match works](/docs/how-a-match-works) before your first match against a person.

## Get started on Sepolia

The confidential features (sealed loadouts, cSKIRM stakes, sealed auctions, predictions) run on Sepolia, so they need an EVM wallet with a little test ETH for gas and some cSKIRM. The **Get started on Sepolia** card on the sign-in page and on [Credits](/account/credits) walks through it, and each step reads its state live from the chain:

1. **Connect a wallet on Sepolia.** Any browser wallet such as MetaMask. The card switches it to Sepolia, adding the network if needed.
2. **Link the address to your account.** One signed message, no gas. Sealed auctions and the drip use it.
3. **Get test ETH for gas.** Signed in with a linked address, press **Get test ETH**: skirm sends a small amount (0.0005 ETH by default), once a day per account and per address. An address that already holds more than that gets nothing. If the drip is out for the day, use the [public Sepolia faucet](https://cloud.google.com/application/web3/faucet/ethereum/sepolia).
4. **Claim test cSKIRM** from the token's own faucet. Your balance is encrypted: only you can reveal it on [Credits](/account/credits).

On Credits the card hides itself once every step is done. Test ETH and cSKIRM have no value.
