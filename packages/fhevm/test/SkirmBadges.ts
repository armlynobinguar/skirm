import { FhevmType } from "@fhevm/hardhat-plugin";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { expect } from "chai";
import type { ContractTransactionResponse, TransactionReceipt } from "ethers";
import { ethers, fhevm } from "hardhat";

import { badgeIdPreimage } from "../../shared/src/zama-badges";
import type { SkirmBadges } from "../types";

const FIRST_WIN = ethers.id(badgeIdPreimage("first_win"));
const STREAK_7 = ethers.id(badgeIdPreimage("streak_7"));

/** Gas and HCU per call, printed after the suite (the numbers in the README come from here). */
const report = new Map<string, { gas: bigint; hcu: number; depth: number }>();

async function measure(label: string, tx: Promise<ContractTransactionResponse>): Promise<TransactionReceipt> {
  const receipt = (await (await tx).wait())!;
  const hcu = fhevm.computeTransactionHCU(receipt);
  const prev = report.get(label);
  if (!prev || receipt.gasUsed > prev.gas) report.set(label, { gas: receipt.gasUsed, hcu: hcu.globalHCU, depth: hcu.maxHCUDepth });
  return receipt;
}

describe("SkirmBadges", function () {
  let owner: HardhatEthersSigner;
  let operator: HardhatEthersSigner;
  let alice: HardhatEthersSigner;
  let bob: HardhatEthersSigner;
  let eve: HardhatEthersSigner;
  let badges: SkirmBadges;
  let address: string;

  /** An encrypted stat made for the contract by `sender` (the operator, unless a test says otherwise). */
  const encStat = async (value: number, sender = operator) => fhevm.createEncryptedInput(address, sender.address).add32(value).encrypt();

  async function mint(player = alice, badgeId = FIRST_WIN, stat = 7) {
    const enc = await encStat(stat);
    return measure("mint", badges.connect(operator).mint(player.address, badgeId, enc.handles[0]!, enc.inputProof));
  }

  const decryptAs = async (who: HardhatEthersSigner, player = alice, badgeId = FIRST_WIN) =>
    fhevm.userDecryptEuint(FhevmType.euint32, await badges.statHandle(player.address, badgeId), address, who);

  before(async function () {
    [owner, operator, alice, bob, eve] = await ethers.getSigners();
  });

  beforeEach(async function () {
    if (!fhevm.isMock) {
      console.warn("SkirmBadges tests need the FHEVM mock (hardhat network)");
      this.skip();
    }
    badges = await (await ethers.getContractFactory("SkirmBadges")).deploy(operator.address);
    address = await badges.getAddress();
  });

  after(function () {
    if (report.size === 0) return;
    console.log("\n    SkirmBadges gas / HCU (FHEVM mock, worst case seen):");
    for (const [label, r] of report) {
      console.log(`      ${label.padEnd(20)} gas ${r.gas.toString().padStart(9)}   HCU ${String(r.hcu).padStart(9)}   depth ${String(r.depth).padStart(8)}`);
    }
  });

  describe("deployment and admin", function () {
    it("records the operator and refuses a zero one", async function () {
      expect(await badges.operator()).to.eq(operator.address);
      expect(await badges.name()).to.eq("skirm badges");
      const factory = await ethers.getContractFactory("SkirmBadges");
      await expect(factory.deploy(ethers.ZeroAddress)).to.be.revertedWithCustomError(badges, "ZeroAddress");
    });

    it("lets only the owner change the operator", async function () {
      await expect(badges.connect(eve).setOperator(eve.address)).to.be.revertedWithCustomError(badges, "OwnableUnauthorizedAccount");
      await expect(badges.connect(owner).setOperator(bob.address)).to.emit(badges, "OperatorSet").withArgs(bob.address);
    });

    it("advertises ERC-721 and ERC-5192", async function () {
      expect(await badges.supportsInterface("0x80ac58cd")).to.eq(true); // ERC-721
      expect(await badges.supportsInterface("0xb45a3c0e")).to.eq(true); // ERC-5192
      expect(await badges.supportsInterface("0xffffffff")).to.eq(false);
    });
  });

  describe("mint", function () {
    it("makes 'alice earned first_win' public and keeps the stat sealed", async function () {
      expect(await badges.hasBadge(alice.address, FIRST_WIN)).to.eq(false);
      expect(await badges.statHandle(alice.address, FIRST_WIN)).to.eq(ethers.ZeroHash);
      const receipt = await mint();
      const at = BigInt((await ethers.provider.getBlock(receipt.blockNumber))!.timestamp);

      expect(await badges.hasBadge(alice.address, FIRST_WIN)).to.eq(true);
      expect(await badges.hasBadge(alice.address, STREAK_7)).to.eq(false);
      expect(await badges.hasBadge(bob.address, FIRST_WIN)).to.eq(false);
      const b = await badges.badgeOf(alice.address, FIRST_WIN);
      expect(b.tokenId).to.eq(1n);
      expect(b.mintedAt).to.eq(at);
      expect(b.viewer).to.eq(ethers.ZeroAddress);
      expect(await badges.ownerOf(1n)).to.eq(alice.address);
      expect(await badges.balanceOf(alice.address)).to.eq(1n);
      expect(await badges.badgeIdOf(1n)).to.eq(FIRST_WIN);
      expect(await badges.locked(1n)).to.eq(true);
      expect(await badges.totalMinted()).to.eq(1n);
      expect(await badges.statHandle(alice.address, FIRST_WIN)).to.not.eq(ethers.ZeroHash);
    });

    it("emits BadgeMinted with the stat handle and Locked", async function () {
      const enc = await encStat(7);
      const tx = badges.connect(operator).mint(alice.address, FIRST_WIN, enc.handles[0]!, enc.inputProof);
      await expect(tx).to.emit(badges, "Locked").withArgs(1n);
      const [ev] = await badges.queryFilter(badges.filters.BadgeMinted(alice.address, FIRST_WIN));
      expect(ev!.args.tokenId).to.eq(1n);
      expect(ev!.args.statHandle).to.eq(await badges.statHandle(alice.address, FIRST_WIN));
    });

    it("mints once per (player, badge); other badges and players are separate", async function () {
      await mint();
      const enc = await encStat(8);
      await expect(badges.connect(operator).mint(alice.address, FIRST_WIN, enc.handles[0]!, enc.inputProof))
        .to.be.revertedWithCustomError(badges, "AlreadyMinted")
        .withArgs(alice.address, FIRST_WIN);
      await mint(alice, STREAK_7, 9);
      await mint(bob, FIRST_WIN, 3);
      expect(await badges.balanceOf(alice.address)).to.eq(2n);
      expect((await badges.badgeOf(bob.address, FIRST_WIN)).tokenId).to.eq(3n);
      expect(await decryptAs(alice)).to.eq(7n);
    });

    it("reverts for anyone but the operator, the owner and the player included", async function () {
      for (const who of [owner, alice, eve]) {
        const enc = await encStat(7, who);
        await expect(badges.connect(who).mint(alice.address, FIRST_WIN, enc.handles[0]!, enc.inputProof))
          .to.be.revertedWithCustomError(badges, "NotOperator")
          .withArgs(who.address);
      }
    });

    it("refuses a zero player or badge id", async function () {
      const enc = await encStat(7);
      await expect(badges.connect(operator).mint(ethers.ZeroAddress, FIRST_WIN, enc.handles[0]!, enc.inputProof)).to.be.revertedWithCustomError(badges, "ZeroAddress");
      await expect(badges.connect(operator).mint(alice.address, ethers.ZeroHash, enc.handles[0]!, enc.inputProof)).to.be.revertedWithCustomError(badges, "InvalidBadgeId");
    });

    it("refuses an encrypted stat made for another sender", async function () {
      const enc = await encStat(7, eve);
      await expect(badges.connect(operator).mint(alice.address, FIRST_WIN, enc.handles[0]!, enc.inputProof)).to.be.reverted;
    });
  });

  describe("soulbound", function () {
    beforeEach(async function () {
      await mint();
    });

    it("cannot be transferred by any path", async function () {
      await expect(badges.connect(alice).transferFrom(alice.address, bob.address, 1n)).to.be.revertedWithCustomError(badges, "Soulbound");
      await expect(
        badges.connect(alice)["safeTransferFrom(address,address,uint256)"](alice.address, bob.address, 1n),
      ).to.be.revertedWithCustomError(badges, "Soulbound");
      await expect(
        badges.connect(alice)["safeTransferFrom(address,address,uint256,bytes)"](alice.address, bob.address, 1n, "0x"),
      ).to.be.revertedWithCustomError(badges, "Soulbound");
      expect(await badges.ownerOf(1n)).to.eq(alice.address);
    });

    it("cannot be approved for anyone to move", async function () {
      await expect(badges.connect(alice).approve(bob.address, 1n)).to.be.revertedWithCustomError(badges, "Soulbound");
      await expect(badges.connect(alice).setApprovalForAll(bob.address, true)).to.be.revertedWithCustomError(badges, "Soulbound");
      // The operator who minted it cannot move it either.
      await expect(badges.connect(operator).transferFrom(alice.address, operator.address, 1n)).to.be.revertedWithCustomError(badges, "Soulbound");
    });
  });

  describe("encrypted stat", function () {
    beforeEach(async function () {
      await mint(alice, FIRST_WIN, 42);
    });

    it("lets the holder decrypt it", async function () {
      expect(await decryptAs(alice)).to.eq(42n);
    });

    it("keeps it from a stranger, the operator that encrypted it, the owner and the public", async function () {
      await expect(decryptAs(eve)).to.be.rejected;
      await expect(decryptAs(operator)).to.be.rejected;
      await expect(decryptAs(owner)).to.be.rejected;
      await expect(fhevm.publicDecrypt([await badges.statHandle(alice.address, FIRST_WIN)])).to.be.rejected;
    });

    it("lets the holder grant one other address, once", async function () {
      await expect(decryptAs(bob)).to.be.rejected;
      await expect(measure("grantStatAccess", badges.connect(alice).grantStatAccess(FIRST_WIN, bob.address)))
        .to.not.be.rejected;
      expect(await decryptAs(bob)).to.eq(42n);
      expect(await decryptAs(alice)).to.eq(42n);
      expect((await badges.badgeOf(alice.address, FIRST_WIN)).viewer).to.eq(bob.address);
      await expect(decryptAs(eve)).to.be.rejected;
      await expect(badges.connect(alice).grantStatAccess(FIRST_WIN, eve.address))
        .to.be.revertedWithCustomError(badges, "ViewerAlreadyGranted")
        .withArgs(bob.address);
    });

    it("emits StatAccessGranted", async function () {
      await expect(badges.connect(alice).grantStatAccess(FIRST_WIN, bob.address))
        .to.emit(badges, "StatAccessGranted")
        .withArgs(alice.address, FIRST_WIN, bob.address);
    });

    it("refuses a grant from a non-holder or to a zero or self viewer", async function () {
      await expect(badges.connect(eve).grantStatAccess(FIRST_WIN, eve.address))
        .to.be.revertedWithCustomError(badges, "NoBadge")
        .withArgs(eve.address, FIRST_WIN);
      await expect(badges.connect(alice).grantStatAccess(STREAK_7, bob.address)).to.be.revertedWithCustomError(badges, "NoBadge");
      await expect(badges.connect(alice).grantStatAccess(FIRST_WIN, ethers.ZeroAddress)).to.be.revertedWithCustomError(badges, "InvalidViewer");
      await expect(badges.connect(alice).grantStatAccess(FIRST_WIN, alice.address)).to.be.revertedWithCustomError(badges, "InvalidViewer");
    });
  });

  describe("revoke", function () {
    beforeEach(async function () {
      await mint();
    });

    it("lets only the owner burn a badge, which can then be minted again", async function () {
      await expect(badges.connect(operator).revoke(alice.address, FIRST_WIN)).to.be.revertedWithCustomError(badges, "OwnableUnauthorizedAccount");
      await expect(badges.connect(alice).revoke(alice.address, FIRST_WIN)).to.be.revertedWithCustomError(badges, "OwnableUnauthorizedAccount");
      await expect(badges.connect(owner).revoke(alice.address, FIRST_WIN))
        .to.emit(badges, "BadgeRevoked")
        .withArgs(alice.address, FIRST_WIN, 1n);
      expect(await badges.hasBadge(alice.address, FIRST_WIN)).to.eq(false);
      expect(await badges.statHandle(alice.address, FIRST_WIN)).to.eq(ethers.ZeroHash);
      expect(await badges.balanceOf(alice.address)).to.eq(0n);
      await expect(badges.ownerOf(1n)).to.be.revertedWithCustomError(badges, "ERC721NonexistentToken");
      await expect(badges.locked(1n)).to.be.revertedWithCustomError(badges, "ERC721NonexistentToken");
      await expect(badges.connect(owner).revoke(alice.address, FIRST_WIN)).to.be.revertedWithCustomError(badges, "NoBadge");

      await mint(alice, FIRST_WIN, 11);
      expect((await badges.badgeOf(alice.address, FIRST_WIN)).tokenId).to.eq(2n);
      expect(await decryptAs(alice)).to.eq(11n);
    });
  });
});
