# Deploy: legacy NEAR settings

skirm runs on the Zama Protocol (Sepolia); see [deploy.md](../deploy.md). The earlier NEAR integration is off unless the services get `NEAR_ENABLED=1|true`. With it on, these deploy settings apply again.

- **Accounts.** NEAR testnet accounts with the contracts deployed (`contracts/README.md`, seasons included) and the `ops` account's key (`NEAR_OPS_ACCOUNT`, `<env>-near-ops-key`; a full-access key, see `contracts/README.md`). Without them the Noop adapters record ranked results as `local` and season pools read `local`.
- **Secrets.** `<env>-near-ops-key` (all backend services) and `<env>-relayer-private-key` (api only: the gasless relayer's `RELAYER_PRIVATE_KEY`; needs the `RELAYER_ACCOUNT_ID` variable, and the deploy stops if only one of the two is set; [gasless.md](gasless.md)).
- **Repository variables.** `NEAR_OPS_ACCOUNT` (the platform signer; read only when the `<env>-near-ops-key` secret exists), `BACKING_CONTRACT` (empty keeps writer backing off on staging), `NEAR_RENTALS_ONCHAIN`, `RELAYER_ACCOUNT_ID` and `RELAYER_FREE_TXS` (gasless onboarding, with the `<env>-relayer-private-key` secret).
- **Rate limits.** The strict bucket covers the routes that read NEAR RPC (`/credits/deposits`, `/rentals/:offerId`, `/market/:id/purchase`, `/listing`, `/skills/:id/mint`).

The api and worker variables are listed in [backend-contract.md](backend-contract.md); agent accounts in [agent-accounts.md](agent-accounts.md).
