/**
 * Deploys skirm's FHEVM contracts and records them in deployments/<network>.json, then regenerates
 * the web-facing module in generated/.
 *
 *   npm run deploy:sepolia -w @skirm/fhevm
 *
 * Env: SEPOLIA_RPC_URL, DEPLOYER_PRIVATE_KEY (required on Sepolia), and optionally
 * DEPLOY_CONTRACTS (comma list, default every contract:
 * ConfidentialSkirmCredits,SkirmMatch,FogSkirm,SkillAuction,BenchmarkSeeds,MatchPredictions,PrivateLadder,CosmeticDrops,SeasonPrizes,SkirmBadges,AgentRentals,SealedPolls,SealedDraft,SecretMissions,SealedTournament,SkillRoyalties; e.g.
 * `SkirmMatch` to add it next to an already deployed token, `FogSkirm` to add the Fog Skirm mode,
 * which takes no constructor arguments, `SkillAuction` to add the sealed-bid skill auctions,
 * `BenchmarkSeeds` to add the on-chain benchmark seeds, `MatchPredictions` to add confidential
 * spectator predictions, `PrivateLadder` to add the encrypted rating ladder, `CosmeticDrops` to add
 * the earned cosmetic drops, not deployed yet, `SeasonPrizes` to add the confidential season
 * prize pools, `SkirmBadges` to add the soulbound achievement
 * badges, `AgentRentals` to add agent rentals with sealed
 * prices, `SealedPolls` to add sealed community votes, not
 * deployed yet, `SealedDraft` to add the sealed draft, which takes no
 * constructor arguments and is not deployed yet, `SecretMissions` to add
 * the daily secret missions, not deployed yet, `SealedTournament` to add
 * FHE-seeded tournament brackets, not deployed yet, or `SkillRoyalties` to add
 * confidential skill royalties, not deployed yet), CREDITS_OWNER (defaults to the
 * deployer), FAUCET_AMOUNT (base units, 6 decimals; default 1,000 cSKIRM), FAUCET_COOLDOWN_SECONDS
 * (default 86400), SEPOLIA_GAS_PRICE_GWEI (fixed fee and tip per gas, e.g. 0.05; default ethers').
 *
 * SkirmMatch escrows cSKIRM stakes, so it takes: the cSKIRM address (CREDITS_ADDRESS, else the one
 * deployed in this run or recorded in deployments/<network>.json), MATCH_OPERATOR (the game server
 * signer that settles results; default the deployer; the server holds its key as
 * ZAMA_OPERATOR_PRIVATE_KEY), TREASURY (fee recipient; default none) and FEE_BPS (fee on the matched
 * pot in basis points, at most 1000; default 0).
 *
 * SkillAuction escrows cSKIRM bids, so it takes the same cSKIRM address, TREASURY and
 * AUCTION_FEE_BPS (fee on the clearing price, at most 1000; default FEE_BPS, else 0).
 *
 * BenchmarkSeeds takes BENCHMARK_OPERATOR (the account that commits and publishes benchmark seeds;
 * default MATCH_OPERATOR, else the deployer; the worker holds its key as ZAMA_OPERATOR_PRIVATE_KEY)
 * and BENCHMARK_REVEAL_WINDOW_SECONDS (how long the operator has to publish before anyone may force
 * the reveal, 600..2592000; default 86400).
 *
 * MatchPredictions escrows cSKIRM predictions, so it takes the same cSKIRM address, SkirmMatch (the
 * one deployed in this run or recorded, else SKIRM_MATCH_ADDRESS, else none: every market then takes
 * the operator's result), PREDICTIONS_OPERATOR (opens, closes and resolves markets; default
 * MATCH_OPERATOR, else the deployer), TREASURY and PREDICTIONS_FEE_BPS (fee on the winnings, at most
 * 1000; default FEE_BPS, else 0).
 *
 * PrivateLadder takes SkirmMatch (as above: sealed matches are reported from its settlement),
 * LADDER_OPERATOR (reports off-chain ranked matches and asks isCloseMatch; default MATCH_OPERATOR,
 * else the deployer) and LADDER_MATCH_WINDOW (the rating gap isCloseMatch calls close, 25..1000;
 * default 200).
 *
 * CosmeticDrops (earned cosmetic drops, not deployed yet: `DEPLOY_CONTRACTS=CosmeticDrops`) takes
 * DROPS_OPERATOR (grants the drops; default MATCH_OPERATOR, else the deployer; the realtime server
 * holds its key as ZAMA_OPERATOR_PRIVATE_KEY).
 * SeasonPrizes (not deployed yet) escrows the cSKIRM season pools, so it takes the same cSKIRM
 * address, PRIZES_OPERATOR (posts each season's top N at season close; default MATCH_OPERATOR, else
 * the deployer; the worker signs with that account's key as ZAMA_OPERATOR_PRIVATE_KEY) and
 * SEASON_PRIZE_SPLITS (comma list of basis points per place, best first, 1..10 places summing to at
 * most 10000; default the off-chain season split 3000,2000,1500,500,500,500,500,500,500,500).
 * SkirmBadges (soulbound achievement badges with an encrypted stat; NOT DEPLOYED YET: deploy it with
 * `DEPLOY_CONTRACTS=SkirmBadges`) takes BADGES_OPERATOR (the api's signer that mints badges; default
 * MATCH_OPERATOR, else the deployer; the api holds its key as ZAMA_BADGES_OPERATOR_PRIVATE_KEY, else
 * ZAMA_OPERATOR_PRIVATE_KEY). A separate badges operator keeps the api's mints from racing realtime's
 * operator transactions for a nonce.
 * AgentRentals (not deployed yet) takes the same cSKIRM address, TREASURY and RENTAL_FEE_BPS (fee on
 * the sealed price, at most 1000; default 0: the owner gets the whole price).
 * SealedPolls takes POLLS_OPERATOR (opens the weekly "Skill of the week" poll and keeps allowlists;
 * default MATCH_OPERATOR, else the deployer; the worker holds its key as ZAMA_OPERATOR_PRIVATE_KEY).
 *
 * SecretMissions (not deployed yet) takes MISSIONS_OPERATOR (opens each day's mission and submits the
 * ranked metrics; default MATCH_OPERATOR, else the deployer; the server holds its key as
 * ZAMA_OPERATOR_PRIVATE_KEY). Its targets are drawn on chain, so it needs nothing else.
 *
 * SealedTournament (not deployed yet) escrows cSKIRM entry fees and pays the prizes, so it takes the
 * same cSKIRM address and TOURNAMENT_OPERATOR (creates tournaments and records results; default
 * MATCH_OPERATOR, else the deployer; the api holds its key as ZAMA_OPERATOR_PRIVATE_KEY).
 *
 * SkillRoyalties (not deployed yet) pays writers in cSKIRM, so it takes the same cSKIRM address,
 * ROYALTY_OPERATOR (records accruals after ranked wins; default MATCH_OPERATOR, else the deployer;
 * realtime signs with that account's key as ZAMA_OPERATOR_PRIVATE_KEY) and ROYALTY_RATES (public
 * per-win base rates by tier, "ranked,sealed" in base units; default 1000000,2000000). The owner can
 * seal the rates later with setSealedRates. To fund the pool from Exchange sales, point SkillAuction's
 * treasury at it: SkillAuction.setFee(<royalties>, <bps>).
 *
 * SkirmSponsoredDelegate (NOT DEPLOYED YET, never in the default list): the EIP-7702 delegate for
 * gas-sponsored calls (docs/gas-sponsorship.md). It takes no arguments and is not exported to the
 * web; deploy it on its own with DEPLOY_CONTRACTS=SkirmSponsoredDelegate, then set its address as the
 * server's ZAMA_SPONSOR_DELEGATE_ADDRESS.
 */
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { ethers, network } from "hardhat";

import { EXPORTED_CONTRACTS, readDeployments, writeDeployments, type DeploymentRecord, type NetworkDeployments } from "./lib/deployments";
import { writeGeneratedModule } from "./lib/generate";

const DEFAULT_FAUCET_AMOUNT = 1_000n * 10n ** 6n;
const DEFAULT_FAUCET_COOLDOWN = 24n * 60n * 60n;
/** The off-chain season split (packages/shared DEFAULTS.season.splitBps). */
const DEFAULT_SEASON_SPLITS = [3000, 2000, 1500, 500, 500, 500, 500, 500, 500, 500];

/** SEASON_PRIZE_SPLITS, else the default split; throws on anything SeasonPrizes would reject. */
function seasonSplits(): number[] {
  const raw = process.env.SEASON_PRIZE_SPLITS?.trim();
  if (!raw) return DEFAULT_SEASON_SPLITS;
  const splits = raw.split(",").map((s) => Number(s.trim()));
  const sum = splits.reduce((a, b) => a + b, 0);
  if (splits.length < 1 || splits.length > 10 || splits.some((b) => !Number.isInteger(b) || b < 0 || b > 10_000) || sum > 10_000)
    throw new Error(`SEASON_PRIZE_SPLITS: "${raw}" is not 1..10 basis points summing to at most 10000`);
  return splits;
}

/** Deployable on request only (DEPLOY_CONTRACTS), and not part of the generated web module. */
const OPTIONAL_CONTRACTS = ["SkirmSponsoredDelegate"] as const;

type ContractName = (typeof EXPORTED_CONTRACTS)[number] | (typeof OPTIONAL_CONTRACTS)[number];

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** An address from env `name`, else `fallback`; throws on a malformed value. */
function envAddress(name: string, fallback: string): string {
  const v = process.env[name]?.trim();
  if (!v) return fallback;
  if (!ADDRESS_RE.test(v)) throw new Error(`${name}: "${v}" is not an address`);
  return v;
}

/** Constructor arguments per contract (`contracts`: what is deployed so far on this network). */
function constructorArgs(name: ContractName, deployer: HardhatEthersSigner, contracts: Record<string, DeploymentRecord>): unknown[] {
  switch (name) {
    case "ConfidentialSkirmCredits":
      return [
        envAddress("CREDITS_OWNER", deployer.address),
        BigInt(process.env.FAUCET_AMOUNT || DEFAULT_FAUCET_AMOUNT),
        BigInt(process.env.FAUCET_COOLDOWN_SECONDS || DEFAULT_FAUCET_COOLDOWN),
      ];
    case "SkirmMatch": {
      const credits = envAddress("CREDITS_ADDRESS", contracts.ConfidentialSkirmCredits?.address ?? "");
      if (!credits) throw new Error("SkirmMatch needs cSKIRM: deploy ConfidentialSkirmCredits first or set CREDITS_ADDRESS");
      const feeBps = Number(process.env.FEE_BPS || 0);
      if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 1000) throw new Error(`FEE_BPS: ${process.env.FEE_BPS} is not 0..1000`);
      return [credits, envAddress("MATCH_OPERATOR", deployer.address), envAddress("TREASURY", ethers.ZeroAddress), feeBps];
    }
    case "FogSkirm":
      return [];
    case "SkillAuction": {
      const credits = envAddress("CREDITS_ADDRESS", contracts.ConfidentialSkirmCredits?.address ?? "");
      if (!credits) throw new Error("SkillAuction needs cSKIRM: deploy ConfidentialSkirmCredits first or set CREDITS_ADDRESS");
      const raw = process.env.AUCTION_FEE_BPS || process.env.FEE_BPS || 0;
      const feeBps = Number(raw);
      if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 1000) throw new Error(`AUCTION_FEE_BPS: ${raw} is not 0..1000`);
      return [credits, envAddress("TREASURY", ethers.ZeroAddress), feeBps];
    }
    case "BenchmarkSeeds": {
      const raw = process.env.BENCHMARK_REVEAL_WINDOW_SECONDS || 86_400;
      const window = Number(raw);
      if (!Number.isInteger(window) || window < 600 || window > 30 * 86_400) throw new Error(`BENCHMARK_REVEAL_WINDOW_SECONDS: ${raw} is not 600..2592000`);
      return [envAddress("BENCHMARK_OPERATOR", envAddress("MATCH_OPERATOR", deployer.address)), window];
    }
    case "MatchPredictions": {
      const credits = envAddress("CREDITS_ADDRESS", contracts.ConfidentialSkirmCredits?.address ?? "");
      if (!credits) throw new Error("MatchPredictions needs cSKIRM: deploy ConfidentialSkirmCredits first or set CREDITS_ADDRESS");
      const raw = process.env.PREDICTIONS_FEE_BPS || process.env.FEE_BPS || 0;
      const feeBps = Number(raw);
      if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 1000) throw new Error(`PREDICTIONS_FEE_BPS: ${raw} is not 0..1000`);
      return [
        credits,
        envAddress("SKIRM_MATCH_ADDRESS", contracts.SkirmMatch?.address ?? ethers.ZeroAddress),
        envAddress("PREDICTIONS_OPERATOR", envAddress("MATCH_OPERATOR", deployer.address)),
        envAddress("TREASURY", ethers.ZeroAddress),
        feeBps,
      ];
    }
    case "SkirmSponsoredDelegate":
      return [];
    case "PrivateLadder": {
      const raw = process.env.LADDER_MATCH_WINDOW || 200;
      const window = Number(raw);
      if (!Number.isInteger(window) || window < 25 || window > 1000) throw new Error(`LADDER_MATCH_WINDOW: ${raw} is not 25..1000`);
      return [
        envAddress("SKIRM_MATCH_ADDRESS", contracts.SkirmMatch?.address ?? ethers.ZeroAddress),
        envAddress("LADDER_OPERATOR", envAddress("MATCH_OPERATOR", deployer.address)),
        window,
      ];
    }
    case "CosmeticDrops":
      return [envAddress("DROPS_OPERATOR", envAddress("MATCH_OPERATOR", deployer.address))];
    case "SeasonPrizes": {
      const credits = envAddress("CREDITS_ADDRESS", contracts.ConfidentialSkirmCredits?.address ?? "");
      if (!credits) throw new Error("SeasonPrizes needs cSKIRM: deploy ConfidentialSkirmCredits first or set CREDITS_ADDRESS");
      return [credits, envAddress("PRIZES_OPERATOR", envAddress("MATCH_OPERATOR", deployer.address)), seasonSplits()];
    }
    case "SkirmBadges":
      return [envAddress("BADGES_OPERATOR", envAddress("MATCH_OPERATOR", deployer.address))];
    case "AgentRentals": {
      const credits = envAddress("CREDITS_ADDRESS", contracts.ConfidentialSkirmCredits?.address ?? "");
      if (!credits) throw new Error("AgentRentals needs cSKIRM: deploy ConfidentialSkirmCredits first or set CREDITS_ADDRESS");
      const raw = process.env.RENTAL_FEE_BPS || 0;
      const feeBps = Number(raw);
      if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 1000) throw new Error(`RENTAL_FEE_BPS: ${raw} is not 0..1000`);
      return [credits, envAddress("TREASURY", ethers.ZeroAddress), feeBps];
    }
    case "SealedPolls":
      return [envAddress("POLLS_OPERATOR", envAddress("MATCH_OPERATOR", deployer.address))];
    case "SealedDraft":
      return [];
    case "SecretMissions":
      return [envAddress("MISSIONS_OPERATOR", envAddress("MATCH_OPERATOR", deployer.address))];
    case "SealedTournament": {
      const credits = envAddress("CREDITS_ADDRESS", contracts.ConfidentialSkirmCredits?.address ?? "");
      if (!credits) throw new Error("SealedTournament needs cSKIRM: deploy ConfidentialSkirmCredits first or set CREDITS_ADDRESS");
      return [credits, envAddress("TOURNAMENT_OPERATOR", envAddress("MATCH_OPERATOR", deployer.address))];
    }
    case "SkillRoyalties": {
      const credits = envAddress("CREDITS_ADDRESS", contracts.ConfidentialSkirmCredits?.address ?? "");
      if (!credits) throw new Error("SkillRoyalties needs cSKIRM: deploy ConfidentialSkirmCredits first or set CREDITS_ADDRESS");
      const raw = process.env.ROYALTY_RATES?.trim() || "1000000,2000000";
      const rates = raw.split(",").map((v) => v.trim());
      if (rates.length !== 2 || !rates.every((v) => /^\d{1,19}$/.test(v) && BigInt(v) < 1n << 64n)) {
        throw new Error(`ROYALTY_RATES: "${raw}" is not two uint64 base-unit rates (ranked,sealed)`);
      }
      return [credits, envAddress("ROYALTY_OPERATOR", envAddress("MATCH_OPERATOR", deployer.address)), rates];
    }
  }
}

function selected(): ContractName[] {
  const raw = process.env.DEPLOY_CONTRACTS?.trim();
  if (!raw) return [...EXPORTED_CONTRACTS];
  const names = raw.split(",").map((s) => s.trim()).filter(Boolean);
  for (const n of names) {
    if (![...EXPORTED_CONTRACTS, ...OPTIONAL_CONTRACTS].includes(n as ContractName)) throw new Error(`DEPLOY_CONTRACTS: unknown contract "${n}"`);
  }
  return names as ContractName[];
}

/**
 * SEPOLIA_GAS_PRICE_GWEI, when set, caps the fee and tip of every deploy. ethers' default tip is
 * 1 gwei, far above Sepolia's base fee, and an FHEVM deploy takes 10-35M gas: the default asks the
 * wallet to cover ~0.035 ETH per contract up front.
 */
function feeOverrides(): { maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint } {
  const gwei = Number(process.env.SEPOLIA_GAS_PRICE_GWEI);
  if (!(gwei > 0)) return {};
  const wei = BigInt(Math.round(gwei * 1e9));
  return { maxFeePerGas: wei, maxPriorityFeePerGas: wei };
}

async function deployOne(name: ContractName, deployer: HardhatEthersSigner, contracts: Record<string, DeploymentRecord>): Promise<DeploymentRecord> {
  const args = constructorArgs(name, deployer, contracts);
  const factory = await ethers.getContractFactory(name, deployer);
  const contract = await factory.deploy(...args, feeOverrides());
  const tx = contract.deploymentTransaction();
  await contract.waitForDeployment();
  const receipt = tx ? await tx.wait() : null;
  const address = await contract.getAddress();
  console.log(`${name}: ${address}`);
  return {
    address,
    txHash: tx?.hash ?? "",
    blockNumber: receipt?.blockNumber ?? null,
    deployedAt: new Date().toISOString(),
    args: args.map((a) => (typeof a === "bigint" ? a.toString() : a)),
  };
}

async function main(): Promise<void> {
  const [deployer] = await ethers.getSigners();
  if (!deployer) throw new Error(`No deployer account for network "${network.name}". Set DEPLOYER_PRIVATE_KEY.`);

  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  const names = selected();
  console.log(`Deploying ${names.join(", ")} to ${network.name} (chain ${chainId}) from ${deployer.address}`);

  const previous = readDeployments(network.name);
  const contracts: Record<string, DeploymentRecord> = previous?.chainId === chainId ? { ...previous.contracts } : {};
  for (const name of names) {
    contracts[name] = await deployOne(name, deployer, contracts);
    // Written after each contract, so a later failure keeps the ones already deployed.
    const deployments: NetworkDeployments = { network: network.name, chainId, contracts };
    writeDeployments(deployments);
  }
  console.log(`Wrote deployments/${network.name}.json`);
  console.log(`Wrote ${await writeGeneratedModule()}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
