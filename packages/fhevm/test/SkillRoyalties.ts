import { FhevmType } from "@fhevm/hardhat-plugin";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { expect } from "chai";
import type { ContractTransactionResponse, TransactionReceipt } from "ethers";
import { ethers, fhevm } from "hardhat";

import { skillRefPreimage } from "../../shared/src/sealed-auction";
import { ROYALTY_DEFAULT_RATES, ROYALTY_JITTER, ROYALTY_MAX_BATCH, ROYALTY_TIERS } from "../../shared/src/skill-royalties";
import type { ConfidentialSkirmCredits, SkillAuction, SkillRoyalties } from "../types";

const UNIT = 10n ** 6n; // cSKIRM has 6 decimals
const FAUCET = 1_000n * UNIT;
const RATES: [bigint, bigint] = [ROYALTY_DEFAULT_RATES[0], ROYALTY_DEFAULT_RATES[1]];
const RANKED = 0;
const SEALED = 1;
const ref = (skillId: string, version = 1) => ethers.id(skillRefPreimage(skillId, version));
const REF_A = ref("skl_scout");
const REF_B = ref("skl_flank", 2);
let nextMatch = 0;
const freshKey = () => ethers.id(`mat_ranked_${++nextMatch}`);

/** Gas and HCU per call, printed after the suite (the numbers in the README come from here). */
const report = new Map<string, { gas: bigint; hcu: number; depth: number; n: number }>();

async function measure(label: string, tx: Promise<ContractTransactionResponse>): Promise<TransactionReceipt> {
  const receipt = (await (await tx).wait())!;
  const hcu = fhevm.computeTransactionHCU(receipt);
  const prev = report.get(label);
  const gas = receipt.gasUsed;
  if (!prev || gas > prev.gas) report.set(label, { gas, hcu: hcu.globalHCU, depth: hcu.maxHCUDepth, n: (prev?.n ?? 0) + 1 });
  else prev.n++;
  return receipt;
}

describe("SkillRoyalties", function () {
  let owner: HardhatEthersSigner;
  let server: HardhatEthersSigner;
  let writer: HardhatEthersSigner;
  let writer2: HardhatEthersSigner;
  let funder: HardhatEthersSigner;
  let eve: HardhatEthersSigner;
  let credits: ConfidentialSkirmCredits;
  let creditsAddress: string;
  let royalties: SkillRoyalties;
  let address: string;

  async function balanceOf(who: HardhatEthersSigner): Promise<bigint> {
    const handle = await credits.confidentialBalanceOf(who.address);
    if (handle === ethers.ZeroHash) return 0n;
    return fhevm.userDecryptEuint(FhevmType.euint64, handle, creditsAddress, who);
  }

  async function decrypt(handle: string, who: HardhatEthersSigner): Promise<bigint> {
    if (handle === ethers.ZeroHash) return 0n;
    return fhevm.userDecryptEuint(FhevmType.euint64, handle, address, who);
  }

  /** The writer's own accrued and claimed totals, decrypted with its own key. */
  async function mine(who: HardhatEthersSigner): Promise<{ accrued: bigint; claimed: bigint }> {
    const [a, c] = await royalties.royaltiesOf(who.address);
    return { accrued: await decrypt(a, who), claimed: await decrypt(c, who) };
  }

  /** Puts `amount` in the pool through fund() (the funder approves the contract first). */
  async function fund(amount: bigint, who = funder) {
    const until = (await time.latest()) + 7 * 24 * 3600;
    await (await credits.connect(who).setOperator(address, until)).wait();
    const enc = await fhevm.createEncryptedInput(address, who.address).add64(amount).encrypt();
    return measure("fund", royalties.connect(who).fund(enc.handles[0]!, enc.inputProof));
  }

  const item = (w: HardhatEthersSigner, skillRef = REF_A, tier = RANKED) => ({ writer: w.address, skillRef, tier });

  const accrue = (items: ReturnType<typeof item>[], key = freshKey()) =>
    measure(`accrue (${items.length} item${items.length > 1 ? "s" : ""})`, royalties.connect(server).accrue(key, items));

  /** The bounds an accrual of `tier` must land in. */
  const inRange = (v: bigint, tier: number, count = 1n) => {
    expect(v).to.be.gte(RATES[tier]! * count);
    expect(v).to.be.lt((RATES[tier]! + ROYALTY_JITTER) * count);
  };

  before(async function () {
    [owner, server, writer, writer2, funder, eve] = await ethers.getSigners();
  });

  beforeEach(async function () {
    if (!fhevm.isMock) {
      console.warn("SkillRoyalties tests need the FHEVM mock (hardhat network)");
      this.skip();
    }
    credits = await (await ethers.getContractFactory("ConfidentialSkirmCredits")).deploy(owner.address, FAUCET, 0n);
    creditsAddress = await credits.getAddress();
    royalties = await (await ethers.getContractFactory("SkillRoyalties")).deploy(creditsAddress, server.address, RATES);
    address = await royalties.getAddress();
    await (await credits.connect(funder).claimFaucet()).wait();
  });

  after(function () {
    if (report.size === 0) return;
    console.log("\n    SkillRoyalties gas / HCU (FHEVM mock, worst case seen):");
    for (const [label, r] of report) {
      console.log(`      ${label.padEnd(30)} gas ${r.gas.toString().padStart(9)}   HCU ${String(r.hcu).padStart(9)}   depth ${String(r.depth).padStart(8)}`);
    }
  });

  describe("deployment", function () {
    it("records the token, operator and public rates, and validates them", async function () {
      expect(await royalties.credits()).to.eq(creditsAddress);
      expect(await royalties.operator()).to.eq(server.address);
      expect(await royalties.ratesSealed()).to.eq(false);
      expect(await royalties.publicRates(0)).to.eq(RATES[0]);
      expect(await royalties.publicRates(1)).to.eq(RATES[1]);
      const f = await ethers.getContractFactory("SkillRoyalties");
      await expect(f.deploy(ethers.ZeroAddress, server.address, RATES)).to.be.revertedWithCustomError(royalties, "ZeroAddress");
      await expect(f.deploy(creditsAddress, ethers.ZeroAddress, RATES)).to.be.revertedWithCustomError(royalties, "ZeroAddress");
    });

    it("matches the shared constants", async function () {
      expect(Number(await royalties.TIERS())).to.eq(ROYALTY_TIERS.length);
      expect(await royalties.JITTER()).to.eq(ROYALTY_JITTER);
      expect(Number(await royalties.MAX_BATCH())).to.eq(ROYALTY_MAX_BATCH);
    });

    it("lets only the owner change the operator and the rates", async function () {
      await expect(royalties.connect(eve).setOperator(eve.address)).to.be.revertedWithCustomError(royalties, "OwnableUnauthorizedAccount");
      await expect(royalties.connect(eve).setRates([1n, 2n])).to.be.revertedWithCustomError(royalties, "OwnableUnauthorizedAccount");
      await expect(royalties.setOperator(ethers.ZeroAddress)).to.be.revertedWithCustomError(royalties, "ZeroAddress");
      await expect(royalties.setOperator(eve.address)).to.emit(royalties, "OperatorSet").withArgs(eve.address);
    });
  });

  describe("accrue and claim", function () {
    it("accrues a tiered encrypted amount and pays it out on claim", async function () {
      await fund(100n * UNIT);
      const key = freshKey();
      await expect(royalties.connect(server).accrue(key, [item(writer, REF_A, RANKED), item(writer, REF_B, SEALED)]))
        .to.emit(royalties, "Accrued")
        .withArgs(key, writer.address, REF_A, RANKED, (h: string) => h !== ethers.ZeroHash);
      expect(await royalties.matchAccrued(key)).to.eq(true);
      expect((await royalties.writerOf(writer.address)).accruals).to.eq(2n);

      const { accrued } = await mine(writer);
      expect(accrued).to.be.gte(RATES[0] + RATES[1]);
      expect(accrued).to.be.lt(RATES[0] + RATES[1] + 2n * ROYALTY_JITTER);
      // Per skill: each reference earned its own tier.
      inRange(await decrypt(await royalties.earnedOf(writer.address, REF_A), writer), RANKED);
      inRange(await decrypt(await royalties.earnedOf(writer.address, REF_B), writer), SEALED);

      const before = await balanceOf(writer);
      await expect(royalties.connect(writer).claim()).to.emit(royalties, "Claimed");
      await measure("claim", royalties.connect(writer).claim()); // the second one: see below
      expect((await balanceOf(writer)) - before).to.eq(accrued);
      const after = await mine(writer);
      expect(after.accrued).to.eq(0n);
      expect(after.claimed).to.eq(accrued);
      const w = await royalties.writerOf(writer.address);
      expect(w.claims).to.eq(2n);
      expect(w.lastClaimAt).to.be.gt(0n);
    });

    it("keeps writers apart and sums repeated wins", async function () {
      await fund(100n * UNIT);
      await accrue([item(writer), item(writer2, REF_B)]);
      await accrue([item(writer)]);
      inRange((await mine(writer)).accrued, RANKED, 2n);
      inRange((await mine(writer2)).accrued, RANKED);
      inRange(await decrypt(await royalties.earnedOf(writer.address, REF_A), writer), RANKED, 2n);
    });

    it("moves nothing on a double claim", async function () {
      await fund(100n * UNIT);
      await accrue([item(writer)]);
      await (await royalties.connect(writer).claim()).wait();
      const paid = await balanceOf(writer);
      const first = await mine(writer);

      await (await royalties.connect(writer).claim()).wait();
      expect(await balanceOf(writer)).to.eq(paid);
      expect(await mine(writer)).to.deep.eq(first);
      const [, sentHandle] = (await royalties.queryFilter(royalties.filters.Claimed(writer.address))).at(-1)!.args.slice(1) as [bigint, string];
      expect(await decrypt(sentHandle, writer)).to.eq(0n);
    });

    it("refuses a claim from an address that never accrued", async function () {
      await expect(royalties.connect(eve).claim()).to.be.revertedWithCustomError(royalties, "NothingToClaim").withArgs(eve.address);
    });

    it("pays a new accrual after a claim", async function () {
      await fund(100n * UNIT);
      await accrue([item(writer)]);
      await (await royalties.connect(writer).claim()).wait();
      await accrue([item(writer, REF_B, SEALED)]);
      const { accrued, claimed } = await mine(writer);
      inRange(accrued, SEALED);
      inRange(claimed, RANKED);
      await (await royalties.connect(writer).claim()).wait();
      expect((await mine(writer)).claimed).to.eq(claimed + accrued);
    });
  });

  describe("pool", function () {
    it("grants 0 from an empty pool, without reverting", async function () {
      await accrue([item(writer)]);
      expect((await royalties.writerOf(writer.address)).accruals).to.eq(1n);
      expect((await mine(writer)).accrued).to.eq(0n);
      await (await royalties.connect(writer).claim()).wait();
      expect(await balanceOf(writer)).to.eq(0n);
    });

    it("grants only what the pool covers: a short pool moves 0 for the accrual it cannot pay", async function () {
      // Room for one sealed-tier accrual, not two.
      await fund(RATES[SEALED] + ROYALTY_JITTER);
      await accrue([item(writer, REF_A, SEALED), item(writer2, REF_B, SEALED)]);
      inRange((await mine(writer)).accrued, SEALED);
      expect((await mine(writer2)).accrued).to.eq(0n);
      // The first accrual still claims in full: what is owed is never paid out to another.
      const before = await balanceOf(writer);
      await (await royalties.connect(writer).claim()).wait();
      inRange((await balanceOf(writer)) - before, SEALED);
    });

    it("never owes more than it holds: a funded top-up pays the next win, not a past one", async function () {
      await accrue([item(writer)]);
      await fund(10n * UNIT);
      expect((await mine(writer)).accrued).to.eq(0n);
      await accrue([item(writer)]);
      inRange((await mine(writer)).accrued, RANKED);
    });

    it("counts a plain transfer to the contract (e.g. SkillAuction's treasury fee) as pool", async function () {
      const enc = await fhevm.createEncryptedInput(creditsAddress, funder.address).add64(5n * UNIT).encrypt();
      await (await credits.connect(funder)["confidentialTransfer(address,bytes32,bytes)"](address, enc.handles[0]!, enc.inputProof)).wait();
      await accrue([item(writer)]);
      inRange((await mine(writer)).accrued, RANKED);
    });

    it("is topped up by SkillAuction's fee when the auction's treasury points here", async function () {
      const auction: SkillAuction = await (await ethers.getContractFactory("SkillAuction")).deploy(creditsAddress, address, 1000);
      const auctionAddress = await auction.getAddress();
      const until = (await time.latest()) + 7 * 24 * 3600;
      await (await credits.connect(funder).setOperator(auctionAddress, until)).wait();
      const end = BigInt(await time.latest()) + 3600n;
      await (await auction.connect(writer2).createAuction(REF_B, end, 0n)).wait();
      const bid = await fhevm.createEncryptedInput(auctionAddress, funder.address).add64(50n * UNIT).encrypt();
      await (await auction.connect(funder).bid(1n, bid.handles[0]!, bid.inputProof)).wait();
      await time.increase(3600);
      await (await auction.close(1n)).wait();
      const res = await fhevm.publicDecrypt([...(await auction.revealHandles(1n))]);
      await (await auction.finalize(1n, res.abiEncodedClearValues, res.decryptionProof)).wait();
      // Lone bidder at reserve 0 pays 0: nothing to fee. Bid again with a reserve so a fee lands.
      const end2 = BigInt(await time.latest()) + 3600n;
      await (await auction.connect(writer2).createAuction(REF_A, end2, 20n * UNIT)).wait();
      const bid2 = await fhevm.createEncryptedInput(auctionAddress, funder.address).add64(30n * UNIT).encrypt();
      await (await auction.connect(funder).bid(2n, bid2.handles[0]!, bid2.inputProof)).wait();
      await time.increase(3600);
      await (await auction.close(2n)).wait();
      const res2 = await fhevm.publicDecrypt([...(await auction.revealHandles(2n))]);
      await (await auction.finalize(2n, res2.abiEncodedClearValues, res2.decryptionProof)).wait();
      // 10% of the 20 cSKIRM price = 2 cSKIRM in the pool: one ranked accrual (1 cSKIRM + bonus) fits.
      await accrue([item(writer)]);
      inRange((await mine(writer)).accrued, RANKED);
    });
  });

  describe("access", function () {
    it("lets only the operator accrue", async function () {
      await expect(royalties.connect(eve).accrue(freshKey(), [item(writer)]))
        .to.be.revertedWithCustomError(royalties, "NotOperator")
        .withArgs(eve.address);
      await expect(royalties.connect(writer).accrue(freshKey(), [item(writer)])).to.be.revertedWithCustomError(royalties, "NotOperator");
    });

    it("accrues each match once and validates the batch", async function () {
      const key = freshKey();
      await accrue([item(writer)], key);
      await expect(royalties.connect(server).accrue(key, [item(writer)])).to.be.revertedWithCustomError(royalties, "AlreadyAccrued");
      await expect(royalties.connect(server).accrue(ethers.ZeroHash, [item(writer)])).to.be.revertedWithCustomError(royalties, "InvalidMatchKey");
      await expect(royalties.connect(server).accrue(freshKey(), [])).to.be.revertedWithCustomError(royalties, "EmptyBatch");
      const tooMany = Array.from({ length: ROYALTY_MAX_BATCH + 1 }, () => item(writer));
      await expect(royalties.connect(server).accrue(freshKey(), tooMany)).to.be.revertedWithCustomError(royalties, "BatchTooLarge");
      await expect(royalties.connect(server).accrue(freshKey(), [item(writer, REF_A, 2)])).to.be.revertedWithCustomError(royalties, "InvalidTier");
      await expect(royalties.connect(server).accrue(freshKey(), [{ writer: ethers.ZeroAddress, skillRef: REF_A, tier: 0 }])).to.be.revertedWithCustomError(
        royalties,
        "ZeroAddress",
      );
    });

    it("lets a stranger decrypt none of a writer's amounts", async function () {
      await fund(100n * UNIT);
      await accrue([item(writer)]);
      await (await royalties.connect(writer).claim()).wait();
      await accrue([item(writer)]);
      const [a, c] = await royalties.royaltiesOf(writer.address);
      const earned = await royalties.earnedOf(writer.address, REF_A);
      for (const h of [a, c, earned]) {
        await expect(fhevm.userDecryptEuint(FhevmType.euint64, h, address, eve)).to.be.rejected;
        // Not the operator that recorded it either, nor the owner.
        await expect(fhevm.userDecryptEuint(FhevmType.euint64, h, address, server)).to.be.rejected;
        await expect(fhevm.userDecryptEuint(FhevmType.euint64, h, address, owner)).to.be.rejected;
      }
      // Nor the other writer.
      await expect(fhevm.userDecryptEuint(FhevmType.euint64, a, address, writer2)).to.be.rejected;
    });

    it("lets the owner seal the rates (then even the rate is private)", async function () {
      const enc = await fhevm.createEncryptedInput(address, owner.address).add64(3n * UNIT).add64(7n * UNIT).encrypt();
      await expect(royalties.connect(eve).setSealedRates([enc.handles[0]!, enc.handles[1]!], enc.inputProof)).to.be.revertedWithCustomError(
        royalties,
        "OwnableUnauthorizedAccount",
      );
      await measure("setSealedRates", royalties.setSealedRates([enc.handles[0]!, enc.handles[1]!], enc.inputProof));
      expect(await royalties.ratesSealed()).to.eq(true);
      expect(await royalties.publicRates(0)).to.eq(0n);
      expect(await decrypt(await royalties.rateHandle(SEALED), owner)).to.eq(7n * UNIT);
      await expect(fhevm.userDecryptEuint(FhevmType.euint64, await royalties.rateHandle(SEALED), address, eve)).to.be.rejected;

      await fund(100n * UNIT);
      await accrue([item(writer, REF_A, SEALED)]);
      const v = (await mine(writer)).accrued;
      expect(v).to.be.gte(7n * UNIT);
      expect(v).to.be.lt(7n * UNIT + ROYALTY_JITTER);
    });
  });

  describe("cost", function () {
    it("fits a full batch under the per-transaction HCU limits", async function () {
      await fund(1_000n * UNIT);
      const items = Array.from({ length: ROYALTY_MAX_BATCH }, (_, i) => item(i % 2 ? writer : writer2, ref(`skl_${i}`), i % 2));
      const receipt = await accrue(items);
      const hcu = fhevm.computeTransactionHCU(receipt);
      expect(hcu.globalHCU).to.be.lt(20_000_000);
      expect(hcu.maxHCUDepth).to.be.lt(5_000_000);
    });
  });
});
