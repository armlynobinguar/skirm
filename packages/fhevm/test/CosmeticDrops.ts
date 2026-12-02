import { FhevmType } from "@fhevm/hardhat-plugin";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { expect } from "chai";
import type { ContractTransactionResponse, TransactionReceipt } from "ethers";
import { ethers, fhevm } from "hardhat";

import { DROP_ROLLS, DROP_THRESHOLDS, DROP_WEIGHTS, dropIdPreimage, dropRarityOf } from "../../shared/src/cosmetic-drops";
import type { CosmeticDrops } from "../types";

const Status = { None: 0n, Sealed: 1n, Opening: 2n, Claimed: 3n };
const DROP = ethers.id(dropIdPreimage("acc_player", 5));
const abi = ethers.AbiCoder.defaultAbiCoder();

/** Gas and HCU per call, printed after the suite (the numbers in the README come from here). */
const report = new Map<string, { gas: bigint; hcu: number; depth: number }>();

async function measure(label: string, tx: Promise<ContractTransactionResponse>): Promise<TransactionReceipt> {
  const receipt = (await (await tx).wait())!;
  const hcu = fhevm.computeTransactionHCU(receipt);
  const prev = report.get(label);
  if (!prev || receipt.gasUsed > prev.gas) report.set(label, { gas: receipt.gasUsed, hcu: hcu.globalHCU, depth: hcu.maxHCUDepth });
  return receipt;
}

describe("CosmeticDrops", function () {
  let owner: HardhatEthersSigner;
  let operator: HardhatEthersSigner;
  let player: HardhatEthersSigner;
  let eve: HardhatEthersSigner;
  let drops: CosmeticDrops;
  let address: string;

  const grant = (id = DROP, to: string = player.address) => measure("grant (draws the rarity)", drops.connect(operator).grant(id, to));
  const decryptAs = async (who: HardhatEthersSigner, id = DROP, which: "roll" | "rarity" = "rarity") =>
    fhevm.userDecryptEuint(FhevmType.euint8, which === "roll" ? await drops.rollHandle(id) : await drops.rarityHandle(id), address, who);

  async function finalize(id = DROP) {
    const res = await fhevm.publicDecrypt([...(await drops.claimHandles(id))]);
    await measure("finalizeClaim", drops.finalizeClaim(id, res.abiEncodedClearValues, res.decryptionProof));
    return res;
  }

  before(async function () {
    [owner, operator, player, eve] = await ethers.getSigners();
  });

  beforeEach(async function () {
    if (!fhevm.isMock) {
      console.warn("CosmeticDrops tests need the FHEVM mock (hardhat network)");
      this.skip();
    }
    drops = await (await ethers.getContractFactory("CosmeticDrops")).deploy(operator.address);
    address = await drops.getAddress();
  });

  after(function () {
    if (report.size === 0) return;
    console.log("\n    CosmeticDrops gas / HCU (FHEVM mock, worst case seen):");
    for (const [label, r] of report) {
      console.log(`      ${label.padEnd(34)} gas ${r.gas.toString().padStart(9)}   HCU ${String(r.hcu).padStart(9)}   depth ${String(r.depth).padStart(8)}`);
    }
  });

  describe("deployment, admin and the odds table", function () {
    it("records the operator, validates it, and lets only the owner change it", async function () {
      expect(await drops.operator()).to.eq(operator.address);
      const factory = await ethers.getContractFactory("CosmeticDrops");
      await expect(factory.deploy(ethers.ZeroAddress)).to.be.revertedWithCustomError(drops, "ZeroAddress");
      await expect(drops.connect(eve).setOperator(eve.address)).to.be.revertedWithCustomError(drops, "OwnableUnauthorizedAccount");
      await expect(drops.connect(owner).setOperator(eve.address)).to.emit(drops, "OperatorSet").withArgs(eve.address);
    });

    it("publishes the same odds and thresholds as the shared table", async function () {
      const [weights, rolls] = await drops.odds();
      expect(weights.map(Number)).to.deep.eq([...DROP_WEIGHTS]);
      expect(Number(rolls)).to.eq(DROP_ROLLS);
      expect([await drops.RARE_FROM(), await drops.EPIC_FROM(), await drops.LEGENDARY_FROM()].map(Number)).to.deep.eq([...DROP_THRESHOLDS]);
    });

    it("maps every roll in plaintext exactly as the shared mapping does", async function () {
      for (let r = 0; r < DROP_ROLLS; r++) expect(Number(await drops.rarityOf(r))).to.eq(dropRarityOf(r), `roll ${r}`);
    });
  });

  describe("grant", function () {
    it("draws a sealed roll and rarity for the player", async function () {
      expect(await drops.rarityHandle(DROP)).to.eq(ethers.ZeroHash);
      const receipt = await grant();
      const at = BigInt((await ethers.provider.getBlock(receipt.blockNumber))!.timestamp);
      const d = await drops.getDrop(DROP);
      expect(d.player).to.eq(player.address);
      expect(d.grantedAt).to.eq(at);
      expect(d.status).to.eq(Status.Sealed);
      expect(d.roll).to.eq(0n);
      expect(d.rarity).to.eq(0n);
      expect(await drops.dropsOf(player.address)).to.deep.eq([DROP]);
      const [ev] = await drops.queryFilter(drops.filters.Granted(DROP));
      expect(ev!.args.player).to.eq(player.address);
      expect(ev!.args.rarityHandle).to.eq(await drops.rarityHandle(DROP));
      expect(ev!.args.rollHandle).to.eq(await drops.rollHandle(DROP));
    });

    it("lets only the player decrypt it: not a stranger, the operator or the owner, and not publicly", async function () {
      await grant();
      const roll = await decryptAs(player, DROP, "roll");
      const rarity = await decryptAs(player);
      expect(Number(rarity)).to.eq(dropRarityOf(roll));
      await expect(decryptAs(eve)).to.be.rejected;
      await expect(decryptAs(operator)).to.be.rejected;
      await expect(decryptAs(owner)).to.be.rejected;
      await expect(decryptAs(eve, DROP, "roll")).to.be.rejected;
      await expect(fhevm.publicDecrypt([await drops.rarityHandle(DROP)])).to.be.rejected;
    });

    it("is operator-only and refuses a known id, a zero id and a zero player", async function () {
      await expect(drops.connect(player).grant(DROP, player.address)).to.be.revertedWithCustomError(drops, "NotOperator");
      await expect(drops.connect(owner).grant(DROP, player.address)).to.be.revertedWithCustomError(drops, "NotOperator");
      await grant();
      await expect(drops.connect(operator).grant(DROP, player.address)).to.be.revertedWithCustomError(drops, "AlreadyGranted");
      await expect(drops.connect(operator).grant(DROP, eve.address)).to.be.revertedWithCustomError(drops, "AlreadyGranted");
      await expect(drops.connect(operator).grant(ethers.ZeroHash, player.address)).to.be.revertedWithCustomError(drops, "InvalidDropId");
      await expect(drops.connect(operator).grant(ethers.id("x"), ethers.ZeroAddress)).to.be.revertedWithCustomError(drops, "ZeroAddress");
    });

    it("draws independently per drop and lists a player's drops in order", async function () {
      const ids = [5, 10, 15].map((n) => ethers.id(dropIdPreimage("acc_player", n)));
      for (const id of ids) await grant(id);
      expect(await drops.dropsOf(player.address)).to.deep.eq(ids);
      expect(new Set(await Promise.all(ids.map((id) => drops.rollHandle(id)))).size).to.eq(3);
      expect(await drops.dropsOf(eve.address)).to.deep.eq([]);
    });

    it("rolls roughly uniformly over many draws, with every rarity mapped under FHE as the table says", async function () {
      this.timeout(300_000);
      const N = 256;
      const counts = [0, 0, 0, 0];
      const rolls = new Set<number>();
      for (let i = 0; i < N; i++) {
        const id = ethers.id(dropIdPreimage("acc_many", i + 1));
        await (await drops.connect(operator).grant(id, player.address)).wait();
        const roll = Number(await fhevm.debugger.decryptEuint(FhevmType.euint8, await drops.rollHandle(id)));
        const rarity = Number(await fhevm.debugger.decryptEuint(FhevmType.euint8, await drops.rarityHandle(id)));
        expect(rarity).to.eq(dropRarityOf(roll), `roll ${roll}`);
        counts[rarity]!++;
        rolls.add(roll);
      }
      // Loose bounds (well over 4 standard deviations) around the published odds: a sanity check of
      // the mapping and the spread, not a statistical test of the coprocessor's generator.
      const expected = DROP_WEIGHTS.map((w) => (N * w) / DROP_ROLLS);
      counts.forEach((c, i) => {
        const p = DROP_WEIGHTS[i]! / DROP_ROLLS;
        const sd = Math.sqrt(N * p * (1 - p));
        expect(Math.abs(c - expected[i]!)).to.be.lessThan(4.5 * sd + 1, `rarity ${i}: ${c} of ${N}`);
      });
      expect(counts[0]).to.be.greaterThan(counts[1]!);
      expect(counts[1]).to.be.greaterThan(counts[3]!);
      // Many distinct rolls, not a handful repeated.
      expect(rolls.size).to.be.greaterThan(100);
      console.log(`      ${N} draws: Common ${counts[0]}, Rare ${counts[1]}, Epic ${counts[2]}, Legendary ${counts[3]} (expected ${expected.join(", ")})`);
    });
  });

  describe("claim and finalize", function () {
    it("opens the drop and stores the verified roll and rarity with the KMS proof", async function () {
      await grant();
      const roll = await decryptAs(player, DROP, "roll");
      const rarity = await decryptAs(player);
      await expect(drops.connect(player).claim(DROP)).to.emit(drops, "ClaimStarted");
      const [started] = await drops.queryFilter(drops.filters.ClaimStarted(DROP));
      expect(started!.args.handles).to.deep.eq([...(await drops.claimHandles(DROP))]);
      expect((await drops.getDrop(DROP)).status).to.eq(Status.Opening);

      const res = await fhevm.publicDecrypt([...(await drops.claimHandles(DROP))]);
      await expect(drops.connect(eve).finalizeClaim(DROP, res.abiEncodedClearValues, res.decryptionProof))
        .to.emit(drops, "Claimed")
        .withArgs(DROP, player.address, roll, rarity);
      const d = await drops.getDrop(DROP);
      expect(d.status).to.eq(Status.Claimed);
      expect(d.roll).to.eq(roll);
      expect(d.rarity).to.eq(rarity);
      expect(Number(d.rarity)).to.eq(Number(await drops.rarityOf(d.roll)));
      // Public now: anyone can decrypt it again.
      expect(await fhevm.publicDecryptEuint(FhevmType.euint8, await drops.rarityHandle(DROP))).to.eq(rarity);
    });

    it("measures a claim", async function () {
      await grant();
      await measure("claim", drops.connect(player).claim(DROP));
      await finalize();
    });

    it("lets only the player claim, and only a sealed drop", async function () {
      await expect(drops.connect(player).claim(DROP)).to.be.revertedWithCustomError(drops, "WrongStatus");
      await grant();
      await expect(drops.connect(eve).claim(DROP)).to.be.revertedWithCustomError(drops, "NotPlayer");
      await expect(drops.connect(operator).claim(DROP)).to.be.revertedWithCustomError(drops, "NotPlayer");
      await expect(drops.finalizeClaim(DROP, "0x", "0x")).to.be.revertedWithCustomError(drops, "WrongStatus");
    });

    it("reverts a double claim and a double finalize", async function () {
      await grant();
      await (await drops.connect(player).claim(DROP)).wait();
      await expect(drops.connect(player).claim(DROP)).to.be.revertedWithCustomError(drops, "WrongStatus");
      const res = await finalize();
      await expect(drops.connect(player).claim(DROP)).to.be.revertedWithCustomError(drops, "WrongStatus");
      await expect(drops.finalizeClaim(DROP, res.abiEncodedClearValues, res.decryptionProof)).to.be.revertedWithCustomError(drops, "WrongStatus");
    });

    it("rejects a forged rarity, a forged roll and a missing proof", async function () {
      await grant();
      await (await drops.connect(player).claim(DROP)).wait();
      const res = await fhevm.publicDecrypt([...(await drops.claimHandles(DROP))]);
      const [roll, rarity] = abi.decode(["uint256", "uint256"], res.abiEncodedClearValues).map((v) => BigInt(v));
      const forgedRarity = abi.encode(["uint256", "uint256"], [roll, (rarity! + 1n) % 4n]);
      const forgedRoll = abi.encode(["uint256", "uint256"], [(roll! + 1n) % 256n, rarity]);
      await expect(drops.finalizeClaim(DROP, forgedRarity, res.decryptionProof)).to.be.reverted;
      await expect(drops.finalizeClaim(DROP, forgedRoll, res.decryptionProof)).to.be.reverted;
      await expect(drops.finalizeClaim(DROP, res.abiEncodedClearValues, "0x")).to.be.reverted;
      expect((await drops.getDrop(DROP)).status).to.eq(Status.Opening);
    });

    it("keeps an unclaimed drop sealed while another one of the player's is opened", async function () {
      const other = ethers.id(dropIdPreimage("acc_player", 10));
      await grant();
      await grant(other);
      await (await drops.connect(player).claim(DROP)).wait();
      await finalize();
      await expect(fhevm.publicDecrypt([await drops.rarityHandle(other)])).to.be.rejected;
      expect((await drops.getDrop(other)).status).to.eq(Status.Sealed);
    });
  });
});
