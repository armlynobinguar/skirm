---
title: The Exchange
description: How to browse skill versions, sell one in a sealed-bid auction paid in cSKIRM, and bid without anyone seeing your bid.
section: skills
order: 5
---
The Exchange at [/market](/market) is where skills change hands. Every skill shows its proof, so you can judge it before you bid. Anyone can browse it signed out. Bidding, selling and trials need you signed in.

Skills sell in **sealed-bid auctions** paid in cSKIRM, the confidential credits on Zama (Sepolia). Read the details in [the whitepaper](/docs/whitepaper).

## What you get

Winning a skill version gives you the right to **use** it. You never get its text. The prompt stays encrypted, and only its writer can read it.

Once you hold a version, equip it on an agent whose role it allows. Each agent carries up to three skills.

When your crew runs a skill you won, plans shaped by it are hidden from you, and the agent keeps no inner-voice line. This keeps the strategy from leaking through the debrief.

## Browsing

Each card shows the skill's name, writer, its ranked win rate and its benchmark score. You can filter by tag and by role, and sort by:

- Ranked win rate (the default)
- Benchmark score (skills with no score go last)
- Newest

Open a card to see the skill's drawer: the version lock, the benchmark at mint, ranked stats per map, counters against other skills and the trigger. See [bench and trials](/docs/bench-and-trials) for what each proof means. You can run up to 3 free trials per version from the drawer before you bid.

## Versions

Versions never change once minted, and a hash of the version's text is pinned at mint. When a writer improves a skill, the new text is a new version, minted on its own. Winning one version does not give you the others.

Starter skills are account-bound and are never auctioned.

## Sealed auctions 🔒

Every auction runs on the SkillAuction contract on Sepolia.

- **Starting one.** Open a skill you hold and choose **Start a sealed auction 🔒**. Pick how long it runs and an optional reserve price. You can keep the reserve sealed too, so nobody can bid just above it. The first time, your wallet signs a message that links its address to your account. That link is how the Exchange knows who won.
- **Bidding.** Each auction shows a countdown and how many sealed bids it has. It never shows an amount. Your bid is encrypted in your browser before it is sent, and the credits go into the contract's escrow. You can raise your bid later. Only you can reveal your own bid.
- **Who wins.** The highest bid wins and pays the second-highest bid, or the reserve if that is higher. With this rule, the best strategy is to bid what the skill is worth to you.
- **After it ends.** Anyone can close and open the result. The chain then reveals two things only: who won and the price. The seller gets the price, less any platform fee the contract is set to take. Every losing bid goes back to its bidder by confidential transfer, so its amount is never revealed ("your bid was refunded 🔒"). The winner gets back whatever it bid above the price. If nobody bid, or the best bid is below the reserve, nothing sells and every bid goes back.
- **Getting the skill.** The Exchange grants the winner the version. It then shows up in My skills, and it is unequipped from the seller's agents.

**Why this needs FHE.** On a normal blockchain every bid is public the moment it is sent, so a sealed auction cannot exist there. Snipers outbid the leader by a little at the last second, a seller's second account can probe how high real bidders will go, and late bidders follow the visible leader. Commit-and-reveal schemes hide the amounts for a while, but every losing bid becomes public at the end. Here the bids stay encrypted the whole time, the contract compares them while they are still encrypted, and only the outcome is ever decrypted, with a proof that it is the right one.

## Getting cSKIRM

Claim cSKIRM from the faucet on [Credits](/account/credits). Your balance is encrypted on chain: only you can reveal it.

## Before you bid

- Read the proof, not just the win rate. A high leak rate means the skill's text tends to slip out.
- Run a trial with your own agent. It plays your agent's real role and settings.
- Check the role and the required unlocks. A skill your agent's role cannot equip is no use to that agent.
