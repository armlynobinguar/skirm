# Gas-sponsored first transactions (EIP-7702)

**Status: not live.** The code sits behind flags and is tested on the local Hardhat network with
the FHEVM mock. Nothing here runs on Sepolia until two things change:

1. **The delegate contract is not deployed.** `SkirmSponsoredDelegate` (packages/fhevm) has to be
   deployed on Sepolia and its address set as `ZAMA_SPONSOR_DELEGATE_ADDRESS`, with a funded
   `ZAMA_SPONSOR_KEY`. Until then the server sponsor is off, `GET /zama/sponsor` answers
   `{ enabled: false }` and the web sends every call normally.
2. **Mainstream browser wallets can't use it.** A first sponsored call needs the player to sign an
   EIP-7702 *authorization* naming skirm's delegate. No standard RPC lets a site ask an injected
   wallet for one, and MetaMask only upgrades accounts to its own delegator. So the sponsored path
   works for local keys (an ethers `Wallet`, e.g. an embedded or session wallet) and for accounts
   already delegated to the skirm delegate. Everyone else (MetaMask and similar) is detected and
   sends the transaction themselves, as today. Without Sepolia ETH they need the faucet link or the
   Sepolia ETH drip from PR #156, if that merges.

The rest of this page explains the choice of EIP-7702 and what the code does.

## The constraint: msg.sender must stay the player

skirm's deployed FHEVM contracts care who `msg.sender` is:

- Encrypted inputs carry an input proof bound to **(contract, user address)**. `FHE.fromExternal`
  checks it against `msg.sender`, so a call sent from any other address fails.
- ACL grants (`FHE.allow(handle, msg.sender)`) give the caller the right to decrypt its own state.
- cSKIRM (ERC-7984) operator approvals and `confidentialTransferFrom(msg.sender, …)` in the game
  contracts' escrow pulls are keyed on the player's address.

A sponsor that changes `msg.sender` breaks all three, so it rules out most of the usual designs.

## Options looked at

| Route | Works with the deployed contracts? | Needs | Verdict |
| --- | --- | --- | --- |
| **EIP-2771 meta-transactions** (trusted forwarder) | No. The target must read `_msgSender()` from a trusted forwarder. skirm's contracts use `msg.sender` and trust no forwarder, and FHEVM's input verification uses the real `msg.sender` regardless. | A redeploy of every contract, plus changes to how input proofs are bound | Ruled out |
| **ERC-4337 smart account + paymaster** | No for a plain smart account: `msg.sender` becomes the smart account's address. The player's existing cSKIRM balance, approvals and input proofs belong to the EOA. EntryPoint v0.8 can run an EIP-7702-delegated EOA as the account, which keeps the EOA address, but it still needs the 7702 authorization (same wallet problem) | A third-party bundler on Sepolia (Alchemy, Pimlico via Infura and others), each with an API key and account, plus a paymaster deposit | Not without a vendor and the 7702 wallet problem anyway |
| **EIP-7702 delegation + skirm's own sponsor** | **Yes.** The EOA runs the delegate's code, so the game contract sees the EOA as `msg.sender` | A small delegate contract (new, no redeploy of the game contracts), a funded sponsor key, and a wallet that can sign a 7702 authorization | **Built (behind flags)** |

EIP-7702 has been live on Sepolia since the Pectra upgrade (5 March 2025). The local Hardhat 2.29
network defaults to the osaka hardfork, so type-4 transactions run in the repo's tests.

## How it works

```
player (EOA, no ETH)                     skirm api (sponsor key)                 Sepolia
 1. sign 7702 authorization  ─┐
    (delegate = SkirmSponsoredDelegate,  first call only)
 2. sign EIP-712 SponsoredCall ┴─► POST /zama/sponsor/relay ─► checks every guard
                                                            ─► type-4 tx (or type-2 once delegated)
                                                                to = player's EOA
                                                                data = execute(target, data, deadline, sig)
                                                                                    │
                                     EOA runs SkirmSponsoredDelegate.execute ◄──────┘
                                     checks the signature, bumps the nonce,
                                     calls target (msg.sender = the player's EOA)
```

### The delegate (`packages/fhevm/contracts/SkirmSponsoredDelegate.sol`, not deployed)

Kept as small as possible:

- `execute(target, data, deadline, signature)` runs `target.call(data)` only if the EOA itself
  (`address(this)` under delegation) signed `SponsoredCall(target, data, nonce, deadline)` under an
  EIP-712 domain of the chain id and the EOA. A signature can't be replayed on another chain or
  for another account.
- One nonce per account, consumed on success, plus a deadline. Each signature runs at most once.
- No ETH value is forwarded, and calls to the account itself are refused.
- A failing inner call reverts the whole transaction, so the nonce isn't spent.
- The nonce lives in ERC-7201 namespaced storage (`skirm.sponsored-delegate`). The code runs in the
  EOA's storage, so it must not collide with another delegate the player uses later.
- `receive()` keeps plain ETH transfers to the delegated EOA working.
- The relayer is trusted only to pay gas. Anyone may submit a signed call, and a front-runner just
  pays for the call the player asked for.

Delegating an EOA is a real trust decision: the delegation stays until the player replaces it. The
delegate can do nothing without a fresh signature from the player, but it still deserves an audit
before it goes live.

### The sponsor (`packages/server/src/zama/sponsor.ts`, `/zama/sponsor*` in apps/api)

It pays real ETH, so it never relays an arbitrary call. Each request passes these checks in order,
and each one has a test:

| Guard | What it refuses |
| --- | --- |
| Allowlist | Any target but the deployed skirm contracts, and any function but the player-facing ones (claim the faucet, approve a skirm game contract as cSKIRM operator, create/seal/reveal a match, Fog Skirm moves, bid, predict, claim, register on the ladder). Owner and operator functions and token transfers are never sponsored. `setOperator` only for SkirmMatch, SkillAuction or MatchPredictions. Calldata must decode and re-encode to the same bytes. |
| Linked address | The api only relays for the caller's linked EVM address (`PUT /zama/evm-link`). |
| Deadline | A deadline in the past or more than 10 minutes away. |
| Account state | An address that is a contract, or delegated to anything but our delegate. |
| Authorization | Missing (first use), or for another delegate, chain id 0 (valid on every chain) or another chain, a stale nonce, or signed by someone else. |
| Call signature | Not signed by the address for its current delegate nonce on this chain. |
| Rate limits | More than `ZAMA_SPONSOR_DAILY_TX` (5) per account **and** per address per UTC day, or the sponsor's daily budget (`ZAMA_SPONSOR_DAILY_BUDGET`, 500). Counters are atomic Redis increments shared by every api instance, and a request that fails before sending gives its slot back. |
| Fee cap | Sepolia gas above `ZAMA_SPONSOR_MAX_FEE_GWEI` (30). |
| Gas cap | `eth_estimateGas` above `ZAMA_SPONSOR_MAX_GAS` (3,000,000), or a call that would revert. The gas limit is the estimate plus 20%, clipped to the cap. |

The key is never logged: logs carry the contract, function, address and transaction hash only. The
sponsor sends through its own nonce queue. Use a key of its own, not the operator key.

### The web (`apps/web/src/lib/zama/sponsor.ts`)

`detectSponsorSupport` picks a path: `delegated` (signature only), `authorize` (a local key that can
sign the 7702 authorization) or `none`. The reasons for `none` are: sponsor off, address not linked,
a different address, no quota left, or a wallet that can't authorize. ethers' `JsonRpcSigner`
(every injected wallet) doesn't implement `authorize`. `sendMaybeSponsored` tries the sponsor and
falls back to a normal send on an explicit refusal (such as the daily limit). It never sends a call
twice when the relay gave no answer. It isn't wired into the game screens yet: they keep sending
directly until the sponsor is live.

## What's live versus not

| Piece | State |
| --- | --- |
| `SkirmSponsoredDelegate` | Written and tested on Hardhat + FHEVM mock (fresh EOA with 0 ETH claims the faucet, makes an encrypted transfer with an input proof bound to itself, sets an operator). **Not deployed.** |
| Server sponsor + `/zama/sponsor` routes | Written and tested against a faked chain. **Off** unless `ZAMA_ENABLED`, `ZAMA_SPONSOR_KEY` and `ZAMA_SPONSOR_DELEGATE_ADDRESS` are set. Never run against Sepolia. |
| Web detection + fallback | Written and unit tested. Not wired into the UI flows. With MetaMask it always takes the fallback. |
| Smoke, e2e, Sepolia | **Not run.** |

## Turning it on (when ready)

1. Get the delegate reviewed, then `DEPLOY_CONTRACTS=SkirmSponsoredDelegate npm run deploy:sepolia -w @skirm/fhevm`.
2. Create a fresh sponsor key, fund it with Sepolia ETH and store it as the `<env>-zama-sponsor-key`
   secret (`ZAMA_SPONSOR_KEY` on the api). Set `ZAMA_SPONSOR_DELEGATE_ADDRESS` (see docs/deploy.md).
3. Give players a wallet that can sign 7702 authorizations (an embedded wallet), or wire
   `sendMaybeSponsored` into the flows and let the detection decide per player.

## Sources

- [EIP-7702: Set Code for EOAs](https://eips.ethereum.org/EIPS/eip-7702)
- [Pectra testnet announcement](https://blog.ethereum.org/2025/02/14/pectra-testnet-announcement) (Sepolia activation, 5 March 2025)
- [ethereum.org: Pectra 7702 guidelines](https://ethereum.org/roadmap/pectra/7702/): no standard way for dapps to request authorization signatures
- [Dynamic: EIP-7702](https://www.dynamic.xyz/docs/smart-wallets/smart-wallet-providers/7702): branded wallets like MetaMask are unlikely to expose signAuthorization
- [Blockworks: smart wallet mode, unpacked](https://blockworks.co/news/ethereum-smart-wallet-mode-pectra-panic-unpacked)
- [MetaMask Smart Accounts Kit: EIP-7702 quickstart](https://docs.metamask.io/smart-accounts-kit/get-started/smart-account-quickstart/eip7702/) (MetaMask's own EIP7702StatelessDeleGator)
- [DeFiHackLabs: a top 7702 delegator revealed as phishing](https://defihacklabs.substack.com/p/top-7702-delegator-revealed-as-phishing) (why wallets won't sign arbitrary delegations)
- [EIP-2771: Secure Protocol for Native Meta Transactions](https://eips.ethereum.org/EIPS/eip-2771)
- [MetaMask/Infura bundler (ERC-4337, Pimlico)](https://docs.metamask.io/services/concepts/bundler) and [Alchemy Bundler API](https://www.alchemy.com/docs/wallets/transactions/low-level-infra/bundler/overview)
- [Hardhat 2 network reference](https://v2.hardhat.org/hardhat-network/docs/reference) (supported hardforks)
- ethers 6.17 source: `AbstractSigner.authorize` throws "authorization not implemented for this signer"; only `BaseWallet` (local keys) implements it
