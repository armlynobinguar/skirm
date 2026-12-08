# @skirm/fhevm

skirm's confidential contracts on the [Zama Protocol](https://docs.zama.org/protocol) (FHEVM), deployed on Sepolia.
The layout mirrors [zama-ai/fhevm-hardhat-template](https://github.com/zama-ai/fhevm-hardhat-template):
Hardhat 2 + `@fhevm/hardhat-plugin` (an in-process FHEVM mock for tests), `@fhevm/solidity` and
OpenZeppelin's [confidential contracts](https://github.com/OpenZeppelin/openzeppelin-confidential-contracts) for ERC-7984.

| Contract | What it is |
| --- | --- |
| `ConfidentialSkirmCredits` (cSKIRM) | ERC-7984 confidential token for stakes and rewards. Balances and transfer amounts are FHE ciphertexts. Owner + approved minters (game contracts) can mint; a public faucet gives testers a fixed amount once per cooldown. |
| `SkirmMatch` | Sealed PvP loadouts: each player commits its crew, skills and talk tiers as encrypted inputs; nobody can read them until both have locked, then both are revealed together with a KMS-verified public decryption. Lock deadline + forfeit. FHE randomness (seed, supply drops). Confidential cSKIRM stake escrow, settled by the game server with the match log hash anchored on chain. |
| `FogSkirm` | Fog Skirm, a short two-player mode played fully on chain: scouts, traps, moves and a hidden seed vial stay ciphertexts; each round is resolved under FHE and only aggregate outcomes go public. See below. |
| `SkillAuction` | Sealed-bid (second-price) auctions of skill versions on the Exchange, paid in cSKIRM: bids are escrowed ciphertexts, the top two are tracked under FHE, only the winner and the clearing price are ever decrypted, and losing bids are refunded confidentially. See below. |
| `BenchmarkSeeds` | Hidden benchmark seeds for minted skill versions: the operator commits a version's prompt hash, which draws an encrypted seed only the operator can read; the results hash is posted before the seed opens, and the seed is revealed with a KMS proof (or forced open by anyone after a deadline). See below. |
| `SkirmBadges` | Deployed at [`0xdA7E50c8c058249Fcc8903D3eE18EBddb1eB8CF8`](https://sepolia.etherscan.io/address/0xdA7E50c8c058249Fcc8903D3eE18EBddb1eB8CF8), not wired in yet. Soulbound achievement badges (ERC-721 that never moves, ERC-5192 `locked`): "player X earned badge Y" is public, the stat behind it (exact wins, streak, fastest goal) is an encrypted `euint32` only the holder can decrypt and may share with one other address. Minted by the operator (the api) once per player and badge. See below. |
| `SkillRoyalties` (**not deployed yet**) | Confidential skill royalties in cSKIRM: when a skill helps its holder win a ranked match, its writer accrues an encrypted amount from a pool funded by SkillAuction's fee and top-ups, and claims it by confidential transfer. Everyone sees that a writer earned and claimed; only the writer sees how much. See below. |
| `MatchPredictions` | Confidential spectator predictions on live matches in cSKIRM: the side and the stake are ciphertexts, the pool split stays hidden until the close at tick 30, only the two totals are opened (with a KMS proof) and each winner's pro-rata payout is computed and paid under FHE. A sealed match's winner is read from SkirmMatch. See below. |
| `PrivateLadder` | An encrypted rating ladder: each player's exact rating is a ciphertext only the player can decrypt, a simplified Elo moves it under FHE, and only a coarse tier (Bronze .. Master) goes public with a KMS proof. See below. |
| `SeasonPrizes` ([`0x5C2276fcc6415FA97ffa7222297dd907d91DdC82`](https://sepolia.etherscan.io/address/0x5C2276fcc6415FA97ffa7222297dd907d91DdC82), not wired in yet) | Season prize pools in cSKIRM: anyone adds encrypted cSKIRM to a season's pool, and at season end the operator posts the ladder's top N and each place is paid its fixed split by confidential transfer. Contributions, the pool and every prize stay ciphertexts. See below. |
| `CosmeticDrops` ([`0xbE50C0fc53dCA53FCF2F6a50e48fd74e061f6feC`](https://sepolia.etherscan.io/address/0xbE50C0fc53dCA53FCF2F6a50e48fd74e061f6feC), not wired in yet) | Earned cosmetic drops (never sold): the game server grants a drop on every 5th ranked win, the coprocessor draws its rarity (`FHE.randEuint8` mapped to a tier under FHE with a public odds table) and only the player can decrypt it. Opening it makes the rarity public with a KMS proof, and the server grants a matching item. See below. |
| `AgentRentals` ([`0xb586735cA0757C5ffc9E622a0dC25a4667D5D2Ca`](https://sepolia.etherscan.io/address/0xb586735cA0757C5ffc9E622a0dC25a4667D5D2Ca), not wired in yet) | One-match agent rentals paid in cSKIRM with sealed prices: the owner's per-match price and the renter's payment stay ciphertexts; the contract checks `amount >= price` under FHE, pays the owner, refunds the change (or everything when short), and only "the rental happened" goes public. See below. |
| `SealedPolls` | **Not deployed yet.** Sealed community votes ("Skill of the week"): each ballot is an encrypted option index, every tally is updated under FHE without a branch, and only the totals are opened at the close, with a KMS proof. See below. |
| `SealedDraft` (**not deployed yet**) | Sealed draft: in draft mode both crews pick their skill bans at the same time as encrypted pool indexes, so nobody can counter-pick. Duplicate and out-of-range picks become passes under FHE; once both picked (or the deadline passed) anyone reveals them together with a KMS-verified public decryption. See below. |
| `SecretMissions` (not deployed yet) | Daily missions with a hidden target: the type is public, N is drawn on chain with FHE randomness, each ranked match is checked under FHE into a per-player encrypted flag, and N plus the completion count open with a KMS proof at day end. See below. |
| `SealedTournament` (**not deployed yet**) | Provably fair tournament brackets: the bracket order comes from an FHE-random seed drawn after registration closes and opened with a KMS proof; the cSKIRM entry fees are escrowed by confidential transfer and the champion and runner-up are paid by confidential transfer (amounts encrypted to each). See below. |
| `SkirmSponsoredDelegate` | **Not deployed yet.** EIP-7702 delegate for gas-sponsored calls: the player's EOA runs it, so skirm's sponsor can pay the gas while the game contracts still see the player as `msg.sender` (input proofs, ACL, operators). Only a call the EOA signed (EIP-712, per-account nonce, deadline) runs. See below and [docs/gas-sponsorship.md](../../docs/gas-sponsorship.md). |

## Setup

From the repo root, `npm install` installs this workspace with the others. Node 20+.

```bash
cp packages/fhevm/.env.example packages/fhevm/.env   # only needed to deploy
```

| Variable | Used for |
| --- | --- |
| `SEPOLIA_RPC_URL` | Sepolia JSON-RPC (default: publicnode) |
| `DEPLOYER_PRIVATE_KEY` | Deployer account (needs Sepolia ETH). Never commit it. |
| `ETHERSCAN_API_KEY` | Optional, for `hardhat verify` |
| `CREDITS_OWNER` | Optional token owner (default: deployer) |
| `FAUCET_AMOUNT` / `FAUCET_COOLDOWN_SECONDS` | Optional faucet settings (default 1,000 cSKIRM per 24 h; 6 decimals) |

## Test

```bash
npm test -w @skirm/fhevm          # hardhat test, FHEVM mock on the hardhat network
npm run typecheck -w @skirm/fhevm # compile (generates typechain types/) + tsc
```

The tests encrypt inputs with `fhevm.createEncryptedInput`, decrypt balances with
`fhevm.userDecryptEuint` and cover the ACL (a third party cannot decrypt someone else's balance),
faucet cooldowns, minter roles and confidential transfers (including the silent zero transfer on
insufficient balance, which is how ERC-7984 avoids leaking balances through reverts).

## SkirmMatch: sealed loadouts

In skirm both players lock in a crew of AI agents (which agents, which of their skills play, how
much they talk) without seeing the rival's. Off chain that rests on trusting the server. On a
transparent chain a commit is readable the moment it lands, so the second player could counter the
first. With FHEVM the picks are ciphertexts until both are locked, and the reveal is verifiable.

**Lifecycle** (`Status`): `None → Open → Locked → Revealing → Revealed → Settled`, or `Open → Forfeited | Cancelled`
at the lock deadline, or `Locked | Revealing | Revealed → Cancelled` when nobody settles in time.

| Call | Who | What |
| --- | --- | --- |
| `createMatch(id, playerA, playerB, lockWindow, minStake)` | a player (or anyone, with both seats open) | `id = keccak256(utf8(offchainMatchId))`. A seat left as `address(0)` goes to the first account that seals it (never both seats to one account). `lockWindow` 1 min to 1 day. `minStake`: public minimum cSKIRM stake per side (0: unstaked). |
| `submitLoadout(id, side, agents[3], skills[3], tiers[3], stake, proof)` | that side's player | Nine `externalEuint8` and one `externalEuint64` stake under one input proof. ACL: only the contract and the submitting player. One submission per side, before the deadline. A staked match pulls the stake into escrow (see below). |
| `reveal(id)` | anyone, once both locked | `FHE.makePubliclyDecryptable` on the 18 loadout handles, the match seed and both "stake ok" flags; emits `RevealRequested(id, handles)`. |
| `finalizeReveal(id, abiEncodedClearValues, decryptionProof)` | anyone | Fetch both from the relayer (`publicDecrypt(revealHandles(id))`); `FHE.checkSignatures` verifies the KMS proof, then the plaintexts are stored (`revealedLoadout`, `randomness`) and emitted (`LoadoutRevealed`, `SeedRevealed`). |
| `revealDrop(id, slot)` | anyone, once the drop is due | Opens supply drop `slot` for public decryption, in slot order, no earlier than `dropDueAt(id, slot)`; emits `DropRevealRequested`. |
| `finalizeDrop(id, slot, abiEncodedClearValue, decryptionProof)` | anyone | Checks the KMS proof for that one handle, stores the value (`randomness`) and emits `DropRevealed`. |
| `forfeit(id)` | anyone, after the deadline while `Open` | One side locked: it wins (`MatchForfeited`, `winner`) and gets its stake back. Neither: `MatchCancelled`. |
| `settle(id, winnerSeat, logHash)` | the `operator` (game server), once, while `Revealed` | Anchors the log head hash, records the result (0, 1 or `NO_SIDE` = draw) and pays the escrow out (`MatchSettled`, `StakePaid`). |
| `refundUnsettled(id)` | anyone, `SETTLE_TIMEOUT` (1 day) after the lock deadline | A locked match nobody settled is cancelled and both stakes go back. |

Public decryption uses the current FHEVM flow (`makePubliclyDecryptable` + off-chain relayer
decryption + on-chain `checkSignatures`), not the old oracle callback.

**Encoding** (`packages/shared/src/sealed-loadout.ts`, shared by the web and the game server), per slot:

- `agents[i]`: 0 = empty, n = the n-th agent (1-based) of the player's roster sorted by agent id;
- `skills[i]`: bitmask over that agent's equipped skills (bit j = j-th equipped skill plays);
- `tiers[i]`: 0 quiet, 1 standard, 2 open.

The contract cannot range-check an encrypted value without leaking it, so the game server
validates the revealed plaintexts (`decodeLoadout`) and refuses anything that does not fit.

**Game flow.** On the PvP lock-in (`NEXT_PUBLIC_ZAMA_ENABLED=1`) the player presses "Seal loadout
on Sepolia": the web sends `v2_seal` (the server stretches the lock-in to `sealedLockMs`, 4 min, and
tells the rival someone is sealing), creates the match if needed, encrypts and submits, waits for the
rival, then team A reveals and finalizes (team B steps in if it does not land). The web then sends
`v2_lock_in { sealed: true }`; realtime (`ZAMA_ENABLED=1`, `SEPOLIA_RPC_URL`, optional
`ZAMA_MATCH_ADDRESS`) reads `revealedLoadout` through `@skirm/server` `EthersSealedMatchReader`,
checks the seat is the address the player declared, and plays exactly that crew. Reading needs no
key; settling the result (below) uses the operator key.

**Hook points**: `_onCreated`, `_onSealed`, `_onBothLocked` (the randomness below is already drawn
when it runs), `_onRevealed` and `_onForfeited`. The stake escrow below is implemented in them.

**Known limits.** Match ids are predictable, so an attacker who knows one could open it first with
fixed seats only if they are one of those seats; with open seats, the off-chain address check makes a
squatted seat fail the sealed lock (the player then locks in normally). Off chain, a side that never
locks plays its queued crew as before; the on-chain forfeit settles the commitment only.

## SkirmMatch: on-chain randomness (match seed and supply drops)

**Fairness goal.** Neither player nor the game server can pick or grind a match's seed, nobody can
know where a supply drop lands before it appears, and afterwards anyone can check every value.

**Draw.** The transaction that seals the second loadout also draws the randomness
(`_drawRandomness`, before `_onBothLocked`):

- the match seed, `FHE.randEuint64()`;
- one value per supply drop slot, `FHE.randEuint16()` × `DROP_SLOTS` (3; maps have at most 3 drops).

Both commitments are already in, so no player can choose a loadout against the seed, and the
coprocessor's randomness cannot be re-rolled by retrying a transaction someone controls. Only the
contract holds ACL access: the players, the game server and the deployer cannot decrypt any of it
(tested: user decryption and public decryption both fail until the reveal). `RandomnessDrawn` logs
the handles.

**Seed reveal.** The seed is the 19th handle of `revealHandles` and opens with the loadouts:
`reveal` makes it publicly decryptable and `finalizeReveal` checks it under the same KMS proof, then
stores it with the start time (`randomness(id).seed`, `startedAt`; `SeedRevealed`). Public decryption
was chosen over granting the server operator ACL: everyone learns the seed at the same moment the
match starts, the server needs no key or ACL of its own, and the value is verifiable by anyone.

**Drop reveals.** Each drop value opens on its own, in slot order, and never early:
`revealDrop(id, slot)` reverts with `DropNotDue` before `startedAt + (slot + 1) × DROP_INTERVAL`
(60 s) and with `DropOutOfOrder` until the previous slot is finalized; `finalizeDrop` checks the KMS
proof for that handle. The official maps land drops 70–140 s into a match, so a value is public at most
a few seconds before its drop lands. Anyone can send both transactions (the players' tabs do, team A
first and team B as fallback); a forged value reverts.

**Game server.** Realtime (`ZAMA_ENABLED`) reads `randomness` with the sealed loadouts and starts the
match on the seed (`createMatch` `seed` + `sealedDrops`, packages/engine v2 `drops.ts`). A sealed drop
cannot land until it is placed: a few ticks before each drop's tick the server reads the chain, and
once the value is stored it places the drop on `sealedDropTile(map, value)` = the map's candidate
tiles (open floor on the centre column, equally far from both crews, top to bottom) at index
`value mod count`. A late reveal delays the drop to the first tick after it is read; if nothing is
revealed within 20 ticks the seed stands in (`seedDropValue`, flagged `fromSeed` in the log), so a
match never stalls. Frames carry `sealedDrops`, so the web hides the map's drop markers.

**Verification.** The match log header commits to the seed (`seed`, `sealedDrops`) and each tick to
the drops placed on it (`drops: [{ slot, value, at }]`), so the log hash anchors them. To check a
match: read `randomness(keccak256(matchId))` (or the `SeedRevealed` / `DropRevealed` events), compare
the seed and each value with the log, recompute `sealedDropTile` for each value, and replay. Each
stored value came through `FHE.checkSignatures`, and anyone can re-run `publicDecrypt` on the handles
for the same plaintexts. The debrief shows every draw with its Etherscan transaction and can publish
the draws the map did not use, so all of a match's randomness ends up public.

## SkirmMatch: confidential cSKIRM stakes and payouts

**Confidentiality goal.** A player can put cSKIRM on a sealed match without the rival, spectators or
the game server learning how much: the stake, the escrow and every payout stay ciphertexts that
only their owner can decrypt. On a transparent chain a stake is a public transfer, so the rival
sees how confident (or how rich) you are before the match starts; here they see a handle.

**Why in SkirmMatch, not a separate contract.** The stake rides the seal: one input proof covers
the loadout and the stake, one operator approval (to SkirmMatch) lets it pull the stake, and the
"stake ok" flags join the loadout reveal batch, so one `publicDecrypt` and one `checkSignatures`
open everything. A separate `SkirmStakes` would need a second approval or ACL hand-offs
(`allowTransient` across contracts) for every amount, and a second reveal round for the flags.

**Stake on seal.** The player first calls `cSKIRM.setOperator(SkirmMatch, until)` (ERC-7984 has no
allowance; the web asks once and sets 30 days). `submitLoadout` then runs
`confidentialTransferFrom(player, SkirmMatch, stake)`. ERC-7984 does not revert on a short balance:
it moves 0. So the escrow stores the amount actually transferred (the returned handle) and derives
`stakeOk = transferred >= minStake` as an `ebool`. Nothing about the amount is public; the seal
succeeds either way, so even "this player was short" stays hidden until the reveal.

**Matched pot.** Once both are sealed, `matched = FHE.min(FHE.select(ok0, staked0, 0), FHE.select(ok1, staked1, 0))`:
each side risks the smaller valid stake, and a side whose stake is not ok does not count as locked in
the escrow (the pot is 0). At `reveal` the two flags open with the loadouts (handles 20 and 21 of
`revealHandles`); `finalizeReveal` checks and stores them (`StakeChecked`, `escrow(id).stakeOkClear`).
That is the only thing anyone learns about a stake: yes or no.

**Settlement.** The game server (`operator`, set at deploy, changeable by the owner) posts
`settle(id, winnerSeat, logHash)` after the match. It stores the head of the match's hash-chained
log (`settlement(id)`: the on-chain anchor the verifier checks) and pays out by confidential transfer:

| Result | Winner | Loser / other side | Treasury |
| --- | --- | --- | --- |
| Win | its stake + `matched` − fee | its stake − `matched` (the unmatched excess) | fee = `feeBps` of `2 × matched` |
| Draw (`NO_SIDE`) | its stake back | its stake back | — |
| A stake not ok | `matched` is 0: both stakes back | | — |
| Lock forfeit (one side sealed) | the locked side takes the pot: its own stake | — | — |
| Cancelled (`refundUnsettled`) | both stakes back | | — |

The fee is computed as `(pot / 10000) × bps + (pot % 10000) × bps / 10000` so it cannot overflow 64
bits; `feeBps` is fixed per match at creation (max `MAX_FEE_BPS` = 10%). Each payout handle
(`escrow(id).paid`) only decrypts for its recipient (and the contract); `matched` only for the
contract. `settle` reverts for anyone but the operator (`NotOperator`) and on a second call
(`WrongStatus(Settled)`). Draws, forfeits and cancels also go through `_pay`, so every amount that
leaves the escrow is a confidential transfer.

**Game flow.** On the lock-in the web shows "Stake (🔒 encrypted)" (default and minimum
`NEXT_PUBLIC_ZAMA_MIN_STAKE`, 10 cSKIRM; 0 makes sealed matches unstaked), approves SkirmMatch as
operator once, and encrypts the stake with the loadout. Realtime (`ZAMA_ENABLED`, plus
`ZAMA_OPERATOR_PRIVATE_KEY` for the operator account) settles each sealed match when it ends, in the
background (a void or unstored result settles as a draw). Without the key it logs a warning and
does not settle; players can still `refundUnsettled` after the timeout. The debrief shows the public
flags, a "Settled on Sepolia" link, and "Payout: 🔒 Reveal", which user-decrypts the player's own
stake and payout.

**Known limits.** A player who stakes 0 still gets the rival's loadout revealed (the flags open with
the loadouts), but risks nothing and can win nothing; the game itself is played and recorded
normally. The operator is trusted to post the true winner; the anchored log hash makes a false
result detectable (see "Verify a sealed round" below), not impossible.

## Verify a sealed round (anyone, in the browser)

`/verify?id=<matchId>` (apps/web `src/features/verify`, behind `NEXT_PUBLIC_ZAMA_ENABLED`) checks a
sealed round against SkirmMatch with no wallet: a read-only ethers `JsonRpcProvider` on
`NEXT_PUBLIC_SEPOLIA_RPC_URL` (default publicnode). The debrief of a sealed match links to it
("Verify this round"). The comparison is pure and unit-tested (`sealed.ts`), and the chain read is
separate (`sealedChain.ts`):

| Check | Compares |
| --- | --- |
| Commitments came first | both `LoadoutSealed` events come before `RandomnessDrawn` (block, log index) |
| Seed is genuine | `SeedRevealed` (only emitted after `FHE.checkSignatures` in `finalizeReveal`) and `randomness().seed` equal the log header `seed` |
| Drops are genuine | each logged drop `value` equals `randomness().drops[slot]` (or `seedDropValue(seed, slot)` when `fromSeed`), and its tile equals `sealedDropTile(map, value)` |
| Loadouts played as sealed | `revealedLoadout` per side against the header crews: crew size, talk tiers (casual), distinct roster indices whose order agrees with the agent ids; with a roster, a full `decodeLoadout` |
| Result anchored | `settlement().logHash` equals the recomputed hash-chain head; `winner` equals the log result's seat (draw `NO_SIDE`) |
| Replay | the logged actions and drops replayed through `@skirm/engine` reach the logged result |
| Never revealed 🔒 | stake and payout handles (`escrow()`, `StakePaid`) stay encrypted; only the public "stake ok" flags are shown |

Every event takes `matchId` as its first indexed argument, so one `eth_getLogs` filter (address and
topic1) returns a match's events. The page walks back from the latest block in 10k-block windows
until it finds `MatchCreated`, and stops at the deploy block: `deployBlocks` in
`generated/index.ts` (from `deployments/sepolia.json`) or `NEXT_PUBLIC_ZAMA_MATCH_FROM_BLOCK`.
Without either, it goes about 6 weeks back. The roster that maps indices to agent ids is private,
so a live check covers what the revealed plaintexts alone prove. `?id=fixture-sealed-round` (and
`~wrong-seed`, `~wrong-drop`, `~wrong-crew`, `~wrong-log-hash`, `~edited-log`) shows the checks on a
labelled fixture: a real engine match with the SkirmMatch record it would leave behind.

## FogSkirm: Fog Skirm, a fully on-chain hidden-information mode

A small game that only works with FHE. Two scouts on a 5×5 marsh; a seed vial is hidden somewhere
in the middle row. Find it, carry it back to your home row, and avoid the two flood switches your
rival planted on your side of the board where you cannot see them. Ten rounds, simultaneous moves,
every move a transaction. Play it at `/fog` (apps/web `src/features/zama/fog`, behind
`NEXT_PUBLIC_ZAMA_ENABLED`, linked from the PvP hub).

**How to play.**

1. *Create* (`createGame(opponent, moveWindow, trap0, trap1, proof)`): plant your two flood switches
   (encrypted tile indices, one input proof), pick the move clock and optionally invite one address
   (else the seat is open). Share the game id.
2. *Join* (`joinGame(id, trap0, trap1, proof)`): the rival plants theirs. This transaction draws the
   vial (`FHE.randEuint8() mod 5` on row 2) after both trap sets are committed, places both scouts on
   their home rows and starts round 1.
3. *Each round* both players `submitMove(id, direction, proof)`: an encrypted 0 stay, 1 north,
   2 east, 3 south, 4 west. In the UI you click a glowing tile next to your scout. The second move
   resolves the round under FHE in the same transaction.
4. *Publish the outcome*: either client public-decrypts the three outcome handles through the relayer
   and sends `finalizeRound(id, clear, proof)`; `FHE.checkSignatures` rejects forged values.
5. The game ends when a carrier reaches its home row (winner), after round 10 (draw), or by
   `claimTimeout` once the move deadline passes: the only player who moved wins, nobody moved is a
   draw. `cancelGame` calls off a game nobody joined.

**Rules** (resolved for both scouts at once, in this order; `packages/shared/src/fog-skirm.ts` is the
same logic in TypeScript):

| Step | Under FHE |
| --- | --- |
| Move | `FHE.select` on each direction and board edge: off the board or an unknown code means you stay. Positions are kept as encrypted row, column and tile. |
| Trap | Your tile equals a live rival trap (`FHE.eq`): you are sent home, that trap is spent (set to 255) and a carried vial drops back to its tile. |
| Tag | Both scouts on one tile knock the vial loose. |
| Pickup | Alone on the vial tile while nobody carries it. Both arriving together: nobody gets it. |
| Delivery | The carrier on its home row wins. |
| Sense | Each player gets two pings: distance band to the vial and to the rival scout (Manhattan distance; 0 = on or next to you, 1 = 2–3 steps, 2 = 4+). |

Traps are planted on the rival's half: side 0 on tiles 10–19 (rows 2–3), side 1 on tiles 5–14
(rows 1–2). The contract cannot reject an out-of-band trap without revealing it, so it turns it into
an inert 255 under FHE (the planter can see that when it decrypts its own traps).

**What stays hidden, from whom.**

| Value | Who can decrypt it during the game |
| --- | --- |
| Your traps (as planted and live) | You |
| Your scout's tile, whether you carry the vial, whether you were just hit | You |
| Your vial ping | You |
| The rival ping (symmetric) | Both players |
| Every move, both scouts' rows and columns, the vial | Nobody (only the contract's ACL) |
| Per round: "a trap went off", "the vial is carried", winner | Everyone, after `finalizeRound` (KMS-verified) |

When the game ends, `_end` makes every planted trap, the vial column, both final tiles and every
move of every finalized round publicly decryptable (`revealHandles`, `GameRevealRequested`).
`finalizeGameReveal` checks them against the KMS proof and stores them (`replay`, `GameRevealed`).
**Verify this game** on the game-over screen replays that history with the shared rules and checks
that every round's public outcome, the final positions and the winner match the chain.

**Why a transparent chain breaks it.** Without FHE the traps would be in `createGame`'s calldata and
in storage, so the rival reads them on a block explorer before moving; every position and move
would be public, so there is no fog; and a vial drawn from public randomness is visible the moment it
is drawn. Commit-reveal does not fix it either: resolving a round needs comparisons between hidden
values every round (is my scout on your trap, on the vial, on your tile?), so someone would have to
reveal to resolve, or trust a referee. Here the contract computes on ciphertexts, nobody knows the
full board, and the public outcome comes with a proof.

**Gas and HCU** (FHEVM mock, `npx hardhat test test/FogSkirm.ts` prints them; HCU limits per tx on
the coprocessor: 20,000,000 total, 5,000,000 sequential depth):

| Call | Gas | HCU | HCU depth |
| --- | ---: | ---: | ---: |
| `createGame` | 533,855 | 380,032 | 138,000 |
| `joinGame` (draws the vial, first pings) | 1,771,699 | 3,721,640 | 931,000 |
| `submitMove`, first of the round | 219,553 | 0 | 0 |
| `submitMove`, second (resolves the round) | 2,853,642 | 6,955,652 | 1,006,000 |
| `finalizeRound` | 142,180 | 0 | 0 |
| `finalizeRound` that ends the game (opens up to 27 handles) | 991,939 | 0 | 0 |
| `finalizeGameReveal` | 463,186 to 480,953 | 0 | 0 |

The resolving move is the heaviest transaction: about 35% of the per-transaction HCU budget and 20%
of the depth budget, and about 2.9 M gas, well under Sepolia's block gas limit. A full 10-round game
is about 35 M gas across both players.

**No stake.** Fog Skirm is unstaked for now: an escrow would add an operator approval and a payout
path to every game, and the point of the mode is the hidden-information mechanic. cSKIRM stakes
live in SkirmMatch.

**Known limits.** The vial column is `randEuint8 mod 5`, so column 0 is drawn with probability
52/256 and the others 51/256. A round that is resolved but not finalized has no timeout: anyone can
send `finalizeRound`, so it only needs the relayer. Ping history is kept in the player's browser
(the chain keeps the latest pings only). A spectator sees only the public outcomes until the end.

## SkillAuction: sealed-bid skill auctions in cSKIRM

Sellers auction a skill version on the Exchange and bidders submit encrypted bids, paid in cSKIRM.
Nobody, the seller included, can read a bid while the auction runs or after it ends; when it closes
only two numbers become public: who won and the clearing price. Play it from the Exchange (apps/web
`src/features/zama/auctions`, behind `NEXT_PUBLIC_ZAMA_ENABLED`): a "Sealed auctions 🔒" row on the
Exchange tab, and a bid box or "Start a sealed auction 🔒" in a skill's detail.

**Flow.**

1. *Create*: `createAuction(skillRef, endTime, reserve)` with a public reserve, or
   `createAuctionSealedReserve(skillRef, endTime, encReserve, proof)` with an encrypted one.
   `skillRef = keccak256("skirm-skill:<skillId>:<version>")` (`skillRefPreimage` in
   `packages/shared/src/sealed-auction.ts`) ties the auction to one off-chain skill version without
   putting its name or text on chain. The seller then registers it with the api (`POST /zama/auctions`),
   which checks the seller's linked EVM address, the skill reference and that it holds the version.
2. *Bid*: `bid(auctionId, encAmount, proof)`, after making SkillAuction a cSKIRM operator once. The
   contract pulls the amount with `confidentialTransferFrom` and adds what *actually arrived* to the
   bidder's sealed total: ERC-7984 moves 0 on a short balance instead of reverting, so an unfunded
   bid counts as 0 and nobody learns that it was unfunded. One sealed total per address; a second
   `bid` raises it. The public sees "N sealed bids" (a count); the bidder can user-decrypt its own.
3. *Close* (anyone, after `endTime`): with no bids the auction fails at once. Otherwise it computes
   `met = first >= reserve` and opens exactly two handles for public decryption,
   `met ? winnerIndex : 0` and `met ? price : 0`.
4. *Finalize* (anyone): `finalize(auctionId, clear, proof)` checks the KMS proof with
   `FHE.checkSignatures`, records the winner and price, pays the seller `price - fee` and the
   treasury the fee, and emits `Won(auctionId, skillRef, winner, seller, price)` (or `Failed`).
5. *Refund* (anyone, paid to the bidder): `refund(auctionId, bidder)` sends a loser its whole escrow
   and the winner `total - price`, both as ciphertexts. Pulled per bidder so `finalize` stays O(1)
   under the per-transaction HCU limit.

**Pricing: Vickrey (second price).** The highest total wins and pays `max(second, reserve)`. Ties go to
the earlier bidder at the tied value. Truthful bidding is the dominant strategy, which fits a market
where nobody can see the others anyway. The contract tracks the top two totals and the winner index
under FHE in O(1) per bid (no loop over bidders). With `t` the bidder's new total and `i` its index:
`beats = t > first`, `first' = max(first, t)`, `firstIdx' = beats ? i : firstIdx`, and
`second' = (firstIdx == i) ? second : (beats ? first : max(second, t))`. `vickreyOutcome` in
`packages/shared/src/sealed-auction.ts` is the same rule on plaintexts, and the tests compare them.

**What stays hidden, from whom.**

| Value | Who can decrypt it |
| --- | --- |
| A bidder's total (every bid and raise) | That bidder only, before and after the close |
| The running highest and second-highest totals, the leader | Nobody (only the contract's ACL) |
| An encrypted reserve | The seller only; public only if it ends up being the price |
| How many addresses bid | Everyone (`bidders`) |
| Winner and clearing price | Everyone, after `finalize` (KMS-verified) |
| A losing bid's amount, its refund | That bidder only, forever |

In a second-price auction the clearing price is the runner-up's bid (or the reserve): that one
number is the price by design, but the runner-up's identity is never revealed.

**Why sealed bids need FHE.** On a transparent chain every bid is in the calldata and in storage the
moment it lands, so the auction degenerates: snipers outbid the leader by 1 in the last block, a
seller's shill account probes how high real bidders go, and late bidders herd behind the visible
leader. Commit-reveal hides amounts but leaks everything at reveal time (every losing bid becomes
public), lets a losing bidder refuse to reveal, and needs escrow sized without knowing the bid. Here
the escrow itself is a ciphertext, the ranking is computed on ciphertexts, and only the outcome is
ever decrypted, with a proof.

**Off chain.** The worker (`apps/worker/src/auction-processor.ts`, `grantWonAuctions` in
`packages/server/src/zama/auctions.ts`) polls auctions past their end and, once the chain says won,
grants the version to the account linked to the winning address through the Exchange's own sale
path (`MarketRepo.recordSale`, currency `cskirm`, keyed by the auction so a retry never sells twice).
A winner without a linked address is granted as soon as it links one (`PUT /zama/evm-link`, a
personal_sign of `evmLinkMessage(accountId, address)`).

**Gas and HCU** (FHEVM mock, `npx hardhat test test/SkillAuction.ts` prints them; HCU limits per tx
on the coprocessor: 20,000,000 total, 5,000,000 sequential depth):

| Call | Gas | HCU | HCU depth |
| --- | ---: | ---: | ---: |
| `createAuction` (public reserve) | 319,227 | 128 | 32 |
| `createAuctionSealedReserve` | 418,436 | 96 | 32 |
| `bid`, first from an address | 698,650 | 1,284,096 | 480,000 |
| `bid`, a raise | 673,975 | 1,556,064 | 697,000 |
| `close` | 276,580 | 480,064 | 273,000 |
| `close` with no bids | 30,911 | 0 | 0 |
| `finalize` (sells, pays seller and treasury) | 750,775 | 1,172,192 | 586,032 |
| `finalize` (no sale) | 99,277 | 0 | 0 |
| `refund` | 414,671 | 719,032 | 502,000 |

Every call is under 8% of the per-transaction HCU budget and 14% of the depth budget, and the cost
of a bid does not grow with the number of bidders.

**Known limits.** One open auction per skill version, and no fixed-price listing beside it (the
api refuses both). The auction moves the Exchange's ownership record; with the legacy integration
on (`NEAR_ENABLED`), moving its skill token is left to a follow-up. An
auction nobody finalizes stays in `Closing` (anyone can finalize; the seller has the incentive).

## AgentRentals: agent rentals in cSKIRM with sealed prices

**Deployed** at [`0xb586735cA0757C5ffc9E622a0dC25a4667D5D2Ca`](https://sepolia.etherscan.io/address/0xb586735cA0757C5ffc9E622a0dC25a4667D5D2Ca) (constructor `(cSKIRM, no treasury, 0 bps)`), deployed on Sepolia on 4 Dec 2026 but not yet recorded in `deployments/sepolia.json`, so the apps keep it off until it is (see [Deployed but not wired in yet](#deployed-but-not-wired-in-yet) below).

A player can rent another player's agent for one match: the agent plays with its owner's skills,
which the renter never sees (realtime withholds their plans). Here the price is sealed too: the owner
posts an encrypted per-match price, the renter pays an encrypted amount, and neither number is ever
public. Played from the agent editor ("Offer for rent 🔒") and the crew screen ("Rent 🔒 for one
match") when `NEXT_PUBLIC_ZAMA_ENABLED=1` and NEAR is off.

**Flow.**

1. *Offer*: `postOffer(agentRef, encPrice, proof)`. `agentRef = keccak256("skirm-agent:<agentId>")`
   (`agentRefPreimage` in `packages/shared/src/sealed-rental.ts`) ties the offer to one off-chain agent
   without putting its name or skills on chain. The fee and the owner's share are computed from the
   price under FHE right away, with the fee terms of that moment. The owner registers it with the api
   (`POST /zama/rentals/offers`), which checks the `OfferPosted` event: its owner is the caller's linked
   EVM address and its agent reference is an agent the caller owns.
2. *Rent*: `rent(offerId, encAmount, proof)`, after making AgentRentals a cSKIRM operator once. The
   contract pulls the amount (a short balance moves 0, as everywhere in ERC-7984), then, branch-free:
   `ok = transferred >= price`; the owner gets `ok ? price - fee : 0`, the treasury `ok ? fee : 0`, and
   the renter `ok ? transferred - price : transferred` back, all in the same transaction. Exact pay
   refunds 0, overpay refunds the change, underpay refunds everything. `ok` is made publicly
   decryptable (`RentRequested(passId, offerId, renter, okHandle)`).
3. *Confirm* (anyone; the renter's tab does it): `confirm(passId, clear, proof)` checks the KMS proof
   and emits `Rented(passId, offerId, renter)` or `RentRefused(...)`.
4. *Pass*: the renter's tab sends the confirm transaction hash to the api
   (`POST /zama/rentals/passes { txHash }`). The api reads the receipt from Sepolia, takes the `Rented`
   events this contract emitted for the caller's linked address, checks the pass with `getPass` and
   records a one-match pass in the existing `rentals` table, keyed by the contract and pass id so a
   retry never grants twice. The pass is used up like any other (a void match keeps it).
5. *Withdraw*: `withdrawOffer(offerId)`, the owner only. Rentals already paid still confirm.

**What stays hidden, from whom.**

| Value | Who can decrypt it |
| --- | --- |
| The price per match | The owner only, for good |
| What a renter sent | That renter only, for good |
| What the owner was paid, the change refunded | Each through its own cSKIRM balance |
| Whether the payment covered the price | Everyone, after `confirm` (one bit: a rental either happens or not) |
| Who rented which offer, and the pass id | Everyone (`Rented`) |
| How many rentals an offer had | Everyone (`getOffer(id).rentals`) |

**Why FHE.** On a transparent chain every rental shows its price, so owners undercut each other to
the last unit and every renter's spending is public. Here the price is a ciphertext the contract
compares against, and the only thing that becomes public is that a rental happened.

**Gas and HCU** (FHEVM mock, `npx hardhat test test/AgentRentals.ts` prints them):

| Call | Gas | HCU | HCU depth |
| --- | ---: | ---: | ---: |
| `postOffer` (with a fee: 128-bit multiply and divide) | 423,346 | 2,083,096 | 2,083,064 |
| `rent` (pull, compare, three transfers) | 1,498,056 | 2,823,256 | 1,217,000 |
| `confirm` | 96,370 | 0 | 0 |

**Known limits.** An owner can post an encrypted price of 0 (the UI refuses it; the contract cannot
check without opening the price). An offer withdrawn on chain but not through the api stays listed
until its next rental attempt reverts. A rental nobody confirms keeps the renter's change paid back
already, but grants no pass until someone sends `confirm`.

## BenchmarkSeeds: hidden benchmark seeds drawn on chain

Every minted skill version plays a hidden gauntlet of 6 matches; the seed decides each match's map
and difficulty. Before this contract the picks came from an HMAC with a private server key, so
writers had to trust the operator not to leak the key or grind it for a friend. Now the seed is
drawn with FHE randomness after the prompt is committed, stays encrypted while the benchmark runs,
and is revealed with a proof afterwards. The worker drives it (`apps/worker/src/benchmark-seeds.ts`,
`packages/server/src/zama/benchmark-seeds.ts`); the Exchange shows the badge and "Verify benchmark"
(apps/web `src/features/zama/benchmarks`).

**Flow.**

1. *Commit* (operator only): `commit(skillRef, promptHash)`, with `skillRef = keccak256("skirm-skill:<skillId>:<version>")`
   (`skillRefPreimage`, the same reference SkillAuction uses) and the version's prompt sha256. The
   same transaction draws one `euint64` seed (`FHE.randEuint64`) and gives the operator ACL on it. A
   version commits once: a re-commit reverts, so the seed can't be redrawn.
2. *Draw*: the worker user-decrypts the seed with the relayer SDK's node build and maps it to the
   six picks (`benchmarkSeedPicks` in `packages/shared/src/benchmark-seeds.ts`): value `i` is bits
   `[10i, 10i+10)` (`splitSeed` on chain gives the same numbers), its map is
   `PRACTICE_MAPS[(v >> 1) % n]` and its difficulty `v & 1` (easy, normal).
3. *Publish* (operator only): `publish(skillRef, resultsHash, scoreBps)` with `resultsHash =
   keccak256(logHead1 ‖ … ‖ logHead6)` in play order. Only then does the seed become publicly
   decryptable, so the results are fixed before anyone else can see the seed.
4. *Finalize* (anyone): `finalize(skillRef, cleartext, proof)` checks the KMS proof
   (`FHE.checkSignatures`) and stores the seed; `seedsOf` returns the six values.
5. *Forced reveal* (anyone): `forceReveal(skillRef)` once `revealDeadline` (the reveal window,
   fixed at commit) has passed without a publish. The seed opens with no results: a visible
   missed benchmark.

Events: `Committed`, `Published`, `ForcedReveal`, `Revealed`, `OperatorSet`, `RevealWindowSet`.

**Why commit is operator-only.** Skill references are public, so if anyone could commit, a griefer
could commit a version first with a wrong prompt hash, and the real benchmark could never commit (a
version commits once).

**Trust trade-off.** The operator is on the seed's ACL because it has to know the picks to play the
matches, so it can learn the seed before the run. It still can't *choose* the seed (the
coprocessor draws it after the prompt hash is fixed), can't redraw it, and can't change the results
after the seed is public. Nobody else, the writer included, can read the seed until the publish.
That is strictly better than the keyed hash, where the key could leak or be ground for a friend
and nothing could be checked afterwards.

**What stays hidden, from whom.**

| Value | Who can decrypt it |
| --- | --- |
| The seed, from commit to publish | The operator only (and this contract) |
| The seed, after publish or a forced reveal | Everyone, stored on chain after `finalize` |
| Prompt hash, results hash, score | Everyone (public, bound before the seed opens) |

**One euint64 or six euint32.** The six picks need 10 bits each, so one 64-bit draw covers them. The
suite measures both draws with the same ACL work (`contracts/test/SeedDrawProbe.sol`, test only):

| Draw | Gas | HCU | HCU depth |
| --- | ---: | ---: | ---: |
| 6 × `randEuint32` | 535,086 | 144,000 | 24,000 |
| 1 × `randEuint64` | 123,898 | 24,000 | 24,000 |

One draw is about 4.3× cheaper in gas and 6× in HCU. It is also one handle to user-decrypt and one to
prove at the reveal. Off-chain the split is a shift and a mask.

**Gas and HCU** (FHEVM mock, `npx hardhat test test/BenchmarkSeeds.ts` prints them):

| Call | Gas | HCU | HCU depth |
| --- | ---: | ---: | ---: |
| `commit` (draws the seed) | 191,021 | 24,000 | 24,000 |
| `publish` (opens the seed) | 94,011 | 0 | 0 |
| `forceReveal` | 68,825 | 0 | 0 |
| `finalize` (checks the KMS proof) | 116,445 | 0 | 0 |

**Known limits.** The map index is `(v >> 1) % n` over 9 bits, so with a map count that doesn't
divide 512 the first `512 mod n` maps are each drawn with probability higher by 1/512. The
picks use the current `PRACTICE_MAPS` list; changing that list changes how old seeds map, so
"Verify benchmark" is only meaningful against the list the benchmark ran with.

## MatchPredictions: confidential spectator predictions

Spectators back team A or team B on a live match, staked in cSKIRM. On a transparent chain a
prediction market leaks as it fills: late bettors herd behind the visible pool, everyone follows the
whale, mempool watchers front-run each bet's side and size, and in skirm the players themselves
could read the crowd's sentiment mid-match. Here the side (an `ebool`, true = team B) and the
amount (`euint64`) are encrypted in the spectator's browser, under one input proof, so while betting
is open nobody sees how the pool splits. Only two numbers are ever opened, the total per side, and
only after the close. The realtime server drives it (`apps/realtime/src/v2/predictions.ts`,
`packages/server/src/zama/predictions.ts`); the web has the live "Predict 🔒" panel and the
debrief's "Claim 🔒" (apps/web `src/features/zama/predictions`).

**Flow.**

1. *Open* (operator): `openMarket(matchKey, closesAt)` on a PvP match's first frame, with
   `matchKey = keccak256(utf8(matchId))` (the SkirmMatch key). `closesAt` is the close tick's
   expected time plus slack: a backstop only.
2. *Predict*: `predict(matchKey, encBacksB, encAmount, proof)`, one per address. The amount is
   capped at `MAX_STAKE` under FHE (`FHE.min`) and pulled with `confidentialTransferFrom` (the
   spectator first makes this contract a cSKIRM operator). ERC-7984 moves 0 on a short balance, so
   only what arrived counts: an unfunded prediction silently stakes 0. Both totals move on every
   prediction (`totalA += select(backsB, 0, stake)`, `totalB += select(backsB, stake, 0)`), so the
   transaction doesn't reveal the side. The predictor gets ACL on its side and stake. The two
   players of a sealed match (SkirmMatch knows their addresses) can't predict on it.
3. *Close*: the operator at tick 30 (`PREDICTION_CLOSE_TICK`, before late-game information exists),
   or anyone after `closesAt`. Both totals become publicly decryptable; an empty market is void.
4. *Reveal* (anyone): `revealTotals(matchKey, clear, proof)` checks the KMS proof
   (`FHE.checkSignatures`) and stores the totals: the odds are public.
5. *Resolve*: `resolve(matchKey, winnerSide)`. If SkirmMatch knows the match (a sealed match) the
   winner is read from `SkirmMatch.settlement` and the argument is ignored. The `settle` call that
   pays the players' own stakes and anchors the log hash then also decides the market, so anyone can
   resolve it and the operator can't post a different result. A forfeited or cancelled sealed match
   voids the market, and an unsettled one reverts `MatchNotSettled`. Any other match has no on-chain
   record, so the operator's value is taken (operator only). Its log stays verifiable off-chain. A
   draw (`NO_SIDE`) or a winning side nobody backed voids the market. `voidStale` (anyone) voids a
   market nobody resolved within `RESOLVE_TIMEOUT` (1 day) of `closesAt`.
6. *Claim*: `claim(matchKey)` pays the stake back on a void market. Otherwise it pays
   `select(backedWinner, stake + winnings − fee, 0)`, with `winnings = stake × losing / winning`
   and `fee = winnings × feeBps / 10000` (sent to the treasury, also under `select`). A loser's
   payout is an encrypted 0, the same shape on chain as a win.

Events: `MarketOpened`, `Predicted`, `MarketClosed`, `TotalsRevealed`, `MarketResolved`,
`MarketVoided`, `Claimed`, `OperatorSet`, `FeeSet`.

**Division and overflow.** FHE division only takes a plaintext divisor, which is why the totals are
public before anyone claims. Then `FHE.div(FHE.mul(stake, losing), winning)` runs on the encrypted
stake with plaintext totals. Stakes are capped at `MAX_STAKE` (100,000 cSKIRM = 1e11 base units)
and markets at `MAX_PREDICTORS` (10,000), so a total is at most 1e15 and never wraps a `euint64`.
`stake × losing` can still reach 1e26 > 2^64, so that one product is widened to `euint128`. The
quotient is at most `losing`, so it fits back in `euint64`. `winnings × feeBps` stays under 2^64.
Rounding is down, so the payouts never exceed the pool.

**Rounding remainder.** Each winner's `winnings = stake × losing / winning` is an integer division
under FHE, rounded down, so the winners' winnings can add up to slightly less than the losing total.
The difference stays in the contract: less than 1 base unit per winning predictor, so at most
(winners − 1) base units per market. The fee doesn't add to it: it is cut from each winner's rounded winnings and sent to the
treasury. `MatchPredictions` has no sweep or withdraw function, so the remainder can't be taken out
by anyone, the owner included; it is locked for good. A void market has no remainder (every stake is
refunded in full). `test/MatchPredictions.ts` ("rounding remainder") pins it: stakes of 10 and 20
cSKIRM against 7 leave exactly 1 base unit in the contract after every claim.

**What stays hidden, from whom.**

| Value | Who can decrypt it |
| --- | --- |
| A predictor's side and stake | That predictor only (and this contract), forever |
| The running totals, while open | Nobody but this contract |
| The totals, after close | Everyone (KMS proof, stored by `revealTotals`) |
| A claimant's payout (0 for a loser) | That claimant only |
| Predictor count, who predicted, who claimed | Everyone (public by design: transaction senders) |

**Gas and HCU** (FHEVM mock, worst case in the suite; `npx hardhat test test/MatchPredictions.ts`
prints them):

| Call | Gas | HCU | HCU depth |
| --- | ---: | ---: | ---: |
| `openMarket` | 157,010 | 64 | 32 |
| `predict` (cap, transfer, two selects + adds) | 716,024 | 1,170,096 | 574,000 |
| `close` (operator, opens both totals) | 103,205 | 0 | 0 |
| `revealTotals` (checks the KMS proof) | 97,930 | 0 | 0 |
| `resolve` (operator's result) | 49,270 | 0 | 0 |
| `resolve` (winner read from SkirmMatch) | 52,673 | 0 | 0 |
| `resolve` (draw → void) | 48,674 | 0 | 0 |
| `claim` (resolved: 128-bit mul/div, fee, two transfers) | 839,074 | 4,607,194 | 3,642,064 |
| `claim` (void refund) | 379,744 | 586,032 | 369,000 |

The resolved `claim` is the heaviest call: the 128-bit scalar multiply and divide dominate its HCU,
and it stays under the per-transaction limits (20M global HCU, 5M depth).

**Known limits.** Spectators see the count of predictions, and who predicted from the transaction
senders. Payouts round down, and the remainder stays in the contract for good (see *Rounding remainder*). The close tick is enforced by the
operator (and by the UI). On chain only `closesAt` is enforced, which is why it is set tight around
the close tick.

## SeasonPrizes: confidential season prizes

**Deployed** at [`0x5C2276fcc6415FA97ffa7222297dd907d91DdC82`](https://sepolia.etherscan.io/address/0x5C2276fcc6415FA97ffa7222297dd907d91DdC82) (constructor `(cSKIRM, operator 0xBF0e…5c6D, the default split)`), deployed on Sepolia on 4 Dec 2026 but not yet recorded in `deployments/sepolia.json`, so the apps keep it off until it is (see [Deployed but not wired in yet](#deployed-but-not-wired-in-yet) below).

With NEAR off the season leaderboards lost their prize pool. SeasonPrizes brings it back in cSKIRM,
confidentially. The worker drives the payout (`apps/worker/src/season-prizes.ts`,
`packages/server/src/zama/season-prizes.ts`); the web shows "Prize pool 🔒 cSKIRM", "Add to the
pool" and a winner's "Your prize 🔒 · Reveal" on the Leaderboards (apps/web
`src/features/zama/prizes`).

**Flow.**

1. *Fund* (anyone, any time before the payout): `fund(season, encAmount, proof)`, with `season` the
   off-chain season number (`seasons.number`, from 1). The amount is pulled with
   `confidentialTransferFrom` (the funder first makes this contract a cSKIRM operator); only what
   arrived counts, so a short balance adds 0. The funder can decrypt its own running contribution.
2. *Pay out* (operator, once per season): when the worker locks a season it posts the final top N,
   best first, with `payout(season, winners)`; a place whose player has no linked wallet is
   `address(0)`. Place i gets `floor(pot / 10000) × splits[i]`, with pot = the season's pool plus the
   carry, by `confidentialTransfer`. The token grants the winner (and this contract) access to the
   amount, so each winner can decrypt its own prize and nobody else can.
3. *Carry*: unlinked or missing places, splits under 10000 and the `pot % 10000` dust (under 0.01
   cSKIRM) stay in the contract as the carry and join the next season paid out.

The split is a contract setting (`setSplits`, owner; default the off-chain
`DEFAULTS.season.splitBps`: 30/20/15/5×7 %), not a payout argument: the operator decides who placed
where (from the public standings), never what a place is worth.

**Guards.** `AlreadyPaid` (a season pays once, and takes no contributions after), `DuplicateWinner`
(one address cannot hold two places), `TooManyWinners` (more places than the split), `NotOperator`,
`InvalidSeason` (season 0).

**Why the pool total is never made public.** The splits are public, so a public pot would give away
every prize (`prize_i = pot × split_i`), which defeats paying them confidentially. A total revealed
during the season would also let anyone diff two reveals around a contribution and learn its amount.
The public sees how many contributions a season took and who placed (the standings are on the
leaderboard anyway). One limit is inherent to a public split: a winner knows its own prize, so it
can work out the pot. Amounts stay hidden from everyone who did not place.

**Arithmetic.** FHE division only takes a plaintext divisor and `pot × bps` can pass 64 bits, so the
pot is divided once into one basis point (`unit = pot / 10000`) and each share is the scalar
multiple `unit × splits[i]`, which never exceeds `pot × splits[i] / 10000`. The carry is
`pot − unit × paidBps`, with `paidBps` the plaintext sum of the paid places. That keeps a ten-place
payout to one division, eleven scalar multiplies and ten transfers.

| Value | Who can decrypt it |
| --- | --- |
| A contribution total | That funder only |
| The season pool, the carry | Nobody but this contract |
| A prize | That winner only |
| Contribution count, who funded, who placed | Everyone (transaction senders and the public standings) |

**Gas and HCU** (FHEVM mock; `npx hardhat test test/SeasonPrizes.ts` prints them):

| Call | Gas | HCU | HCU depth |
| --- | ---: | ---: | ---: |
| `fund` | 506,794 | 586,064 | 369,000 |
| `payout` (10 places) | 3,636,261 | 10,914,640 | 3,564,000 |

A ten-place payout stays under the per-transaction limits (20M global HCU, 5M depth); `MAX_PLACES`
is 10 for that reason.

## Selective disclosure: show one value to one address

A player can show one confidential value to one chosen address without making it public: their
PrivateLadder rating, their cSKIRM balance or their escrowed SkillAuction bid. **This works on the
live Sepolia contracts. No contract change and no redeploy.**

Each of those values is stored with `FHE.allowThis(value)` and `FHE.allow(value, player)`. The Zama
ACL lets any account already allowed on a handle allow another one (`ACL.allow(handle, account)`
checks only that the caller is allowed). So the player's wallet calls the ACL directly (Sepolia ACL
`0xf0Ffdc93b7E186bC2f8CB3dAA75D86d1930A433D`, from `ZamaConfig.sol`), and the viewer user-decrypts
the handle against the same contract, because the KMS needs both the viewer and the contract on the ACL.
No `shareWith` function and no separate registry contract are needed.

What a grant covers, and doesn't:

- **This value, now.** A grant is on one ciphertext handle. A rating changes after every ranked match,
  a balance with every transfer, stake, payout or faucet claim, and a bid when it is raised. Each
  change writes a new handle the viewer can't read unless it is shared again.
- **For good.** The ACL has no revoke for a handle, so a grant can't be taken back.
- **Passed on.** The viewer is now allowed on the handle, so it can allow others the same way.
- `ACL.delegateForUserDecryption` (revocable, with an expiry) covers *every* handle of a contract
  for a delegate, not one value, so it is not used here.

`test/SelectiveDisclosure.ts` checks each of these on the mock for the three values: the holder can
grant, the viewer can decrypt, a stranger can't decrypt, a non-holder can't grant, a new handle is
not covered, and the viewer can pass it on. The web's **Share 🔒** button (next to Reveal on the
rating, the balance and your own bid) sends the grant and gives a `/zama/viewer?…` link. The
recipient opens it, connects that wallet and decrypts the value. Any other wallet sees "Not shared
with this wallet".

## PrivateLadder: draws

> **Draw adjustment: in code, needs redeploy; the live contract ignores draws.** The PrivateLadder on
> Sepolia (`0xD87047D0…E841`) predates it: a reported draw counts as a match and moves no rating.
> The ABI only gains two constants (`STEP_DRAW`, `DRAW_SHIFT_BITS`), so the web and the servers work
> with either contract. Redeploying (`DEPLOY_CONTRACTS=PrivateLadder`) starts a fresh ladder: every
> player registers again and starts from a new dithered rating.

Real Elo moves a draw's favourite down and the underdog up by K × (E − 0.5). Under FHE the
higher-rated player gives `min(STEP_DRAW, gap / 16)` points (STEP_DRAW = 8) to the lower-rated one:
`gap / 16` is a shift right, it stays within 2.5 points of the real Elo change up to a gap of 200,
and the cap binds from a gap of 128. Which player is higher stays encrypted: `FHE.max`/`FHE.min`
give the two ratings in order and two `FHE.select`s write them back, with no branch on a ciphertext.
Players within 16 points (equal ones included) keep their ratings. The shift is at most a sixteenth
of the gap, so the two ratings move toward each other without crossing and stay inside FLOOR ..
CEILING. Both tiers are recomputed and opened for `revealTier`, as after a win. A forfeited or
cancelled sealed match counts as played but is not a draw and moves no rating; a sealed match
settled with `NO_SIDE` is a draw. The same rule in plain TypeScript is `ladderDraw` in
`packages/shared/src/private-ladder.ts`.

**Gas and HCU** (FHEVM mock, worst case in the suite; `npx hardhat test test/PrivateLadder.ts`
prints them):

| Call | Gas | HCU | HCU depth |
| --- | ---: | ---: | ---: |
| `register` | 157,890 | 116,000 | 116,000 |
| `report` (win/loss) | 800,060 | 2,346,416 | 1,118,032 |
| `report` (draw) | 710,115 | 2,138,320 | 914,032 |
| `report` (draw, from SkirmMatch) | 731,013 | 2,138,320 | 914,032 |
| `revealTier` | 93,996 | 0 | 0 |
| `isCloseMatch` | 173,501 | 442,000 | 297,000 |

A draw costs a little less than a win (no encrypted dither, one fewer band compare) and stays well
under the per-transaction limits (20M global HCU, 5M depth).

## CosmeticDrops: earned drops, rarity sealed until you open it

**Deployed** at [`0xbE50C0fc53dCA53FCF2F6a50e48fd74e061f6feC`](https://sepolia.etherscan.io/address/0xbE50C0fc53dCA53FCF2F6a50e48fd74e061f6feC) (operator 0xBF0e…5c6D), deployed on Sepolia on 4 Dec 2026 but not yet recorded in `deployments/sepolia.json`, so the apps keep it off until it is (see [Deployed but not wired in yet](#deployed-but-not-wired-in-yet) below).

**Goal.** Reward play with a cosmetic whose rarity nobody can pick or know in advance, skirm
included, and let the player decide whether it ever goes public. A drop is **earned** (every 5th
ranked win), never bought: the contract takes no payment and the shop has no drops to sell.

**Lifecycle** (`Status`): `None → Sealed → Opening → Claimed`. A drop the player never opens stays
`Sealed` for good.

| Call | Who | What |
| --- | --- | --- |
| `grant(dropId, player)` | the `operator` (realtime server) | Draws `roll = FHE.randEuint8()` and `rarity` from it under FHE (`ge` against the three public thresholds, then a `select` chain). ACL: this contract and `player` only, not the operator. `dropId = keccak256("skirm-drop:<accountId>:ranked-wins:<n>")` (`dropIdPreimage` in packages/shared): a known id reverts `AlreadyGranted`, so a milestone earns one drop. Emits `Granted(dropId, player, rollHandle, rarityHandle)`. |
| peek | the player, off chain | User-decrypts `rarityHandle(dropId)` (EIP-712 request, the KMS re-encrypts to a key in the tab). Nothing changes on chain. |
| `claim(dropId)` | the player only, once | `makePubliclyDecryptable` on the roll and the rarity; emits `ClaimStarted(dropId, player, handles)`. A second claim reverts `WrongStatus`; anyone else reverts `NotPlayer`. |
| `finalizeClaim(dropId, abiEncodedClearValues, decryptionProof)` | anyone | `FHE.checkSignatures` over `claimHandles(dropId)` = (roll, rarity), then checks `rarity == rarityOf(roll)` and stores both; emits `Claimed(dropId, player, roll, rarity)`. |

**Odds** (public constants, `odds()`): one uniform roll 0..255 per drop; Common is rolls 0..159
(160/256 = 62.5%), Rare 160..223 (25%), Epic 224..247 (9.375%), Legendary 248..255 (3.125%).
`rarityOf(roll)` is the same mapping in plaintext, so every claimed drop is checkable: read
`getDrop(dropId)` (or the `Claimed` event) and recompute the rarity from the stored roll; the roll
itself came through the KMS proof. The tests also run 256 draws on the mock and check every rarity
against the table and the spread against the odds.

**Item.** The server grants the item on `Claimed`: one the player does not own yet from the
rarity's pool (`DROP_POOL` and `pickDropItem` in packages/shared/src/cosmetic-drops.ts), chosen by
the drop id, so the pick is fixed and repeatable. If the player owns the whole rarity it moves up a
rarity, then down.

**Trust model.** The operator decides who earns a drop and when, never what is in it, and cannot
read it. A player cannot re-roll (one draw per drop id) and cannot claim someone else's drop.

**Gas and HCU** (FHEVM mock, `npx hardhat test test/CosmeticDrops.ts` prints them):

| Call | Gas | HCU | HCU depth |
| --- | ---: | ---: | ---: |
| `grant` (draws the roll, maps the rarity) | 382,713 | 344,128 | 240,000 |
| `claim` (opens two handles) | 102,480 | 0 | 0 |
| `finalizeClaim` (checks the KMS proof) | 98,153 | 0 | 0 |

**Known limits.** A drop is only granted when the player has linked an EVM address by the time of
the milestone win; wins before the link earn nothing on chain. That a drop exists and when it was
granted is public (the transaction), just not what is in it.

## SkirmBadges: soulbound achievement badges with an encrypted stat

**Deployed** at [`0xdA7E50c8c058249Fcc8903D3eE18EBddb1eB8CF8`](https://sepolia.etherscan.io/address/0xdA7E50c8c058249Fcc8903D3eE18EBddb1eB8CF8), but the address in `generated/index.ts` is still `null`: until
it is recorded in `deployments/sepolia.json` and `generated/index.ts` (or `ZAMA_BADGES_ADDRESS` is set) the api and the
web keep the old behaviour. Its operator is the shared operator `0xBF0e…5c6D`, not a separate badges
account, so either give the api that key (and accept that it can race realtime for a nonce) or
deploy a new SkirmBadges with `BADGES_OPERATOR` set to a dedicated account before turning badges on.

skirm's achievements (`ACHIEVEMENTS` in `packages/shared/src/quests.ts`: first win, 25 wins, a
7-day streak, a goal before 2:00, ...) used to be minted as soulbound tokens on a NEAR contract. On
Zama a badge proves the threshold in public and keeps the number behind it private: everyone can see
that an address earned "Veteran", nobody but the holder can see whether that took 25 wins or 400.

| What | Who sees it |
| --- | --- |
| "Address X holds badge Y" (`hasBadge`, `badgeOf`, `BadgeMinted`, the ERC-721 token) | Everyone |
| The stat (`statHandle`, an `euint32`) | The holder, plus the one viewer it granted |
| The viewer a holder granted (`badgeOf().viewer`, `StatAccessGranted`) | Everyone |

| Call | Who | What |
| --- | --- | --- |
| `mint(player, badgeId, stat, proof)` | the `operator` (the api) | Once per (player, badge): `AlreadyMinted` after that, `NotOperator` for anyone else. `stat` is an `externalEuint32` the server encrypted for this contract and its own address; ACL: the contract and the player. Emits `BadgeMinted` and ERC-5192 `Locked`. |
| `grantStatAccess(badgeId, viewer)` | the holder | `FHE.allow` for one more address. Once per badge (`ViewerAlreadyGranted`): FHEVM ACL grants cannot be withdrawn, so a second viewer would be a second permanent leak. |
| `revoke(player, badgeId)` | the owner | Burns a badge minted by mistake; the operator may then mint it again. |
| `transferFrom`, `safeTransferFrom`, `approve`, `setApprovalForAll` | anyone | Revert with `Soulbound`. |

`badgeId = keccak256("skirm-badge:<achievementId>")` (`badgeIdPreimage` in
`packages/shared/src/zama-badges.ts`). The stat is the achievement's progress value at mint time (the
exact win count, streak length, quests claimed), except "Two-minute drill", whose progress is a yes/no:
its stat is the fastest goal in seconds (`achievementStat`).

**Why the server encrypts the stat.** The game server computes the stat from the player's match
history and is the only party that should set it. The relayer SDK's node build makes the encrypted
input in the api, bound to (SkirmBadges, the operator address), which is the `msg.sender` that
`FHE.fromExternal` checks. Encrypting in the browser and relaying it would let a player seal any
number they like. The plaintext never reaches the chain: calldata carries the ciphertext and its
input proof. The operator knows the stat (it computed it) but is not on the ACL, so it cannot decrypt
it on chain afterwards (tested).

**Why a revoke.** A soulbound badge cannot be moved or fixed by its holder, so a badge minted to the
wrong address (an EVM link changed between unlock and mint) or for a cheating account would otherwise
be permanent. The revoke sits with the owner (a cold key), not the operator (a hot server key): a
leaked operator key can mint junk but cannot erase real badges. The old stat handle keeps its ACL
(FHEVM grants are permanent) but nothing on chain points to it any more.

**Off chain.** With `ZAMA_ENABLED=1`, SkirmBadges deployed (or `ZAMA_BADGES_ADDRESS`) and an operator
key (`ZAMA_BADGES_OPERATOR_PRIVATE_KEY`, else `ZAMA_OPERATOR_PRIVATE_KEY`), the api
(`packages/server/src/zama/badges.ts`, `apps/api/src/controllers/quests.controller.ts`) mints a badge
to the player's linked EVM address on its own when the achievement unlocks, or when the player presses
Mint badge (`POST /achievements/:id/badge`; 422 `evm_link_required` without an address). Sends go
through the operator queue. A mint whose answer was lost but that landed on chain counts as minted
(`hasBadge`), and a pending mint older than 10 minutes can be taken over. The achievements card
(`apps/web/src/features/zama/badges`) shows "Badge 🔒 on Sepolia" with an explorer link and "Reveal
the stat", a user decryption by the holder's wallet.

**Gas and HCU** (FHEVM mock, `npx hardhat test test/SkirmBadges.ts` prints them):

| Call | Gas | HCU | HCU depth |
| --- | ---: | ---: | ---: |
| `mint` | 331,683 | 0 | 0 |
| `grantStatAccess` | 70,828 | 0 | 0 |

**Known limits.** Which badges an address holds is public by design, and so is the minimum the stat
must be (the achievement's target). Badges go to the address linked at mint time; a player who links a
new address keeps the old badges there. Granting a viewer cannot be undone.

## SealedPolls: sealed community votes (not deployed yet)

Every ISO week the community votes for the "Skill of the week" among the Exchange's top skills. On a
transparent chain every ballot is in the calldata, so the running count is public from the first
vote: late voters pile onto the leader, and anyone paying for votes can check that they were cast.
Here a ballot is an encrypted option index and the running tallies are ciphertexts, so there is no
crowd to follow and no vote to prove. Only the final totals are ever decrypted, after the week ends,
with a proof. The web has the "Community vote 🔒" panel on the Exchange tab (apps/web
`src/features/zama/polls`, behind `NEXT_PUBLIC_ZAMA_ENABLED` and a deployed SealedPolls); the worker
opens and closes the weekly poll (`apps/worker/src/poll-processor.ts`,
`packages/server/src/zama/sealed-polls.ts`).

**Flow.**

1. *Create* (operator or owner): `createPoll(pollId, title, labels, endTime, allowlistOnly)` with 2 to
   8 public labels (at most 32 bytes each) and an end time at most 30 days away. `pollId =
   keccak256("skirm-poll:skill-of-the-week:<ISO week>")` (`pollIdPreimage` in
   `packages/shared/src/sealed-polls.ts`), so the worker's weekly job can't open a second poll for a
   week. Each tally starts as an encrypted 0 only the contract can read.
2. *Vote*: `vote(pollId, encChoice, proof)`, an `externalEuint8` option index encrypted in the
   voter's tab. For every option `i`: `tally_i += asEuint32(choice == i)`. Every vote touches every
   tally the same way and nothing branches on the choice, so neither the transaction nor the tallies
   say what it was. An index that matches no option is a blank ballot (counted in `voters` only; the
   web never sends one). The voter gets ACL on its ballot.
3. *Change* (optional, until the end): a second `vote` first takes the old ballot off under FHE
   (`tally_i -= asEuint32(old == i)`), then adds the new one. `voters` counts addresses, not
   transactions.
4. *Close* (anyone, from `endTime`): the tallies become publicly decryptable. A poll nobody voted in
   is finalized at once with zero totals.
5. *Finalize* (anyone): `finalize(pollId, clear, proof)` checks the relayer's KMS proof with
   `FHE.checkSignatures` and stores the totals (`getPoll(pollId).results`, `PollFinalized`). A forged
   total reverts. The worker sends close and finalize on its next passes; the panel's "Publish the
   totals" lets any viewer do it.

Events: `PollCreated`, `Voted` (voter, count, whether it was a change; never the choice),
`PollClosed`, `PollFinalized`, `AllowlistSet`, `OperatorSet`.

**Eligibility: anyone, or an allowlist.** A poll is open to any address, or (`allowlistOnly`) to the
addresses the operator passes to `setAllowlist`. The weekly poll is open to anyone: it is a
community pick, not governance, so one address one vote is enough. A cSKIRM-balance rule was left
out on purpose. The contract has no ACL on a holder's balance handle (ERC-7984 grants it to the
holder and the token only), so each voter would first have to grant it with an extra ACL
transaction, again after every transfer changes the handle; and anyone can claim the faucet, so a
balance would not keep sybils out anyway.

**What stays hidden, from whom.**

| Value | Who can decrypt it |
| --- | --- |
| A ballot (and every earlier ballot of a voter who changed it) | That voter only, before and after the close |
| The running tallies | Nobody while the vote is open (only the contract's ACL) |
| The totals | Everyone, after `finalize` (KMS-verified) |
| How many voted, which addresses voted, who changed a vote | Everyone (transaction senders) |

Tested on the mock: a stranger, the operator and the owner can't decrypt a ballot, before or after
the totals are public; the tallies can't be decrypted while the vote is open; the totals of 15
voters (8 options, with changes and a blank) equal the plaintext count (`pollTally`).

**Gas and HCU** (FHEVM mock, worst case in the suite; `npx hardhat test test/SealedPolls.ts` prints
them; HCU limits per tx on the coprocessor: 20,000,000 total, 5,000,000 sequential depth):

| Call | Gas | HCU | HCU depth |
| --- | ---: | ---: | ---: |
| `createPoll` (8 options) | 594,565 | 256 | 32 |
| `vote`, first (3 options) | 393,772 | 540,096 | 180,032 |
| `vote`, first (8 options) | 714,499 | 1,440,256 | 180,032 |
| `vote`, a change (8 options) | 944,135 | 2,880,512 | 305,032 |
| `close` | 296,810 | 0 | 0 |
| `finalize` (checks the KMS proof) | 173,129 | 0 | 0 |

A vote costs 180,000 HCU per option (an `eq`, a cast and an `add`), twice that for a change, and
the depth does not grow with the options (they run in parallel). The worst case, changing a vote on
an 8-option poll, is about 14% of the per-transaction HCU budget and 6% of the depth budget. The
suite asserts both limits.

**Known limits.** Which addresses voted is public (they sent the transactions), and a single person
can vote from several addresses on an open poll. Poll ids are predictable, but only the operator or
the owner can create one. A poll nobody closes stays open past its end (anyone can close it; the
worker does). The labels are the skill names at the time the poll opened.

## SealedDraft: simultaneous encrypted picks (not deployed yet)

**What it fixes.** skirm's draft mode (a casual queue) bans skills before lock-in: each crew bans one
of the rival crew's equipped skills (`DEFAULTS.draft.bansPerSide`). Taken in turns, crew B sees crew
A's ban before making its own and can answer it: a counter-pick. Ranked has no pick phase besides the
crew lock-in, which SkirmMatch already seals. SkirmMatch's sealed loadout is a crew, not a pick from
a pool, and the deployed contract cannot grow a new call, so the draft gets its own small contract.

**How it works.** Both players submit their picks as `externalEuint8` (1-based indexes into the pool
they pick from, 0 = pass). Until both have picked, nobody can read a pick: not the rival, not the
game server, not a block explorer; only the player who made it (ACL). Then anyone calls `reveal`, and
the plaintexts come back through the relayer with a KMS proof that `finalizeReveal` checks on chain.

| Call | Who | What |
| --- | --- | --- |
| `createDraft(id, playerA, playerB, poolSizes[2], picks, window)` | a player (or anyone, both seats open) | `id = keccak256(utf8(offchainMatchId))`, the same key as SkirmMatch. `poolSizes`: how many items side 0 and side 1 pick from (public: the size of each crew's ban pool). `picks` 1 to 3 per side. `window` 1 min to 1 day. |
| `submitPicks(id, side, picks[3], proof)` | that side's player | Three `externalEuint8` under one proof; only the first `picks` are kept. One submission per side (`AlreadyPicked`), before the deadline (`PickClosed`). An open seat goes to the first picker. |
| `reveal(id)` | anyone, once both picked or after the deadline | Marks the picks publicly decryptable (`RevealRequested`). A side that never picked passes; with no picks at all the draft resolves at once (`DraftRevealed`). Before that: `PickStillOpen`. |
| `finalizeReveal(id, abiEncodedClearValues, decryptionProof)` | anyone | `FHE.checkSignatures`, then the picks are stored (`revealedPicks`) and emitted (`PicksRevealed` per side). |

**Conflict rules, under FHE.** They run in `submitPicks`, so no rule leaks a value and the stored
handles are already normalized: a pick past the side's pool size becomes a pass
(`select(le(p, poolSize), p, 0)`), and a pick equal to an earlier pick of the same side becomes a
pass (`select(eq(p, prev), 0, p)`), so a side never spends two bans on one item. The two sides pick
from different pools (each bans the rival's skills), so they cannot clash with each other.

**Game flow.** On the ban screen (`NEXT_PUBLIC_ZAMA_ENABLED=1`) the player picks a skill under
"Sealed draft 🔒" and presses "Seal my ban on Sepolia". The tab sends `v2_draft_seal`; realtime
(`ZAMA_ENABLED=1`, SealedDraft configured) turns the draft simultaneous for both crews, as long as no
ban has landed yet: no more turns, one window of 180 s, each crew's pool fixed as it stands. The tab
creates the draft if needed (90 s window), encrypts the pick, submits it and waits; the rival shows
only as "Rival has picked 🔒". Once both picked, or the deadline resolved a rival who never did,
team A reveals and finalizes (team B steps in if it does not land), the tab shows "✓ revealed on
Sepolia" with the transaction, and sends `v2_draft_revealed`. Realtime reads `revealedPicks` through
`@skirm/server` `EthersSealedDraftReader`, checks the seat is the address the player declared and the
pool matches its own, and lands every ban at once (flagged `sealed` in `v2_draft` and the debrief).
A rival without a wallet bans off chain in the same window; the server holds that ban unseen until
both are in. A crew whose bans never came in passes.

**Deploy.** It takes no constructor arguments: `DEPLOY_CONTRACTS=SealedDraft npm run deploy:sepolia
-w @skirm/fhevm`, then commit `deployments/sepolia.json` and `generated/index.ts`. Until then the
web shows "not deployed yet" and realtime refuses `v2_draft_seal` (`zama_off`);
`ZAMA_DRAFT_ADDRESS` / `NEXT_PUBLIC_ZAMA_DRAFT_ADDRESS` point both at a draft deployed by hand.

**Known limits.** Pool sizes and the number of picks are public, and so is who picked (the
transaction sender). The server checks a draft's pool sizes against its own; a draft created with
other sizes makes its picks pass.

## SecretMissions: daily missions with a hidden target (not deployed yet)

> **Not deployed yet.** `SecretMissions` is tested on the FHEVM mock only; its address in
> `deployments/sepolia.json` / `generated/index.ts` is `null` until the user deploys it
> (`DEPLOY_CONTRACTS=SecretMissions`, see *Deploy to Sepolia*). Until then the server and the web leave it off.

Each UTC day has one mission. Its **type** is public ("deliver the goal in at most N rounds"); its
**target N** is a ciphertext nobody can read: not the players, not the game server that runs it,
not the deployer. Every ranked match is checked against N under FHE; each player keeps an encrypted
"completed" flag only they can decrypt; and once the day is over N and the number of players who
completed it are revealed, with a KMS proof, by anyone.

**Why N is drawn on chain.** If the server picked N it would know it, and the same server submits
the metrics, so it could leak N or steer who completes. `setMission(kind)` draws
`N = min + FHE.randEuint16(span)` in the opening transaction; only the contract holds ACL access to
it, and one mission per day means the draw cannot be re-rolled. The operator chooses the type (a
fixed rotation in the worker, `secretMissionKindForDay`), never the number.

**Mission types** (`kind`, as `SECRET_MISSIONS` in `packages/shared/src/secret-missions.ts`). They use
what a stored ranked match row already holds (packages/engine v2 `MatchResult` plus the debrief's
talk count), so the reward check after the reveal recomputes them from the database:

| kind | Text | Metric (on a win; anything else is `NOT_MET` = 65535) | Check | N |
| --- | --- | --- | --- | --- |
| 0 `goal_rounds` | Deliver the goal in at most N rounds | `ticks` of a goal win | `metric <= N` | 60 .. 123 (ranked plays 150) |
| 1 `quiet_win` | Win a match sending at most N lines of talk | the crew's team lines sent | `metric <= N` | 2 .. 17 |
| 2 `win_margin` | Win by exactly N delivered | own score minus the rival's | `metric == N` | 1 .. 2 |

| Call | Who | What |
| --- | --- | --- |
| `setMission(kind)` | operator, once per day | Opens today's mission (`today() = block.timestamp / 1 day`) and draws N; `MissionSet(day, kind, targetHandle)`. |
| `submit(day, matchKey, player, metric, proof)` | operator | `day` must be today (a match that ended before midnight is dropped after it). The metric is an `externalEuint16` the server encrypts with the relayer SDK, bound to (contract, operator). `met = metric <= N` (or `==`), `flag = flag OR met`, the encrypted count goes up on the first completion only. The flag is ACL'd to `player` (and the contract). Once per (match, player). `Submitted(day, player, matchKey, flagHandle)`. |
| `requestReveal(day)` | anyone, after the day ends | `makePubliclyDecryptable` on N and the count; `RevealRequested(day, handles)`. |
| `finalizeReveal(day, clear, proof)` | anyone | `FHE.checkSignatures` on `revealHandles(day)`, stores `target` and `completions`; `MissionRevealed`. A forged value reverts. |
| `completedHandle(day, player)` | view | The player's flag; the web user-decrypts it ("Check my progress 🔒"). |

**What leaks, what does not.** The first completion makes nothing public: the count is a
ciphertext until the day ends. Every ranked match is submitted (losses as `NOT_MET`), so who was
submitted says nothing about who won. A player learns one bit per match ("am I done?"), which is the
game. Known limit: the operator could submit metrics for an address it controls and decrypt that
flag to narrow N down; every submission is a public `Submitted` event, so such probing is visible on
chain, and it can neither change N nor read anyone else's flag.

**Game flow.** The worker (`ZAMA_MISSIONS_POLL_MS`, 5 min) opens today's mission and reveals
yesterday's (`requestReveal` + public decryption + `finalizeReveal`). After each stored ranked match,
realtime submits the metric of every player who queued with a linked EVM address, through the
operator queue. The api serves `GET /zama/secret-mission` and `POST /zama/secret-mission/claim`: once
N is public it recomputes the player's ranked matches of that day and pays the daily quest reward
(10 credits, the quest claim path, once per day). The home hub shows the card.

Gas and HCU on the FHEVM mock (worst case in `test/SecretMissions.ts`):

| Call | Gas | HCU | HCU depth |
| --- | ---: | ---: | ---: |
| `setMission` (randEuint16 bounded, add) | 207,665 | 116,032 | 116,000 |
| `submit` (fromExternal, le/eq, and/not/or, add) | 313,725 | 257,034 | 233,032 |
| `requestReveal` | 102,356 | 0 | 0 |
| `finalizeReveal` (checks the KMS proof) | 97,525 | 0 | 0 |

## SealedTournament: FHE-random brackets, cSKIRM entry and prizes (not deployed yet)

**Fairness goal.** Nobody, neither a player nor skirm, can choose who meets whom. Off chain, skirm
seeded brackets by Elo, which is fair but predictable and fully in the server's hands; a server that
wanted to could put two friends on opposite sides or a favourite against the weakest field. Here
the bracket is a shuffle driven by a seed the FHEVM coprocessor draws after the last seat is taken,
so the field is fixed before anyone (the server included) can know the seed, and anyone can recompute
the bracket from the revealed seed.

**Flow.**

| Call | Who | What |
| --- | --- | --- |
| `createTournament(id, size, entryFee, regClosesAt)` | operator (the api) | `id = keccak256(utf8(tournamentId))`. Size 4, 8 or 16. `entryFee` in cSKIRM base units (public: it is the posted price of a seat; 0 for free). Registration window up to 30 days. |
| `register(id)` | each player, from their wallet | After `cSKIRM.setOperator(SealedTournament, until)`, pulls the fee with `confidentialTransferFrom` (a trivially encrypted amount). ERC-7984 moves 0 on a short balance, so the contract keeps what actually arrived, adds it to the encrypted pool and sets bit `seat` of an encrypted paid mask when it equals the fee. One seat per address (`AlreadyRegistered`). |
| `closeRegistration(id)` | anyone, once full | Draws the seed (`FHE.randEuint64()`, ACL: this contract only) and makes it and the paid mask publicly decryptable (`SeedDrawn`). |
| `finalizeSeed(id, clear, proof)` | anyone | `FHE.checkSignatures` over `seedHandles(id)`, then stores the seed and who paid, and builds the bracket on chain (`SeedRevealed(id, seed, bracket)`). |
| `recordResult(id, round, slot, winner)` | operator | The winner must be one of the match's players (`matchPlayers`); an unpaid player cannot beat a paid one (`UnpaidCannotWin`). The final ends it and pays the prizes. |
| `cancel(id)` / `refund(id, entrant)` | operator; anyone when registration ran out unfilled or 30 days after the draw / anyone | Cancelled tournaments give each entrant back what arrived from them, by confidential transfer, once. |

**The bracket from the seed.** `shuffle(seed, n)` is a Fisher-Yates shuffle of the registration
order driven by splitmix64: for `i` from `n-1` down to 1, swap `i` with `next() mod (i+1)`. Position
`p` of the result is bracket position `p`; positions `2k` and `2k+1` meet in first-round match `k`,
and the winners of matches `2k` and `2k+1` meet next (the even feeder hosts). splitmix64 is a few
64-bit multiplies and shifts, so Solidity's `unchecked` uint64 arithmetic and the BigInt code in
`packages/shared/src/sealed-tournament.ts` (`sealedBracketOrder`) agree bit for bit; the tests
compare them on edge seeds for every size. The modulo bias is below 2^-59 for 16 entrants.

**Why not weight by PrivateLadder tier.** A tier-weighted draw would need the tiers inside the
shuffle (public anyway) and a rule for how strongly to weight them, which is a balance choice the
contract would freeze. A pure shuffle has no knobs: the seed alone decides it, which is the property
players can check.

**Why a paid mask, not a flag per seat.** FHE handles are derived from the operation and its
inputs. Two entrants whose transfer both moved 0 get the very same "paid" handle, and a public
decryption batch cannot hold one handle twice. One 16-bit mask (`or(mask, shl(asEuint16(ok), seat))`)
is unique per tournament and opens with the seed under one proof.

**Prizes.** When the final is recorded, the pool pays `WINNER_BPS` (70%) to the champion and the
rest to the runner-up, both computed under FHE and sent by `confidentialTransfer`; each prize handle
(`entryOf(...).prize`) decrypts only for its recipient. A runner-up whose entry never arrived gets
nothing and the champion takes the pool. Since a paid player always beats an unpaid one, the
champion has paid whenever anyone has. `sealedPrizeSplit` in packages/shared is the same split.

**What is public, what is not.**

| Value | Who can read it |
| --- | --- |
| Entry fee, entrants, seed (after the reveal), bracket, results | Everyone |
| Whether each entrant paid in full | Everyone, from the reveal on (the fee is public, so this is what makes a seat real) |
| What arrived from an entrant | That entrant (and the contract) |
| The pool | The contract only (it equals fee × paid seats, so its size can be worked out) |
| Each prize | Its recipient (and the contract) |
| The seed before the reveal | Nobody: not the operator, not the players |

**Off chain.** A tournament made with "Sealed seeding" (`POST /tournaments` with `sealed: true` and
`entryFee`) is created on chain by the api's operator. Players register from their wallet and then
join; the api checks the seat on chain. When the field is full the api draws and reveals the seed
(`closeRegistration`, relayer `publicDecrypt`, `finalizeSeed`), builds the first round from the
on-chain bracket and records each decided match back on chain through the operator queue
(`packages/server/src/zama/sealed-tournament.ts`). An unpaid entrant's match against a paid one is
decided at once for the paid side.

**On the page.** The tournament page (`apps/web/src/features/zama/tournaments`, behind
`NEXT_PUBLIC_ZAMA_ENABLED`) shows "Entry: N cSKIRM" and the join flow, then "Bracket seeded on
Sepolia 🔒→✅" with the seed, a link to the `finalizeSeed` transaction (the KMS proof) and
"Recompute bracket": it reads `getTournament`, `entrantsOf` and `bracketOf` from Sepolia with no
wallet, re-runs `sealedBracket` in the browser and also checks the api's first round against it.
The finalists get "Your prize 🔒 · Reveal" (user decryption of `entryOf(...).prize`), and entrants
of a cancelled tournament "Refund my entry".

**Gas and HCU** (FHEVM mock, `npx hardhat test test/SealedTournament.ts` prints them):

| Call | Gas | HCU | HCU depth |
| --- | ---: | ---: | ---: |
| `createTournament` | 176,549 | 64 | 32 |
| `register` (transfer, eq, mask, pool) | 628,102 | 894,096 | 369,032 |
| `closeRegistration` (draws the seed) | 166,434 | 24,000 | 24,000 |
| `finalizeSeed` (KMS proof, 4-seat bracket) | 399,698 | 0 | 0 |
| `recordResult` | 63,145 | 0 | 0 |
| `recordResult` (final: split and two transfers) | 838,729 | 2,414,064 | 1,666,000 |

**Known limits.** The operator is trusted to post the true winners (each one is a match with a
public log, as for SkirmMatch); the contract makes sure the results follow the seeded bracket. If
the operator never records the final, anyone can cancel 30 days after the draw and every entrant is
refunded.

## SkillRoyalties: confidential skill royalties in cSKIRM

**Not deployed yet**: the contract, its tests, the server and the web are in place; the user deploys
it (`DEPLOY_CONTRACTS=SkillRoyalties`, below) and commits `deployments/sepolia.json` and `generated/`.
Until then `sepolia.contracts.SkillRoyalties` is null and every part of the feature stays off.

With NEAR off, writers lost their NFT resale royalties. This brings them back on Zama, privately: a
writer's earnings are nobody else's business, not the players who won with the skill, not the game
server, not rival writers.

**Pool and funding rule.** The pool is whatever cSKIRM the contract holds beyond what it already
owes writers, `pool = confidentialBalanceOf(this) - owed`, computed under FHE. Anything sent to the
contract funds it:

- *Exchange sales*: the SkillAuction owner points the auction's treasury here
  (`SkillAuction.setFee(<royalties>, <bps>)`), so every sealed-auction sale tops the pool up with its
  fee. Writers are paid out of the market their skills trade in;
- *Top-ups*: anyone may call `fund(encAmount, proof)` (after making the contract a cSKIRM operator),
  or simply `confidentialTransfer` cSKIRM to the contract.

Nobody can read the pool or the owed total, the owner included: only the contract holds ACL access.

**Accrual.** After a stored ranked win, realtime sends one `accrue(matchKey, items)` per match (at
most `MAX_BATCH` = 8 items) through the shared operator queue: one `(writer, skillRef, tier)` per
skill version that played on the winning crew. `skillRef` is SkillAuction's
`keccak256("skirm-skill:<skillId>:<version>")`; `tier` is 0 for a ranked win, 1 when both crews were
sealed on SkirmMatch. Each accrual is `rate[tier] + FHE.randEuint64(JITTER)` (a bonus under 0.27
cSKIRM, so a public count of accruals never adds up to exact earnings), and it is granted only if the
pool covers it: `granted = select(pool >= amount, amount, 0)`. A short pool grants 0 with no branch
and no revert, so nobody learns the pool ran dry. Rates start public (constructor, `setRates`); the
owner can replace them with sealed rates only it can read (`setSealedRates`). A match key accrues
once (`AlreadyAccrued`). Which skills earn (`royaltyEarners` in `packages/shared/src/skill-royalties.ts`):
minted versions only (never a draft or the starter skill), one accrual per version, never a skill the
winner wrote itself, and only writers who linked an EVM address (`PUT /zama/evm-link`).

**Claim.** The writer calls `claim()`: its whole accrued balance moves to it by confidential
transfer and is added to its encrypted claimed total. The pool always covers what is owed, so the
transfer is never short. A claim with nothing new moves an encrypted 0; an address that never
accrued gets `NothingToClaim`.

| Value | Who can decrypt it |
| --- | --- |
| A writer's accrued (unclaimed) total, claimed total, and what each skill version earned | That writer only |
| Each accrual's amount (`Accrued` event handle) | That writer only |
| The pool and the owed total | Nobody (only the contract's ACL) |
| Sealed rates | The owner (and the contract) |
| Public rates, while not sealed | Everyone |
| Writer, skill reference and tier of each accrual; that a writer claimed (counts in `writerOf`) | Everyone |

**Web.** My skills ("Written by me") and the editor of a minted version show **Royalties 🔒**:
"Royalties 🔒 · Reveal" user-decrypts the connected wallet's accrued and claimed totals (and, in the
editor, what that version earned), "Claim royalties" sends `claim()`, and "Who can see this?" lists
the table above. Behind `NEXT_PUBLIC_ZAMA_ENABLED`, and rendered only once the contract has an
address. The legacy NEAR royalty column stays hidden.

**Gas and HCU** (FHEVM mock, `npx hardhat test test/SkillRoyalties.ts` prints them):

| Call | Gas | HCU | HCU depth |
| --- | ---: | ---: | ---: |
| `fund` | 426,593 | 586,064 | 369,000 |
| `accrue`, 1 item | 435,009 | 1,203,192 | 555,000 |
| `accrue`, 2 items | 741,845 | 2,244,224 | 924,000 |
| `accrue`, 8 items (`MAX_BATCH`) | 2,441,403 | 8,490,416 | 3,138,000 |
| `claim` | 474,005 | 1,072,032 | 369,000 |
| `setSealedRates` | 271,636 | 0 | 0 |

A full batch uses 43% of the per-transaction HCU budget and 63% of the depth budget.

**Known limits.** The operator is trusted to report the true winner and crew, as for the ladder; a
ranked match's log is hash-chained and verifiable off chain. Accrual counts, writers and skill
references are public (each accrual is a transaction). A writer who links its address after a win
earns from the next one.

## SkirmSponsoredDelegate: gas-sponsored calls (not deployed yet)

A new player's first confidential actions shouldn't need Sepolia ETH. A forwarder (EIP-2771) or a
plain ERC-4337 smart account would change `msg.sender`, and the deployed contracts bind input
proofs, ACL and operator approvals to it. With EIP-7702 the player's EOA itself runs this contract.
The sponsor sends a transaction *to the player's address* calling
`execute(target, data, deadline, signature)`, and the EOA calls the game contract.

- `execute` runs only if the EOA signed `SponsoredCall(target, data, nonce, deadline)` under the
  EIP-712 domain (`SkirmSponsoredDelegate`, `1`, chain id, verifyingContract = the EOA).
- Nonce in ERC-7201 storage (`skirm.sponsored-delegate`), consumed on success. There's also a
  deadline. No ETH is forwarded, calls to the account itself are refused, and a failing call
  reverts the whole transaction.
- `receive()` keeps plain ETH transfers to a delegated EOA working.

The tests (`test/SkirmSponsoredDelegate.ts`) run type-4 transactions on the hardhat network (osaka)
with the FHEVM mock. A fresh key holding 0 ETH claims the cSKIRM faucet, makes a confidential
transfer with an input proof made for its own address, and approves an operator, all paid by the
sponsor. Bad signers, swapped calldata or target, replays, expired deadlines, another chain's
signature and failing calls are all refused.

Deploy it on its own, never as part of the default list: `DEPLOY_CONTRACTS=SkirmSponsoredDelegate`.
It takes no constructor arguments and isn't exported to `generated/`. The api's sponsor needs its
address as `ZAMA_SPONSOR_DELEGATE_ADDRESS` plus a funded `ZAMA_SPONSOR_KEY`. Mainstream injected
wallets can't sign the 7702 authorization a site asks for, so even deployed it only serves local or
embedded keys. docs/gas-sponsorship.md has the full picture.

## Deploy to Sepolia

```bash
npm run deploy:sepolia -w @skirm/fhevm
```

This deploys `ConfidentialSkirmCredits`, `SkirmMatch`, `FogSkirm`, `SkillAuction`,
`BenchmarkSeeds` and `MatchPredictions` (or only the ones in `DEPLOY_CONTRACTS`, e.g. `DEPLOY_CONTRACTS=SkirmMatch` next to
an already deployed token, `DEPLOY_CONTRACTS=FogSkirm` to add Fog Skirm, which takes no constructor
arguments, `DEPLOY_CONTRACTS=SkillAuction` to add the sealed skill auctions, or
`DEPLOY_CONTRACTS=BenchmarkSeeds` to add the on-chain benchmark seeds, or
`DEPLOY_CONTRACTS=MatchPredictions` to add spectator predictions, `DEPLOY_CONTRACTS=SkirmBadges`
to add the achievement badges, `DEPLOY_CONTRACTS=SecretMissions` to add the
secret missions, not deployed yet, `DEPLOY_CONTRACTS=SealedPolls` to add sealed
community votes, which is not deployed yet, or `DEPLOY_CONTRACTS=SkillRoyalties` to add skill
royalties, **not deployed yet**), records them in
`deployments/sepolia.json` (address, tx, block, constructor args; merged with what is already
there) and regenerates `generated/index.ts`. Commit both files so the web and realtime pick up the
addresses.

SkirmMatch's constructor is `(credits, operator, treasury, feeBps)`: `CREDITS_ADDRESS` (default: the
cSKIRM deployed in the same run or recorded in `deployments/sepolia.json`), `MATCH_OPERATOR` (default
the deployer; give the game server that account's key as `ZAMA_OPERATOR_PRIVATE_KEY`), `TREASURY`
(default none) and `FEE_BPS` (default 0). The stake escrow changes SkirmMatch's ABI, so a SkirmMatch
deployed before it must be redeployed (`DEPLOY_CONTRACTS=SkirmMatch` keeps the token).

SkillAuction's constructor is `(credits, treasury, feeBps)`: the same `CREDITS_ADDRESS` and
`TREASURY`, and `AUCTION_FEE_BPS` (fee on the clearing price, at most 1000; default `FEE_BPS`, else
0). The server reads it with `ZAMA_ENABLED=1` (api: `/zama/auctions`; worker: the grant poller,
`ZAMA_AUCTION_POLL_MS`); `ZAMA_AUCTION_ADDRESS` / `NEXT_PUBLIC_ZAMA_AUCTION_ADDRESS` override the
address.

BenchmarkSeeds' constructor is `(operator, revealWindow)`: `BENCHMARK_OPERATOR` (default
`MATCH_OPERATOR`, else the deployer; the worker signs with that account's key as
`ZAMA_OPERATOR_PRIVATE_KEY`) and `BENCHMARK_REVEAL_WINDOW_SECONDS` (600..2,592,000; default 86,400).
The worker uses it with `ZAMA_ENABLED=1` and the key set, else it keeps the keyed-hash seeds;
`ZAMA_BENCHMARK_ADDRESS` / `NEXT_PUBLIC_ZAMA_BENCHMARK_ADDRESS` override the address.

MatchPredictions' constructor is `(credits, skirmMatch, operator, treasury, feeBps)`: the same
`CREDITS_ADDRESS`, the SkirmMatch deployed in the run or recorded (else `SKIRM_MATCH_ADDRESS`, else
none: every market then takes the operator's result), `PREDICTIONS_OPERATOR` (default
`MATCH_OPERATOR`, else the deployer; realtime signs with that account's key as
`ZAMA_OPERATOR_PRIVATE_KEY`), `TREASURY` and `PREDICTIONS_FEE_BPS` (fee on the winnings, at most
1000; default `FEE_BPS`, else 0). Deploy it after SkirmMatch so it reads the right one. Realtime uses
it with `ZAMA_ENABLED=1` and the key set; `ZAMA_PREDICTIONS_ADDRESS` /
`NEXT_PUBLIC_ZAMA_PREDICTIONS_ADDRESS` override the address.

CosmeticDrops is deployed but not recorded yet (see below). It is added with `DEPLOY_CONTRACTS=CosmeticDrops`; its
constructor is `(operator)`: `DROPS_OPERATOR` (default `MATCH_OPERATOR`, else the deployer; realtime
grants with that account's key as `ZAMA_OPERATOR_PRIVATE_KEY`). Realtime grants drops with
`ZAMA_ENABLED=1` and the key set; the api reads claimed drops with `ZAMA_ENABLED=1`.
`ZAMA_DROPS_ADDRESS` / `NEXT_PUBLIC_ZAMA_DROPS_ADDRESS` override the address.

SeasonPrizes (deployed, not recorded yet) has the constructor `(credits, operator, splits)`: the same
`CREDITS_ADDRESS`, `PRIZES_OPERATOR` (default `MATCH_OPERATOR`, else the deployer; the worker signs
with that account's key as `ZAMA_OPERATOR_PRIVATE_KEY`) and `SEASON_PRIZE_SPLITS` (basis points per
place, best first, 1..10 places summing to at most 10000; default
`3000,2000,1500,500,500,500,500,500,500,500`). Add it with `DEPLOY_CONTRACTS=SeasonPrizes`. Until it
is recorded `generated/index.ts` lists it as `null` and the worker and web leave season prizes off.
The worker pays out with `ZAMA_ENABLED=1` and the key set; `ZAMA_PRIZES_ADDRESS` /
`NEXT_PUBLIC_ZAMA_PRIZES_ADDRESS` override the address.

SkirmBadges' constructor is `(operator)`: `BADGES_OPERATOR` (default `MATCH_OPERATOR`, else the
deployer). The api mints with that account's key as `ZAMA_BADGES_OPERATOR_PRIVATE_KEY` (else
`ZAMA_OPERATOR_PRIVATE_KEY`). A separate badges account is recommended: the api is its own process,
and the operator queue only orders sends within one process, so sharing realtime's key can make two
transactions race for a nonce. `ZAMA_BADGES_ADDRESS` / `NEXT_PUBLIC_ZAMA_BADGES_ADDRESS` override the
address. Deployed with the shared operator, not recorded yet (see below).

AgentRentals is deployed but not recorded yet (see below); it is added with `DEPLOY_CONTRACTS=AgentRentals`. Its constructor
is `(credits, treasury, feeBps)`: the same `CREDITS_ADDRESS` and `TREASURY`, and `RENTAL_FEE_BPS` (fee
on the sealed price, at most 1000; default 0). The api reads it with `ZAMA_ENABLED=1`
(`/zama/rentals`); `ZAMA_RENTALS_ADDRESS` / `NEXT_PUBLIC_ZAMA_RENTALS_ADDRESS` override the address.

SecretMissions' constructor (not deployed yet) is `(operator)`: `MISSIONS_OPERATOR` (default
`MATCH_OPERATOR`, else the deployer; the worker and realtime sign with that account's key as
`ZAMA_OPERATOR_PRIVATE_KEY`). Its targets are drawn on chain, so it takes nothing else.
`ZAMA_MISSIONS_ADDRESS` / `NEXT_PUBLIC_ZAMA_MISSIONS_ADDRESS` override the address.

SealedPolls (**not deployed yet**) takes `(operator)`: `POLLS_OPERATOR` (default `MATCH_OPERATOR`,
else the deployer; the worker signs with that account's key as `ZAMA_OPERATOR_PRIVATE_KEY`). Until
it is deployed `generated/index.ts` has `SealedPolls: null`, so the worker logs `sealedPolls: off`
and the Exchange shows no vote panel. To turn it on, run `DEPLOY_CONTRACTS=SealedPolls npm run
deploy:sepolia -w @skirm/fhevm` and commit `deployments/sepolia.json` and `generated/index.ts`; the
worker (`ZAMA_ENABLED=1`, the key set) then opens this week's poll on its next pass.
`ZAMA_POLLS_ADDRESS` / `NEXT_PUBLIC_ZAMA_POLLS_ADDRESS` override the address and
`ZAMA_POLLS_INTERVAL_MS` sets how often the worker checks (default 5 minutes).

SealedTournament (**not deployed yet**: `DEPLOY_CONTRACTS=SealedTournament`) takes
`(credits, operator)`: the same `CREDITS_ADDRESS` and `TOURNAMENT_OPERATOR` (default
`MATCH_OPERATOR`, else the deployer; the api signs with that account's key as
`ZAMA_OPERATOR_PRIVATE_KEY`). The api uses it with `ZAMA_ENABLED=1` and the key set;
`ZAMA_TOURNAMENT_ADDRESS` / `NEXT_PUBLIC_ZAMA_TOURNAMENT_ADDRESS` override the address.

SkillRoyalties' constructor (**not deployed yet**) is `(credits, operator, rates)`: the same
`CREDITS_ADDRESS`, `ROYALTY_OPERATOR` (default `MATCH_OPERATOR`, else the deployer; realtime signs
with that account's key as `ZAMA_OPERATOR_PRIVATE_KEY`) and `ROYALTY_RATES` (public per-win base
rates in base units, `ranked,sealed`; default `1000000,2000000`). After deploying, fund the pool:
have SkillAuction's owner call `setFee(<royaltiesAddress>, <bps>)` so sale fees land in it, and/or
`fund` it. Realtime uses it with `ZAMA_ENABLED=1` and the key set; `ZAMA_ROYALTIES_ADDRESS` /
`NEXT_PUBLIC_ZAMA_ROYALTIES_ADDRESS` override the address. To verify:

```bash
npx hardhat verify --network sepolia <creditsAddress> <owner> <faucetAmount> <faucetCooldown>
npx hardhat verify --network sepolia <matchAddress> <creditsAddress> <operator> <treasury> <feeBps>
npx hardhat verify --network sepolia <fogAddress>
npx hardhat verify --network sepolia <auctionAddress> <creditsAddress> <treasury> <feeBps>
npx hardhat verify --network sepolia <benchmarkSeedsAddress> <operator> <revealWindow>
npx hardhat verify --network sepolia <predictionsAddress> <creditsAddress> <matchAddress> <operator> <treasury> <feeBps>
npx hardhat verify --network sepolia <dropsAddress> <operator>
npx hardhat verify --network sepolia <badgesAddress> <operator>
npx hardhat verify --network sepolia <rentalsAddress> <creditsAddress> <treasury> <feeBps>
npx hardhat verify --network sepolia <pollsAddress> <operator>
npx hardhat verify --network sepolia <sealedDraftAddress>
npx hardhat verify --network sepolia <secretMissionsAddress> <operator>   # once deployed
npx hardhat verify --network sepolia <tournamentAddress> <creditsAddress> <operator>
npx hardhat verify --network sepolia <royaltiesAddress> <creditsAddress> <operator> "[<rankedRate>,<sealedRate>]"
```

(`scripts/verify-sources.ts` publishes every recorded contract, SeasonPrizes included, on Sourcify.)

### Deployed but not wired in yet

These four were deployed on Sepolia on 4 Dec 2026 (blocks 12266644 to 12266647) from origin/main's
sources with `scripts/deploy.ts`' constructor arguments, but are **not** in `deployments/sepolia.json`
or `generated/index.ts`, so every app still sees them as `null`:

| Contract | Address | Constructor |
| --- | --- | --- |
| `CosmeticDrops` | [`0xbE50C0fc53dCA53FCF2F6a50e48fd74e061f6feC`](https://sepolia.etherscan.io/address/0xbE50C0fc53dCA53FCF2F6a50e48fd74e061f6feC) | `(0xBF0e6e7E330Df6e5a8043E793F64c31415B15c6D)` |
| `SeasonPrizes` | [`0x5C2276fcc6415FA97ffa7222297dd907d91DdC82`](https://sepolia.etherscan.io/address/0x5C2276fcc6415FA97ffa7222297dd907d91DdC82) | `(0x15d81dFa6db62CF489EaC3f2e2d72854c86b3376, 0xBF0e6e7E330Df6e5a8043E793F64c31415B15c6D, [3000,2000,1500,500,500,500,500,500,500,500])` |
| `SkirmBadges` | [`0xdA7E50c8c058249Fcc8903D3eE18EBddb1eB8CF8`](https://sepolia.etherscan.io/address/0xdA7E50c8c058249Fcc8903D3eE18EBddb1eB8CF8) | `(0xBF0e6e7E330Df6e5a8043E793F64c31415B15c6D)` |
| `AgentRentals` | [`0xb586735cA0757C5ffc9E622a0dC25a4667D5D2Ca`](https://sepolia.etherscan.io/address/0xb586735cA0757C5ffc9E622a0dC25a4667D5D2Ca) | `(0x15d81dFa6db62CF489EaC3f2e2d72854c86b3376, 0x0000000000000000000000000000000000000000, 0)` |

To turn one on, add its entry to `deployments/sepolia.json`, run `npm run export -w @skirm/fhevm` to
regenerate `generated/index.ts`, commit both and redeploy (or set the `ZAMA_*_ADDRESS` /
`NEXT_PUBLIC_ZAMA_*_ADDRESS` override). All four are source-verified on Sourcify (full match, creation and runtime) and on Etherscan;
`scripts/verify-sources.ts` reports them as already verified once they are recorded.

## Address + ABI export

`generated/index.ts` is what the web imports (`@skirm/fhevm/generated`):

```ts
import { sepolia, ConfidentialSkirmCreditsAbi } from '@skirm/fhevm/generated';
sepolia.contracts.ConfidentialSkirmCredits; // `0x…` or null before the first deploy
```

Regenerate it after changing a contract or editing a deployments file:

```bash
npm run export -w @skirm/fhevm
```

The web reads the addresses from there, unless `NEXT_PUBLIC_ZAMA_CREDITS_ADDRESS` /
`NEXT_PUBLIC_ZAMA_MATCH_ADDRESS` / `NEXT_PUBLIC_ZAMA_FOG_ADDRESS` override them (realtime: `ZAMA_MATCH_ADDRESS`), and
shows the cSKIRM card on /account/credits only when `NEXT_PUBLIC_ZAMA_ENABLED=1`
(client code: `apps/web/src/lib/zama`, UI: `apps/web/src/features/zama`).
