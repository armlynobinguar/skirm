# Deploy

## Local (one command)

Needs Docker with Compose 2.24 or newer (the optional `.env` uses `env_file` `path`/`required`), plus Node 20+ and `npm ci` at the repo root for the smoke script.

```sh
V2_TICK_MS=200 docker compose up --build   # or -d to run in the background; drop V2_TICK_MS for 2 s ticks
npm ci && scripts/smoke.sh                 # in a second shell, once web answers on :3000
```

`npm run smoke` does both in a throwaway compose project and tears it down (README, "Full stack smoke").

- The web app is on http://localhost:3000 (sign in with any handle).
- `api` is on http://localhost:4000 and `realtime` on ws://localhost:4001/ws. Postgres and Redis have no host ports, so a native Postgres or Redis on 5432/6379 doesn't clash.
- `migrate` runs once before api, worker and realtime start (`service_completed_successfully`).
- Defaults are `V2_BRAIN=greedy` (the offline greedy brain: no model calls, no spend, practice is free) and `AUTH_MODE=dev`, so sign in with the `x-dev-user: <handle>` header. Override them from the shell (`V2_BRAIN=model docker compose up`, which also needs `LLM_API_KEY`) or from a `.env` file. `LLM_BASE_URL` and `LLM_MODEL` pick any OpenAI-compatible provider and model (`.env.example`; default OpenRouter and `anthropic/claude-haiku-5.5`); a local Ollama on the host is `LLM_BASE_URL=http://host.docker.internal:11434/v1` with `V2_BRAIN=model` and no key. `V2_TICK_MS` sets the tick (default 2000 ms, at least 50). Model keys, Privy and Zama settings also come from `.env`. Compose always sets `DATABASE_URL` and `REDIS_URL` itself.
- There are no replay files: a match's log and its hash are on its `v2_matches` row, and its frames stay in Redis for 6 hours for replays.
- The browser talks to api and realtime directly. `web` is built with `NEXT_PUBLIC_API_URL` / `NEXT_PUBLIC_WS_URL` from `PUBLIC_API_URL` / `PUBLIC_WS_URL` (defaults `http://localhost:4000`, `ws://localhost:4001/ws`), because Next inlines `NEXT_PUBLIC_*` at build time, and api allows CORS from `CORS_ORIGINS` (default `http://localhost:3000,http://127.0.0.1:3000`). To serve on another host or port, set all three and rebuild web: `PUBLIC_API_URL=http://myhost:4000 PUBLIC_WS_URL=ws://myhost:4001/ws CORS_ORIGINS=http://myhost:3000 docker compose up --build`.
- `scripts/smoke.sh` is the end-to-end check. It first checks the web app (`GET /` serves the sign-in screen and the bundle names `API_URL`; `WEB_BROWSER=1` adds a headless Chromium sign-in that sees 60 free credits and the Practice tile), then health, dev sign-in and the new-account defaults, a practice match against the greedy bot over WebSocket (`scripts/ws-v2.cjs`) that ends with a log hash, the stored match and its messages, credits unchanged, and a two-client ranked match with Elo ±24 (placement K-factor) and both players in the current season. `API_URL`, `WS_URL` and `WEB_URL` point it at another stack, `SKIP_WEB=1` skips the web checks, and `SKIP_PVP=1` skips the ranked match. It prints PASS/FAIL per check and exits non-zero on any failure.
- Clean up afterwards. The disk has filled before.

  ```sh
  docker compose down -v --rmi local
  docker image prune -f && docker builder prune -af
  ```

One image recipe covers every service: `docker/node.Dockerfile` with `--build-arg APP=api|worker|realtime|migrate|web`. The web image is Next's standalone server (`next build` with `NEXT_OUTPUT=standalone`, `node apps/web/server.js` on port 3000); its build args are `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_WS_URL` and `NEXT_PUBLIC_AUTH_MODE`. If npm fails with `SELF_SIGNED_CERT_IN_CHAIN` behind a TLS-intercepting proxy, build with `docker build --secret id=npm_ca,src=<ca bundle> …`. Compose can't pass that secret without extra build permissions.

CI (`.github/workflows/ci.yml`) runs on pushes to `main` (merges included) and by hand from the Actions tab, not on PR branches. It has two jobs: `app` (`npm ci`, `npm run typecheck`, `npm test`; the Postgres and Redis suites skip without `TEST_DATABASE_URL` / `TEST_REDIS_URL`) and `contracts` (`cargo test` and `contracts/build.sh`, stable Rust + `rust-src`).

Before a push, typecheck and unit tests also run in the pre-push hook (`.githooks/pre-push`). Everything else runs on developers' machines, by hand: the Postgres/Redis tests (`TEST_DATABASE_URL`, `TEST_REDIS_URL`), web e2e (Playwright against `apps/web/scripts/dev-backend.sh`) and the full stack smoke (`npm run smoke`; README, "Full stack smoke" says when).

`.github/workflows/deploy.yml` redeploys staging (see "Deploy from CI" below).

## Environment

`docs/backend-contract.md` (Environment) is the reference, and `.env.example` lists every variable with its default. `@skirm/server` `loadConfig()` also reads `NODE_ENV`, `NEAR_RPC_FALLBACK_URL`, `PRIVY_APP_ID` and `PRIVY_VERIFICATION_KEY`. It refuses to start on an invalid value and names the variable, never its value.

## Staging (GCP)

The layout follows System Architecture, everything in `us-central1`. One project can hold several environments: every resource name carries the environment (`ENV=staging`, later `prod`). Staging runs in the project `enduring-wharf-488408-v4` (display name `connectly-group-13`, number `922833705583`).

| Piece | GCP (`<env>` = `staging`) | Notes |
| --- | --- | --- |
| `api` | Cloud Run service `api-<env>` | port 4000, 0–1 instances, concurrency 80 |
| `realtime` | Cloud Run service `realtime-<env>` | port 4001, min 1 / max 1, concurrency 1000, timeout 3600 s, session affinity, instance-based billing |
| `worker` | Cloud Run worker pool `worker-<env>` | 1 instance |
| `migrate` | Cloud Run job `migrate-<env>` | run before every deploy |
| `web` | Cloud Run service `web-<env>` | port 3000, 0–1 instances; image `web-<env>` is built per environment (public URLs are build args) |
| Postgres | Supabase project `dzbiuvcfwegxyavzemfe` (staging) | reached through the Supavisor session pooler over TLS ("Database (Supabase)" below); the old Cloud SQL instance is kept for rollback (Appendix) |
| Redis | Memorystore for Redis `skirm-redis-<env>` | Basic, 1 GiB, `maxmemory-policy=noeviction` (BullMQ) |
| Maps | Cloud Storage | bucket `<project>-<env>-maps` (for later; maps are bundled) |
| Secrets | Secret Manager | `<env>-database-url`, `<env>-privy-verification-key`; optional `<env>-llm-api-key` (the model brain's `LLM_API_KEY`; the older `<env>-openrouter-api-key` still works as `OPENROUTER_API_KEY`), `<env>-bench-secret` (worker: keys the hidden benchmark picks), `<env>-ops-token` (api only, turns on `GET /ops/stats` for the skirm-ops dashboard), `<env>-zama-operator-key` (the Zama operator's `ZAMA_OPERATOR_PRIVATE_KEY`; see Zama Protocol below), `<env>-zama-drip-key` (api only: the Sepolia test ETH drip's `ZAMA_DRIP_KEY`; see Zama Protocol below), `<env>-zama-badges-key` (api only: the achievement badges operator, `ZAMA_BADGES_OPERATOR_PRIVATE_KEY`; see Zama Protocol below), `<env>-zama-sponsor-key` (api only: the gas sponsor's `ZAMA_SPONSOR_KEY`; not live, see Zama Protocol below) |
| Skill vault key | Cloud KMS | key ring `skill-vault`, key `skill-prompt-kek-<env>` (`SKILL_KEK_KMS`) |
| Images | Artifact Registry | repo `skirm`, tagged with the commit |
| Runtime identity | service account `skirm-run-<env>` | reads only `<env>-*` secrets |

Redis has no public endpoint: the Cloud Run pieces reach it through Direct VPC egress (`--network default --subnet default --vpc-egress private-ranges-only`). Postgres is Supabase's public pooler host; with `private-ranges-only`, traffic to public addresses skips the VPC and leaves through Cloud Run's own internet egress (IPv4), so no NAT or connector is needed. Don't switch to `--vpc-egress all-traffic` without a Cloud NAT on the subnet, or the pooler becomes unreachable. Cloud Run URLs are `https://<service>-<project number>.<region>.run.app`, so they are known before the first deploy.

### What the user supplies

- A GCP project with billing, and a deployer service account with Owner on it. Don't use the Compute Engine default service account: it only has Editor, which can't set IAM policies, read secrets, use KMS keys or create the VPC peering.
- A Supabase project for Postgres, its database password and its session-pooler host ("Database (Supabase)" below).
- An API key for an OpenAI-compatible model provider (default: OpenRouter with `anthropic/claude-haiku-5.5`). Without it every match plays the offline greedy brain and benchmarks and trials end `needs_model`; `scripts/deploy-gcp.sh` sets `V2_BRAIN=model` when `<env>-llm-api-key` (or the older `<env>-openrouter-api-key`) exists, `greedy` otherwise. Another provider or model: set the `LLM_BASE_URL`, `LLM_MODEL` (and optionally `LLM_PLANNER_MODEL`, `LLM_PRICE_INPUT_USD`, `LLM_PRICE_OUTPUT_USD`) repository variables, which `deploy.yml` passes to the script; unset keeps the defaults.
- The Privy app id and its **verification key** (Privy dashboard → Basics → API keys → "Verify with key instead"; a `-----BEGIN PUBLIC KEY-----` PEM, not the `privy_app_secret_…`). Add the web URL to Privy's allowed domains (Basics → Domains and clients). Never run a deployed environment with `AUTH_MODE=dev`: dev mode trusts any `x-dev-user` header.
- For the confidential features: a Sepolia account with test ETH as the Zama operator (its key becomes `<env>-zama-operator-key`), and the `packages/fhevm` contracts deployed (they already are; addresses in `packages/fhevm/deployments/sepolia.json`). See "Zama Protocol (Sepolia)" below.

### Match logs and the skill vault key

- **Match logs stay in Postgres:** each `v2_matches` row holds the hash-chained log and its `logHash`; ranked hashes go to the registry contract. Frames for `v2_replay` live in Redis for 6 hours. Nothing is written to Cloud Storage.
- **Cloud KMS wraps the skill data keys:** set `SKILL_KEK_KMS=projects/<project>/locations/<region>/keyRings/skill-vault/cryptoKeys/skill-prompt-kek-<env>` and leave `SKILL_KEK` unset. Each row's `key_id` records the wrapper (`gcp-kms:<key name>` or `local:<hash>`). Unwrapped data keys are cached in memory (LRU, 256 keys, 5 minutes) to limit KMS calls. The runtime account needs `roles/cloudkms.cryptoKeyEncrypterDecrypter` on the key. Rotating the KMS key is safe, because KMS picks the key version on decrypt.
- **Precedence:** if `SKILL_KEK` is set, it seals new versions, and `SKILL_KEK_KMS` (if also set) only opens rows that KMS sealed. Rows sealed with a local KEK open only while that same `SKILL_KEK` is set; there is no re-wrap tool yet. So a deployed environment runs on KMS from day one and never sets `SKILL_KEK`.
- **Dev KEK:** with `NODE_ENV=production`, the built-in dev KEK and no `SKILL_KEK_KMS`, every service logs a loud `WARNING` at boot but still starts (the local docker run for judges sets production).

### One-time setup (per project, then per environment)

```sh
P=<project id> R=us-central1 ENV=staging
NUM=$(gcloud projects describe $P --format='value(projectNumber)')
gcloud config set project $P

# Per project
gcloud services enable run.googleapis.com artifactregistry.googleapis.com \
  redis.googleapis.com secretmanager.googleapis.com cloudkms.googleapis.com cloudbuild.googleapis.com \
  servicenetworking.googleapis.com compute.googleapis.com iam.googleapis.com cloudresourcemanager.googleapis.com
gcloud artifacts repositories create skirm --repository-format=docker --location=$R
gcloud kms keyrings create skill-vault --location=$R

# Per environment. Postgres is a Supabase project ("Database (Supabase)" below), not created here.
gcloud redis instances create skirm-redis-$ENV --size=1 --tier=basic --region=$R \
  --redis-version=redis_7_2 --network=default
gcloud redis instances update skirm-redis-$ENV --region=$R --update-redis-config=maxmemory-policy=noeviction
gcloud storage buckets create gs://$P-$ENV-maps --location=$R --uniform-bucket-level-access
gcloud kms keys create skill-prompt-kek-$ENV --keyring=skill-vault --location=$R --purpose=encryption

# Runtime service account: only this environment's secrets and key
gcloud iam service-accounts create skirm-run-$ENV
SA=skirm-run-$ENV@$P.iam.gserviceaccount.com
gcloud projects add-iam-policy-binding $P --member=serviceAccount:$SA --role=roles/secretmanager.secretAccessor \
  --condition="expression=resource.name.startsWith(\"projects/$NUM/secrets/$ENV-\"),title=$ENV-secrets-only"
gcloud kms keys add-iam-policy-binding skill-prompt-kek-$ENV --keyring=skill-vault --location=$R \
  --member=serviceAccount:$SA --role=roles/cloudkms.cryptoKeyEncrypterDecrypter
```

### Secrets

Create them from files so values never reach the shell history or a log, and delete the files afterwards.

```sh
umask 077
# $ENV-database-url: the Supabase session-pooler URL, written to a file as in
# "Database (Supabase)" below; `create` the first time, `versions add` afterwards.
gcloud secrets create $ENV-database-url --data-file=dburl
shred -u dburl

gcloud secrets create $ENV-privy-verification-key --data-file=privy-es256.pub.pem
# Optional: $ENV-llm-api-key (or the older $ENV-openrouter-api-key), $ENV-bench-secret (openssl rand -hex 32), $ENV-ops-token,
# $ENV-zama-operator-key, $ENV-database-ssl-ca (a PEM CA, becomes DATABASE_SSL_CA). The runtime account's secretAccessor binding above covers every $ENV- secret.
```

### Each deploy

```sh
PROJECT=<project id> PRIVY_APP_ID=<app id> scripts/deploy-gcp.sh      # ENV=staging by default
```

`scripts/deploy-gcp.sh` first works out what changed: each piece is compared with the commit its running image was built from (the image tag), and only pieces whose inputs differ are built and deployed (`SERVICES=all` deploys everything, `SERVICES=web,api` exactly those; the script header lists the inputs). A change to the lockfile, the Dockerfile, the script or `deploy.yml` redeploys everything; a change under `apps/web` or `packages/ui` deploys only web. It then builds missing images for the current commit on Cloud Build (`docker/cloudbuild.yaml` for migrate/api/worker/realtime, `docker/cloudbuild.web.yaml` for `web-<env>` with the environment's URLs and Privy app id), then deploys with `V2_BRAIN` and `SKILL_KEK_KMS` (no volume, no `SKILL_KEK`) in the System Architecture order: the `migrate-<env>` job, `api-<env>`, `worker-<env>`, `web-<env>`, and `realtime-<env>` last, because a new realtime revision ends live matches. Don't deploy during demo windows. It ends with `curl $API_URL/health`, which should return `{"ok":true}`.

Env vars and secrets are merged into each service (`--update-env-vars`, `--update-secrets`), not replaced, so a value set by hand on a service survives a deploy. The flip side: unsetting a variable (or deleting a repository variable) does not remove it from the service. Remove it once by hand, for example `gcloud run services update api-staging --region=us-central1 --remove-env-vars=LLM_MODEL` (and the same on the other services that have it).

Notes:
- `gcloud run worker-pools` uses gRPC. `scripts/deploy-gcp.sh` falls back to the REST API by itself. From an environment whose proxy only passes HTTPS/1.1 (Claude Code cloud sessions), create or update the worker pool with the Cloud Run v2 REST API instead (`POST https://run.googleapis.com/v2/projects/$P/locations/$R/workerPools?workerPoolId=worker-$ENV`, same env, secrets and `vpcAccess` as `api-<env>`, `scaling.manualInstanceCount: 1`).
- A proxy that attaches a GCP token to `*.run.app` requests gets `401 invalid_token` from the public services. Don't scope the GCP credential to `*.run.app`.
- All three backend services get the shared secret set for simplicity; `<env>-ops-token` goes to the api only. To follow the trust table in System Architecture exactly, drop the model key (`LLM_API_KEY` / `OPENROUTER_API_KEY`; the api then casts replays with the template caster) and `BENCH_SECRET` from `api` and the Privy key from `worker`.
- `api`, `realtime` and `web` are public (`--allow-unauthenticated`), because the app does its own auth with Privy. `worker` and `migrate` have no endpoint.
- `scripts/smoke.sh` needs `AUTH_MODE=dev`, so it runs against local or a throwaway dev-auth stack only, never a deployed environment.
- Map files load from the bundled `spec/maps`. The `maps` bucket is for later.

### Deploy from CI

`.github/workflows/deploy.yml` runs `scripts/deploy-gcp.sh` for staging on every push to `main` (it does not wait for `ci`), and from the Actions tab ("Run workflow"). The Cloud Build image build is the only check: if an app fails to build, the script stops before anything is deployed. Deploys queue and never cancel each other. Each push deploys only the pieces whose inputs changed since their running image, so a frontend-only push leaves api, worker and realtime alone; a push that touches realtime's inputs still ends live matches. Run the workflow by hand with `services=all` after changing something outside git, such as a secret or a repository variable (including the `PUBLIC_*` URLs baked into web). `V2_BRAIN` is `model`, so staging matches, benchmarks and trials call the configured model (OpenRouter and `anthropic/claude-haiku-5.5` unless the `LLM_*` repository variables say otherwise) and spend from the `<env>-llm-api-key` (or `<env>-openrouter-api-key`) key; keep a spend limit on that key.

GitHub signs in with Workload Identity Federation (no key). The provider only accepts this repository on `refs/heads/main`, matched by its numeric ID (`1441348378`) rather than its name so a rename or transfer doesn't break deploys, and the deployer account can attach only `skirm-run-<env>` and the Compute Engine default account (which Cloud Build runs as), and can't read secret values. One-time setup:

```sh
P=<project id> NUM=<project number>
SA=skirm-deploy-github@$P.iam.gserviceaccount.com
gcloud services enable iamcredentials.googleapis.com sts.googleapis.com
gcloud iam workload-identity-pools create github --location=global --display-name="GitHub Actions"
gcloud iam workload-identity-pools providers create-oidc skirm --location=global --workload-identity-pool=github \
  --issuer-uri=https://token.actions.githubusercontent.com \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.repository_id=assertion.repository_id,attribute.ref=assertion.ref" \
  --attribute-condition="assertion.repository_id == '1441348378' && assertion.ref == 'refs/heads/main'"
gcloud iam service-accounts create skirm-deploy-github --display-name="GitHub Actions deployer"
for role in run.admin cloudbuild.builds.editor serviceusage.serviceUsageConsumer viewer; do
  gcloud projects add-iam-policy-binding $P --member=serviceAccount:$SA --role=roles/$role --condition=None
done
gcloud storage buckets add-iam-policy-binding gs://${P}_cloudbuild --member=serviceAccount:$SA --role=roles/storage.objectAdmin
gcloud iam service-accounts add-iam-policy-binding skirm-run-staging@$P.iam.gserviceaccount.com \
  --member=serviceAccount:$SA --role=roles/iam.serviceAccountUser
# Cloud Build runs builds as the Compute Engine default account here; submitting one needs actAs on it.
gcloud iam service-accounts add-iam-policy-binding $NUM-compute@developer.gserviceaccount.com \
  --member=serviceAccount:$SA --role=roles/iam.serviceAccountUser
gcloud iam service-accounts add-iam-policy-binding $SA --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$NUM/locations/global/workloadIdentityPools/github/attribute.repository_id/1441348378"
```

The ID comes from `gh api repos/armlynobinguar/skirm -q .id`. A provider set up before this change matched the old name `TyronVT/skirm`, so after the repo moved to `armlynobinguar/skirm` every deploy failed at `google-github-actions/auth` with "The given credential is rejected by the attribute condition". To move an existing setup over to the ID:

```sh
P=<project id> NUM=<project number>
SA=skirm-deploy-github@$P.iam.gserviceaccount.com
gcloud iam workload-identity-pools providers update-oidc skirm --project=$P --location=global --workload-identity-pool=github \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.repository_id=assertion.repository_id,attribute.ref=assertion.ref" \
  --attribute-condition="assertion.repository_id == '1441348378' && assertion.ref == 'refs/heads/main'"
gcloud iam service-accounts add-iam-policy-binding $SA --project=$P --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$NUM/locations/global/workloadIdentityPools/github/attribute.repository_id/1441348378"
```

Repository variables (Settings → Secrets and variables → Actions → Variables; none are secret): `GCP_PROJECT`, `GCP_WIF_PROVIDER` (`projects/<number>/locations/global/workloadIdentityPools/github/providers/skirm`), `GCP_DEPLOY_SA` and `PRIVY_APP_ID`. Optional: the model settings `LLM_BASE_URL`, `LLM_MODEL`, `LLM_PLANNER_MODEL`, `LLM_PRICE_INPUT_USD` and `LLM_PRICE_OUTPUT_USD` (unset: OpenRouter and its default model; the deploy sets `V2_BRAIN=model`, and without the `<env>-llm-api-key` or `<env>-openrouter-api-key` secret every agent plays the greedy brain). For the custom domain, also `PUBLIC_API_URL` (`https://api.playskirm.xyz`), `PUBLIC_WS_URL` (`wss://rt.playskirm.xyz/ws`) and `CORS_ORIGINS` (`https://playskirm.xyz,<web run.app URL>`); without them the deploy points web at the run.app URLs and the api refuses the custom domain's origin. Run `scripts/deploy-gcp.sh` by hand with the same three variables. Also optional, passed to the services only when set: `LLM_MODELS` (the per-agent model catalog, JSON; [economy.md](economy.md)), and `SAMPLE_MATCH_ID`, which is baked into the web image as `NEXT_PUBLIC_SAMPLE_MATCH_ID` (the ranked, recorded match behind `/verify`'s "Try a sample match"; empty hides the button). No value may contain `@`.

### Zama Protocol (Sepolia)

The confidential features (sealed loadouts and stakes, Fog Skirm, sealed auctions, benchmark seeds, sealed predictions, the private ladder, earned cosmetic drops, season prizes, sealed community votes, secret missions, and skill royalties once `SkillRoyalties` is deployed) stay off until the `ZAMA_ENABLED` repository variable is `1`. The deploy then sets `ZAMA_ENABLED=1` on api, worker and realtime and bakes `NEXT_PUBLIC_ZAMA_ENABLED=1` into the web image. Contract addresses come from `packages/fhevm/generated` (written by `npm run deploy:sepolia -w @skirm/fhevm`, [packages/fhevm/README.md](../packages/fhevm/README.md)), which is bundled into every image, so a redeploy of the contracts redeploys every service on the next push. Optional variables: `SEPOLIA_RPC_URL` (default publicnode), `ZAMA_RELAYER_URL` (default the SDK's Sepolia relayer), `ZAMA_LADDER_MATCHMAKING`, `ZAMA_MISSIONS_POLL_MS` (worker, secret missions), and for the test ETH drip `ZAMA_DRIP_WEI` (wei per drip, default `500000000000000`, 0.0005 ETH) and `ZAMA_DRIP_DAILY_CAP` (drips per 24 hours, default 50). Sealed tournament seeding (`SealedTournament`) is **not deployed yet**: it needs no new variable or secret (the api uses the same operator key), only `DEPLOY_CONTRACTS=SealedTournament npm run deploy:sepolia -w @skirm/fhevm` and the regenerated `packages/fhevm/generated` committed; until then sealed tournaments answer `404 sealed_disabled` and the create form's option is refused. The api and realtime both send from the operator key in separate processes, so a nonce clash between them is possible under load; a failed result is retried by the next sync.

**Secret missions need a contract deploy first.** `SecretMissions` is not deployed yet: run `DEPLOY_CONTRACTS=SecretMissions npm run deploy:sepolia -w @skirm/fhevm` (with `MISSIONS_OPERATOR` set to the operator account, or left to default to `MATCH_OPERATOR`), commit `deployments/sepolia.json` and `generated/index.ts`, and the next deploy turns the worker poller, the realtime submissions and the home hub card on. No new repository variable or secret: it uses `ZAMA_ENABLED` and the existing `<env>-zama-operator-key`.

Agent rentals in cSKIRM with sealed prices (`AgentRentals`) are deployed at `0xb586735cA0757C5ffc9E622a0dC25a4667D5D2Ca` but not recorded yet: until it is added to `deployments/sepolia.json` and `generated/` is regenerated and committed, the api's `/zama/rentals` routes answer 404 and the web keeps rentals hidden. No new repository variable or secret: the address comes from `packages/fhevm/generated` (optional override `ZAMA_RENTALS_ADDRESS` / `NEXT_PUBLIC_ZAMA_RENTALS_ADDRESS`), the server reads the chain only, and migration `0031_zama_rentals` runs with the others.

The operator key settles sealed matches, commits benchmark seeds, runs the prediction markets, reports to the private ladder, grants earned cosmetic drops, pays the season prizes, opens and feeds the secret missions (SecretMissions, not deployed yet, see above), accrues skill royalties after ranked wins (SkillRoyalties, not deployed yet) and opens the weekly sealed poll (SealedPolls, not deployed yet: until `DEPLOY_CONTRACTS=SealedPolls` is run and `packages/fhevm/generated` committed, the worker and the web leave it off). It is the deployer of `packages/fhevm` unless the deploy set `MATCH_OPERATOR` and the others. Keep it in Secret Manager, never in GitHub. Without the secret, the servers only read the chain and the deploy prints a warning.

```bash
printf %s "$OPERATOR_PRIVATE_KEY" | gcloud secrets create $ENV-zama-operator-key --data-file=-
gh variable set ZAMA_ENABLED --body 1
gh workflow run deploy.yml -f services=all
```

**Test ETH drip ("Get started on Sepolia").** The api sends a small amount of Sepolia ETH (`POST /zama/drip`) to a signed-in player's linked EVM address, once a day per account and per address, up to `ZAMA_DRIP_DAILY_CAP` drips a day, so a first-time player or judge can pay gas without hunting for a faucet. It pays from the `<env>-zama-drip-key` secret (`ZAMA_DRIP_KEY`, api only), a fresh Sepolia key used for nothing else. Without that secret it falls back to the operator key (then both pay from one account, and the api and realtime may race for a nonce now and then), and without either the drip is off and the web card links the public faucet. Each drip pays a 0.002 gwei tip and at most twice the base fee, so 0.1 Sepolia ETH covers about 200 drips at the default 0.0005 ETH. Fund the drip address (the api logs it at start: `zama: test ETH drip on, from 0x…`; or `cast wallet address --private-key …` locally) from a public faucet, and top it up when the api starts answering `drip_empty`.

```bash
cast wallet new                     # a fresh key; keep only the private key, in Secret Manager
printf %s "$DRIP_PRIVATE_KEY" | gcloud secrets create $ENV-zama-drip-key --data-file=-
gh variable set ZAMA_DRIP_DAILY_CAP --body 50     # optional
gh variable set ZAMA_DRIP_WEI --body 500000000000000   # optional
gh workflow run deploy.yml -f services=api
```

Season prizes in cSKIRM need `SeasonPrizes`, which is deployed at `0x5C2276fcc6415FA97ffa7222297dd907d91DdC82` (default split, operator `0xBF0e…5c6D`) but not recorded yet: record it in `deployments/sepolia.json` (a fresh one would be `DEPLOY_CONTRACTS=SeasonPrizes npm run deploy:sepolia -w @skirm/fhevm`) (optional `PRIZES_OPERATOR`, default `MATCH_OPERATOR`, and `SEASON_PRIZE_SPLITS`, default the season split) and commit `deployments/sepolia.json` and `generated/index.ts`. The worker then pays each locked season with the same `<env>-zama-operator-key` secret and the Leaderboards show the prize card; no new repository variable or secret is needed. Until then both stay off.

Earned cosmetic drops (`CosmeticDrops`) are deployed at `0xbE50C0fc53dCA53FCF2F6a50e48fd74e061f6feC` (operator `0xBF0e…5c6D`, the match operator) but not recorded yet: record it in `deployments/sepolia.json` (a fresh one would be `DEPLOY_CONTRACTS=CosmeticDrops npm run deploy:sepolia -w @skirm/fhevm`, optionally with `DROPS_OPERATOR`), commit `deployments/sepolia.json` and `generated/index.ts`, and push. No new repository variable or secret: the address ships in `packages/fhevm/generated`, realtime grants with the existing `<env>-zama-operator-key`, and until the contract is deployed the drop routes answer 404 and the "Drops 🔒" shelf says drops are not live yet.

**Achievement badges (SkirmBadges).** The api mints soulbound achievement badges with an encrypted
stat once `generated/index.ts` carries SkirmBadges' address. One is deployed at
`0xdA7E50c8c058249Fcc8903D3eE18EBddb1eB8CF8`, but with the shared operator `0xBF0e…5c6D`, not a dedicated badges account; use it
with that key, or deploy a new one as below.
To turn them on: create a Sepolia account for the badges operator and fund it with a little test ETH
(each mint is about 330k gas), deploy with `BADGES_OPERATOR=<that address> DEPLOY_CONTRACTS=SkirmBadges
npm run deploy:sepolia -w @skirm/fhevm`, commit `deployments/sepolia.json` and `generated/index.ts`,
and store its key as `<env>-zama-badges-key` (passed to the api only as
`ZAMA_BADGES_OPERATOR_PRIVATE_KEY`). Without that secret the api signs with `ZAMA_OPERATOR_PRIVATE_KEY`,
which then has to be the `BADGES_OPERATOR`, and can race realtime's sends for a nonce. No new GitHub
variable is needed.

```bash
printf %s "$BADGES_OPERATOR_PRIVATE_KEY" | gcloud secrets create $ENV-zama-badges-key --data-file=-
```

Skill royalties need no new variable or secret: once `SkillRoyalties` is deployed (not yet; [packages/fhevm/README.md](../packages/fhevm/README.md#skillroyalties-confidential-skill-royalties-in-cskirm)) and `generated/` is committed, realtime accrues with the same operator key. Fund its pool by pointing SkillAuction's treasury at it (`SkillAuction.setFee(<royalties>, <bps>)`, by the auction's owner) or by sending it cSKIRM.

**Gas sponsorship (not live).** [gas-sponsorship.md](gas-sponsorship.md) describes EIP-7702 sponsored calls. They stay off until `SkirmSponsoredDelegate` is deployed (`DEPLOY_CONTRACTS=SkirmSponsoredDelegate`) and both of these are set: the `ZAMA_SPONSOR_DELEGATE_ADDRESS` repository variable (the delegate's address), and the `<env>-zama-sponsor-key` secret (a fresh key funded with Sepolia ETH, not the operator key). Both reach the api only. The daily limits (`ZAMA_SPONSOR_DAILY_TX`, `ZAMA_SPONSOR_DAILY_BUDGET`, `ZAMA_SPONSOR_MAX_GAS`, `ZAMA_SPONSOR_MAX_FEE_GWEI`) keep their defaults in the deploy; see .env.example.

```bash
printf %s "$SPONSOR_PRIVATE_KEY" | gcloud secrets create $ENV-zama-sponsor-key --data-file=-
gh variable set ZAMA_SPONSOR_DELEGATE_ADDRESS --body 0x…
```

After changing a variable or a secret, run the deploy workflow by hand with `services=all`: the default `services=auto` redeploys only the pieces whose files changed, so a new value would wait for the next commit that touches each service (the web image built for a commit is reused, so a new `SAMPLE_MATCH_ID` lands with the next commit deployed with `services=web` or `all`).

## Database (Supabase)

Production Postgres is the Supabase project `dzbiuvcfwegxyavzemfe` (Postgres 15 or 17; the
migrations need no extension, role or superuser). api, worker, realtime and the `migrate-<env>` job
all read `DATABASE_URL` from the `<env>-database-url` secret.

### The secret

Use the Supavisor **session** pooler. Copy its host from the dashboard (Connect → Session pooler):

```
postgresql://postgres.dzbiuvcfwegxyavzemfe:<url-encoded password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require
```

- **Session pooler, port 5432.** The direct host `db.<ref>.supabase.co` is IPv6 only and Cloud Run
  egress is IPv4, so it can't be reached. The transaction pooler (port 6543) hands each statement to
  any server connection, which breaks the session advisory lock the worker takes while seeding
  (`withAdvisoryLock`). In session mode each client connection keeps one server connection, so
  advisory locks and transactions behave as on a plain Postgres. skirm sends only unnamed statements
  and uses no LISTEN/NOTIFY (pub/sub is Redis).
- **User `postgres.<ref>`, database `postgres`.** Nothing in the code assumes the old `skirm` user or
  database name.
- **URL-encode the password** (`@`, `:`, `/`, `?`, `#` and `%` break the URL otherwise).
- **`sslmode=require`** turns TLS on with libpq's meaning: encrypted, certificate not checked.
  `@skirm/db` (`resolveDbConnection`) strips `sslmode` before node-postgres sees it, because
  node-postgres would otherwise treat `require` as `verify-full` and fail on Supabase's own CA. To
  check the certificate too, download the CA (Database settings → SSL configuration), store it as the
  `<env>-database-ssl-ca` secret (the deploy maps it to `DATABASE_SSL_CA`) and use
  `sslmode=verify-full`. `DATABASE_SSL` (repository variable) overrides the URL's mode. A URL without
  `sslmode` (the local Docker Postgres) connects without TLS.

Set or rotate it from a file, so the password never reaches the shell history or a log:

```sh
umask 077
# pgpw: the database password (Supabase dashboard → Database settings → Reset database password).
python3 -c 'import sys, urllib.parse; print(urllib.parse.quote(open(sys.argv[1]).read().strip(), safe=""), end="")' pgpw > pgpw.enc
printf 'postgresql://postgres.%s:%s@%s:5432/postgres?sslmode=require' \
  dzbiuvcfwegxyavzemfe "$(cat pgpw.enc)" aws-0-<region>.pooler.supabase.com > dburl
gcloud secrets versions add $ENV-database-url --data-file=dburl     # `secrets create` the first time
shred -u pgpw pgpw.enc dburl
```

The services read `:latest` only when an instance starts, and realtime and the worker never restart
on their own, so after a new version run the deploy workflow with `services=all` (or
`SERVICES=all scripts/deploy-gcp.sh`). A plain push deploys only what changed and would leave the
old URL on the untouched services. To rotate the password without downtime, add the new version
and redeploy right after resetting the password in Supabase; the old connections stay up until the
new revisions replace them. Disable the old secret version afterwards
(`gcloud secrets versions disable <n> --secret=$ENV-database-url`).

### Connections

Every process opens one node-postgres pool, at most `DATABASE_POOL_MAX` connections (default 5,
2 at least; repository variable), opened on demand and closed after 10 s idle; the migrate job uses
one. Supavisor's session mode allows as many clients as its pool size (Database settings →
Connection pooling), and every pooled connection also counts towards the compute size's Postgres
`max_connections` (about 60 on the free and small tiers), shared with the dashboard and Supabase's
own services. Budget: api + worker + realtime at 5 each is 15, and twice that while a deploy runs
old and new revisions side by side, plus 1 for migrate, so 31. Set the pooler's pool size to about
35, or lower `DATABASE_POOL_MAX` to 3 on a smaller pool. "Max client connections reached" in the
logs means the budget is too small.

### Supabase settings

- **Data API off** (Project settings → Data API, or remove `public` from the exposed schemas).
  skirm never uses it. Migration `0028_supabase_api_roles` also revokes the `anon` and
  `authenticated` roles' grants on `public`, now and for later tables, so the public anon key can't
  read or write skirm's tables even with the Data API on.
- **Network restrictions:** leave them off, or allow all IPv4. Cloud Run's egress addresses change;
  pinning them would need Cloud NAT with a static IP and `--vpc-egress all-traffic`.
- **SSL enforcement** (Database settings → SSL configuration) may be on; the URL above uses TLS.

### Backups and restore

Postgres holds everything that matters: accounts, the credits ledger, purchases, rental passes and
match history.

- **Daily backups** come with the Pro plan and up (kept 7 days on Pro, longer on higher plans;
  Database → Backups). The free plan has none you can restore, so on it take the logical dump below
  every day.
- **Point-in-time recovery** is a paid add-on (Pro plan, Small compute or larger; 7, 14 or 28 days).
  With it on, the daily backups are replaced by continuous WAL archiving, and the project can be
  restored to any second in the window.
- **Restore** from the dashboard (Database → Backups → Restore, or Point in time). An in-place
  restore replaces the project's data and takes the database offline for a while, so expect errors
  from the services meanwhile (don't run it during a demo window) and redeploy with `services=all`
  afterwards so every pool reconnects cleanly. Prefer "Restore to a new project" where the plan
  offers it: check the rows there, then point `<env>-database-url` at the new project's session
  pooler as in "The secret" and redeploy.
- **Our own copy**, plan independent: a logical dump through the session pooler, kept outside Supabase.

  ```sh
  pg_dump "$(cat dburl)" --format=custom --no-owner --no-privileges --file=skirm-$(date -u +%F).dump
  gcloud storage cp skirm-*.dump gs://<backup bucket>/   # create one with a retention policy
  ```

**Restore drill**, once a month and before mainnet: restore a backup (or a dump with
`pg_restore --no-owner`) into a scratch project or local Postgres, run
`SELECT count(*) FROM accounts; SELECT count(*) FROM ledger_rows;`, compare with production, then
delete it. A backup that has never been restored is not a backup yet.

## Error reporting

Every service writes unexpected errors as structured log lines that Cloud Error Reporting groups on
its own (no SDK or key): api 5xx responses, realtime errors while handling a client message, and
unhandled rejections and uncaught exceptions in api, realtime and worker (an uncaught exception
exits the process, and Cloud Run starts a fresh instance). An event carries the error's name, code
and stack frames, the service and revision, and for the api the method and path. It never carries
the error message or a query string, which can quote secrets or user text.

To be told about new errors, turn on notifications once per project: Error Reporting in the console
→ "Configure notifications" → pick a notification channel (email or Slack). New error groups and
spikes then alert.

## Rate limits

The api counts every request per client in one-minute windows, with Redis counters shared by every
instance. The client is the `X-Forwarded-For` entry added by our own proxy, counted from the end
(`TRUSTED_PROXY_HOPS`: 1 on plain Cloud Run, 2 behind an external HTTPS load balancer), so a
client cannot pick a fresh bucket by sending its own header:

| Bucket | Default | Routes |
| --- | --- | --- |
| strict | 20 / min (`RATE_LIMIT_STRICT`) | `POST /auth/session`, `/credits/deposits`, `/rentals/:offerId`, `/market/:id/purchase`, `/listing`, `/trial`, `/skills/:id/mint`, `/cosmetics/:id/buy`: chain RPC, paid work, sign-in |
| general | 300 / min (`RATE_LIMIT_GENERAL`) | everything else; `GET /health` is never limited |

Over the limit: 429 `rate_limited` with `Retry-After`. If Redis is down the limiter lets requests
through rather than taking the api with it. The realtime server caps each connection at 30 messages
per 10 s (one `rate_limited` error, then the rest are dropped).

These limits stop one client flooding the chain RPC or the queues. Volumetric attacks belong at the edge:
put the Cloud Run services behind an external HTTPS load balancer with a Cloud Armor policy (a
per-IP `rate-based-ban` rule, for example 600 requests per minute, and the preconfigured WAF rules).

## Cost alert

Milestones (Observability) asks for a cost alert, and System Architecture routes alerts through Cloud Logging/Monitoring and Billing budgets. The app can't reach those, so it writes a log line:

- worker and realtime add every model call's `costUsd` to a per-UTC-day total in Redis (`cost:usd:<YYYY-MM-DD>`, shared by all instances).
- When the day's total crosses 50 % and 80 % of `COST_ALERT_DAILY_USD` (default 10, `0` = off), one instance logs `cost_alert` at warn. At 100 % it logs at error. Fields: `day`, `level`, `spentUsd`, `budgetUsd`.
- On GCP, create a log-based metric on `jsonPayload.msg="cost_alert"` (the realtime line starts with `[realtime] cost_alert`) and alert on it in Cloud Monitoring. Keep the Billing budget and the provider spend limits on each key: they are the hard stops.

## Appendix: Cloud SQL (legacy)

Until the move to Supabase, production ran on Cloud SQL for PostgreSQL 16 `skirm-pg-<env>`
(db-f1-micro, 10 GiB SSD, private IP only, database `skirm_kms`, user `skirm`), reached over
private services access and Direct VPC egress. The instance is **kept for rollback** until it is
decommissioned; nothing in the code depends on it.

- **Rollback:** add a version of `<env>-database-url` with the Cloud SQL URL
  (`postgres://skirm:<password>@<private IP>:5432/skirm_kms`, no `sslmode`: the private IP path has
  no TLS) and redeploy with `services=all`. Writes made on Supabase since the cutover are not on
  the instance; copy them back first or accept losing them.
- **Backups** (still on while it exists): daily at 03:00 UTC, 14 kept, point-in-time recovery with 7
  days of logs. `ENV=staging PROJECT=$PROJECT scripts/check-backups.sh` checks them (read only).
  Restore by cloning, never in place:
  `gcloud sql instances clone skirm-pg-$ENV skirm-pg-$ENV-restore --point-in-time=<UTC time>`, or
  `gcloud sql backups restore <BACKUP_ID> --restore-instance=<new instance> --backup-instance=skirm-pg-$ENV`.
- **Recreating it** (only for a rollback after decommissioning): enable `sqladmin.googleapis.com` and
  `servicenetworking.googleapis.com`, set up private services access (the `google-managed-services`
  range and `gcloud services vpc-peerings connect` on `default`; on a fresh project first create the
  Service Networking agent and give it `roles/servicenetworking.serviceAgent`), then
  `gcloud sql instances create skirm-pg-$ENV --database-version=POSTGRES_16 --edition=enterprise --tier=db-f1-micro --storage-type=SSD --storage-size=10 --region=$R --network=default --no-assign-ip --backup-start-time=03:00 --retained-backups-count=14 --enable-point-in-time-recovery --retained-transaction-log-days=7`.
- **Decommissioning:** once Supabase has run cleanly for a while and a Supabase restore drill has
  passed, take a final export (`gcloud sql export sql skirm-pg-$ENV gs://<bucket>/final.sql.gz --database=skirm_kms`),
  then `gcloud sql instances delete skirm-pg-$ENV`, delete `scripts/check-backups.sh` and this appendix.
