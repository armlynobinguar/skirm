# Backend contract: legacy chain integration

skirm runs on the Zama Protocol (Sepolia). An earlier NEAR integration is still in the code (`contracts/`, `packages/server/src/near`) but is **off by default**: unless `NEAR_ENABLED=1|true`, `loadConfig()` drops its signer, relayer, agent-accounts parent and cosmetics contract, every adapter below is a Noop and nothing is written to NEAR. This page keeps the parts of the [backend contract](../backend-contract.md) that only apply with it on.

## Environment

| Var | Default | Use |
| --- | --- | --- |
| `NEAR_NETWORK` | `testnet` | |
| `NEAR_RPC_URL`, `NEAR_RPC_FALLBACK_URL` | fastnear, then dRPC testnet | |
| `NEAR_OPS_ACCOUNT`, `NEAR_OPS_KEY` | unset | the platform signer (set both or neither). Unset → `NoopRegistry` / `NoopMinter` / `NoopSeasons`: registry status `local`, season pools `local` |
| `NEAR_CONTRACT_SKILLS` / `_MARKET` / `_REGISTRY` / `_DEPOSITS` / `_SEASONS` / `_BADGES` | `skills.playskirm.testnet` … `badges.playskirm.testnet` | `badges` is not deployed yet |
| `CREDITS_PER_NEAR` | `1000` (`DEFAULTS.credits.perNear`) | credits one NEAR buys: $0.001 a credit at an assumed $1 NEAR |
| `NEAR_CONTRACT_COSMETICS` | unset | api: the NEP-245 cosmetics contract (`contracts/cosmetics`, not deployed yet). Unset: skins, trails and nameplates are credits-only. Set, with the ops signer: bought ones are minted to the buyer's linked NEAR account (`mt_mint`, storage paid from the ops storage balance on the contract) and ownership of minted items is read with `mt_batch_balance_of`. Deploy and `mt_create` every item first (contracts/README.md) |
| `NEAR_RENTALS_ONCHAIN` | `false` | api: `true` takes agent rentals through `market.rent` from the renter's wallet (needs the market redeployed with `rent`, contracts/market/README.md); off, rentals are paid in paid credits |
| `RELAYER_ACCOUNT_ID`, `RELAYER_PRIVATE_KEY` | unset | gasless onboarding's relayer (set both or neither; [gasless.md](gasless.md)). Unset → `/relay` is off and nothing else changes |
| `RELAYER_FREE_TXS` | `3` | relayed (gas-free) transactions per player |
| `BACKING_CONTRACT` | unset | api: the writer backing contract account (`contracts/backing`, not deployed yet). Set: backing writes answer wallet calls and `/backing/sync` mirrors them. Unset: backing runs on paid credits with `AUTH_MODE=dev` (the keyless local stack) and is off otherwise. Not part of `loadConfig()` |

## Routes

| Method | Path | Body / query | Returns |
| --- | --- | --- | --- |
| POST | `/rentals/:offerId` | ✓ | `{ txHash }` → `{ pass }`. A `market.rent` transaction from the caller's linked account whose `rental` event names this offer (`rental_id` = `<offerId>:<nonce>`), pays the owner's linked account and covers the price (422 `wrong_rental`, `wrong_owner`, `underpaid`, `wrong_sender`; 409 `own_agent`, `duplicate_tx`). Dev mode: `dev:<yocto>[:<nonce>]`. A replay returns the same pass. A verified NEAR payment is honoured whatever `NEAR_RENTALS_ONCHAIN` says. `{ credits: true, key }` (key `[A-Za-z0-9_-]{1,64}`, one per click) → `{ pass, credits }` pays in paid credits while `NEAR_RENTALS_ONCHAIN` is off (409 `rentals_onchain` when on): the renter spends `priceCredits` (ledger `spend`, note `rental`), the owner is credited it minus the 5% fee (`topup`, note `rental`), in one transaction. The same key again returns the same pass with `credits: 0`; 402 `insufficient_credits` `{ need, have }`, 409 `not_offered` (offer ended), `own_agent`, `duplicate_tx` (another player's key). Credit rentals are not in earn-back's `rentalsYocto` The pass is used up when a match with that agent ends (a void match keeps it); the agent plays with its owner's skills and its plans are withheld from the renter |
| DELETE | `/me/near` | | `{ account }` with `nearAccountId: null`. `409 listing_active` while the player has an active listing |
| POST | `/backing/rounds/:id/distribute` | `{ amountYocto? }` (default: owed) | near, the writer: `{ wallet }` for `distribute` (`409 nothing_owed`) |
| POST | `/backing/sync` | `{ txHash }` | near: `{ rounds }` touched. `409 not_onchain` otherwise; `422 wrong_sender` / `wrong_receiver` / `failed` / `no_events`, `404`, `503 rpc_unavailable` |
| POST | `/cosmetics/:id/mint` | | `{ mint }`: mints an owned equippable item as one NEP-245 token (`mt_mint`, ops key, `mint_id` `<account id>:<item id>` so a resend mints nothing) to the caller's linked NEAR account, once. `503 cosmetics_offchain` while the contract is off, `422 near_account_required`, `409 not_owned` / `mint_in_progress`, `502 mint_failed` (retryable). Strict rate-limit bucket |
| POST | `/credits/deposits` | `{ txHash }` | `{ credited, balance, amountYocto }`: a `deposits.deposit()` tx verified through RPC (dev mode: `dev:<yocto>`), credited once (`409 duplicate_receipt`). Every `deposit()` action of a batched tx is credited, each once: the first under the tx hash, action *i* under `<hash>#<i>` (paired with the *i*-th `deposit` event). A replay credits only the actions not yet credited (`credited` and `amountYocto` count those) and is `409 duplicate_receipt` when there are none |
| GET | `/relay` | | `{ enabled, freeTxs, used, remaining, linked }`: gasless onboarding for the caller ([gasless.md](gasless.md)); `enabled: false` without a relayer. `used` counts the skirm account's relayed transactions (and the linked NEAR account's): `sent` ones and `pending` ones under 10 minutes old. `linked: false` until a NEAR account is linked (nothing is relayed before) |
| POST | `/relay` | `{ signedDelegate }` (base64 borsh NEP-366 SignedDelegate) | `{ txHash, remaining }`: the relayer's transaction. `404 relay_disabled`, `409 near_not_linked` / `relay_duplicate`, `403 wrong_signer` / `relay_quota`, `422` for a refused delegate (`receiver_not_allowed`, `method_not_allowed`, `action_not_allowed`, `too_many_actions`, `gas_too_high`, `bad_signature`, `delegate_expired`, `delegate_too_far_ahead`, `unknown_key`, `stale_nonce`, `relay_tx_failed`), `502 relay_failed`, `503 rpc_unavailable`. A delegate whose relay failed before reaching the chain (`502`) can be posted again as is (`relay_duplicate` only for one in flight or sent). A `pending` row older than 10 minutes (the api died mid-relay) is swept to `failed` and gives its slot back. Strict rate-limit bucket |
| POST | `/achievements/:id/badge` | | `{ badge }`: mints the unlocked achievement as a soulbound badge (`nft_mint` on `badges`, token `<achievementId>:<accountId>`) to the linked NEAR account. Without a signer it is `local` with a `noop:` hash. Once per player and achievement (a minted badge is returned as is; a failed one can be retried). 404, 409 `not_unlocked`, `mint_in_progress`, 422 `near_account_required` (NEAR signer only), 502 `mint_failed` |

## Writer backing on chain

Modes (`GET /backing/config` `mode`): `near` when `BACKING_CONTRACT` is set: every write answers `{ wallet: { contractId, methodName, args, depositYocto, gas } }` for the player's wallet, and the web posts the tx hash to `/backing/sync`, which reads it through RPC (receiver, signer = the caller's linked account, success) and mirrors the contract's `skirm_backing` events. Royalties reach a round through `distribute(round_id)`: the skills contract pays NEP-199 royalties to the creator account fixed at mint, so the writer forwards them (the api shows what a round is owed from mirrored resales). `credits` (no contract, `AUTH_MODE=dev`): stakes are spent from paid credits (ledger note `backing`), the raise and payouts are credited, and every resale of a covered skill after the round closed routes its royalty to the oldest closed round with room under the cap. `off` otherwise: reads work, writes answer `503 backing_disabled`.

## Seasons contract

`seasons.playskirm.testnet` (`contracts/seasons`, NEP-297 standard `skirm_seasons`). One NEAR pool per 14-day season, paid to the top 10 by pull:

1. `open_season(id, name, starts_at_ms, ends_at_ms)` (owner or ops) once the previous season is `paid`; the carry becomes the new pool.
2. `#[payable] fund(season_id: Option<u32>) -> U128`: anyone; the market sends 30 % of each sale fee as `fund(None)`. It panics when no season is open, and the market's callback then forwards that share to the treasury.
3. `lock_season(id)` after `ends_at_ms`; `post_standings(id, rows ≤ 10)` with points non-increasing; place i gets `floor(pool × SPLIT_BPS[i] / 10⁴)`, `SPLIT_BPS = [3000, 2000, 1500, 500 × 7]`. Rows without a NEAR account, empty places and dust go to the carry.
4. `claim(id)` by each winner's NEAR account, once; `close_season(id)` moves unclaimed shares to the carry.

The ops writes are idempotent, so the worker's season tick can resend one whose answer was lost. `packages/server/src/near/seasons.ts` wraps them (`NoopSeasons` without a signer). Full interface: [contracts/seasons/README.md](../../contracts/seasons/README.md).

## NEAR adapters (`@skirm/server`)

- `Registry.recordMatch(MatchRecordV2)`: `NoopRegistry` stores `local` with a `noop:` hash; `NearRegistry` calls `registry` with the ops key (`NEAR_OPS_KEY`).
- `Minter.mint(skillVersion)`: `nft_mint` on `skills` (one token per version, NEP-171 + NEP-199 royalties).
- `SeasonsChain`: the seasons calls above.
- `BadgeMinter.mint(badge)`: `nft_mint` on `badges` (soulbound, one token per player and achievement); `NoopBadges` stores `local` with a `noop:` hash.
- `DepositVerifier.verify(txHash)`: reads the tx through RPC and checks the receiver (`deposits`), the amount and that the receipt is new. Dev accepts `dev:<yocto>`. With a relayer configured, a meta-transaction it sent counts as the player's own (deposits and rentals).
- `MetaTxRelayer` (`NearMetaTxRelayer`, only with `RELAYER_*`): final block height, access-key nonces, and `relay(SignedDelegate)` from the relayer account ([gasless.md](gasless.md)).
- `OwnershipReader.ownerOf(tokenId)`: purchases and the mint fallback.
- `MarketTxVerifier` (`RpcMarketTxVerifier`): `verifyPurchase(txHash, {buyerId, tokenId})` (a successful `market.buy` of the token by the buyer, with the market's `sale` event, whose price it returns) and `verifyListing(txHash, {sellerId, tokenId, priceYocto})` (a successful `skills.nft_approve` of the token to the market at that price, with the market's `list` event). Only events logged by the market contract count; relayed meta-transactions count as the player's own.
- Market fee governance (contract side): a `governance_id` (defaults to the owner) proposes a fee and applies it after 24 h, capped at 10 %; every setter emits a NEP-297 event.
