// Selective disclosure: "show my rating / balance / bid to one address" without any contract change.
//
// The Zama ACL lets any account that already holds persistent access to a handle call
// `ACL.allow(handle, viewer)` itself (ACL.sol: the caller must be allowed on the handle). Every value a
// player can reveal (PrivateLadder rating, cSKIRM balance, SkillAuction escrowed bid) is stored with
// FHE.allow(value, player) and FHE.allowThis(value), so the player can add one viewer straight from
// their wallet, and the viewer can then user-decrypt it against the same contract. These tests pin that
// down on the mock so the web's "Share 🔒" flow rests on tested behaviour:
// - the holder can grant, the viewer can decrypt, a stranger can't, a non-holder can't grant;
// - a grant covers that one handle: the next value (after a match, a transfer, a raise) is a new
//   handle the viewer can't read;
// - a grant can't be taken back, and the viewer can pass it on (the web says so before sending).
import { FhevmType } from "@fhevm/hardhat-plugin";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { expect } from "chai";
import { Contract, type Signer } from "ethers";
import { ethers, fhevm } from "hardhat";

import type { ConfidentialSkirmCredits, PrivateLadder, SkillAuction } from "../types";

/** The mock's ACL (ZamaConfig.sol, local config). On Sepolia it is 0xf0Ffdc93b7E186bC2f8CB3dAA75D86d1930A433D. */
const LOCAL_ACL = "0x50157CFfD6bBFA2DECe204a89ec419c23ef5755D";
const ACL_ABI = [
  "function allow(bytes32 handle, address account)",
  "function persistAllowed(bytes32 handle, address account) view returns (bool)",
  "error SenderNotAllowed(address sender)",
];
const UNIT = 10n ** 6n;
const FAUCET = 1_000n * UNIT;

describe("Selective disclosure (ACL.allow from the holder's wallet)", function () {
  let owner: HardhatEthersSigner;
  let server: HardhatEthersSigner;
  let alice: HardhatEthersSigner;
  let bob: HardhatEthersSigner;
  let carol: HardhatEthersSigner;
  let eve: HardhatEthersSigner;
  let acl: Contract;

  /** Whether `who` can user-decrypt `handle` against `contract` (the relayer's ACL checks, on the mock). */
  async function canRead(type: FhevmType.euint16 | FhevmType.euint64, handle: string, contract: string, who: Signer) {
    try {
      return { ok: true as const, value: await fhevm.userDecryptEuint(type, handle, contract, who) };
    } catch {
      return { ok: false as const };
    }
  }

  before(async function () {
    [owner, server, alice, bob, carol, eve] = await ethers.getSigners();
  });

  beforeEach(function () {
    if (!fhevm.isMock) {
      console.warn("Selective disclosure tests need the FHEVM mock (hardhat network)");
      this.skip();
    }
    acl = new Contract(LOCAL_ACL, ACL_ABI, ethers.provider);
  });

  describe("PrivateLadder rating", function () {
    let ladder: PrivateLadder;
    let address: string;

    beforeEach(async function () {
      ladder = await (await ethers.getContractFactory("PrivateLadder")).deploy(ethers.ZeroAddress, server.address, 200);
      address = await ladder.getAddress();
      await (await ladder.connect(alice).register()).wait();
      await (await ladder.connect(carol).register()).wait();
    });

    it("the holder grants one viewer, who can decrypt it; a stranger still can't", async function () {
      const handle = await ladder.ratingOf(alice.address);
      const mine = await fhevm.userDecryptEuint(FhevmType.euint16, handle, address, alice);

      expect((await canRead(FhevmType.euint16, handle, address, bob)).ok).to.eq(false);
      await (await acl.connect(alice).getFunction("allow")(handle, bob.address)).wait();
      expect(await acl.persistAllowed(handle, bob.address)).to.eq(true);

      const seen = await canRead(FhevmType.euint16, handle, address, bob);
      expect(seen).to.deep.eq({ ok: true, value: mine });
      expect((await canRead(FhevmType.euint16, handle, address, eve)).ok).to.eq(false);
    });

    it("a non-holder can't grant anyone (not even itself)", async function () {
      const handle = await ladder.ratingOf(alice.address);
      await expect(acl.connect(eve).getFunction("allow")(handle, eve.address)).to.be.revertedWithCustomError(acl, "SenderNotAllowed");
      // Another player's rating is just as off limits.
      await expect(acl.connect(carol).getFunction("allow")(handle, carol.address)).to.be.revertedWithCustomError(acl, "SenderNotAllowed");
    });

    it("covers that value only: after a match the new rating is a new handle the viewer can't read", async function () {
      const before = await ladder.ratingOf(alice.address);
      await (await acl.connect(alice).getFunction("allow")(before, bob.address)).wait();
      await (await ladder.connect(server).report(ethers.id("mat_ranked_disclosure"), alice.address, carol.address, 0)).wait();

      const after = await ladder.ratingOf(alice.address);
      expect(after).to.not.eq(before);
      expect((await canRead(FhevmType.euint16, after, address, bob)).ok).to.eq(false);
      // The old value stays readable for good: a grant can't be taken back.
      expect((await canRead(FhevmType.euint16, before, address, bob)).ok).to.eq(true);
    });

    it("the viewer can pass it on (why the web warns before sending)", async function () {
      const handle = await ladder.ratingOf(alice.address);
      await (await acl.connect(alice).getFunction("allow")(handle, bob.address)).wait();
      await (await acl.connect(bob).getFunction("allow")(handle, eve.address)).wait();
      expect((await canRead(FhevmType.euint16, handle, address, eve)).ok).to.eq(true);
    });
  });

  describe("cSKIRM balance", function () {
    let credits: ConfidentialSkirmCredits;
    let address: string;

    beforeEach(async function () {
      credits = await (await ethers.getContractFactory("ConfidentialSkirmCredits")).deploy(owner.address, FAUCET, 0n);
      address = await credits.getAddress();
      await (await credits.connect(alice).claimFaucet()).wait();
    });

    it("the holder grants one viewer; the next balance is a new handle", async function () {
      const handle = await credits.confidentialBalanceOf(alice.address);
      await expect(acl.connect(eve).getFunction("allow")(handle, eve.address)).to.be.revertedWithCustomError(acl, "SenderNotAllowed");

      await (await acl.connect(alice).getFunction("allow")(handle, bob.address)).wait();
      expect(await canRead(FhevmType.euint64, handle, address, bob)).to.deep.eq({ ok: true, value: FAUCET });
      // A brand-new wallet as the stranger: the mock derives handles deterministically, so a fresh faucet
      // balance has the same handle in every deployment, and a signer that claimed the faucet in another
      // test file (SealedTournament's players include carol) already holds access to it.
      const stranger = ethers.Wallet.createRandom().connect(ethers.provider);
      expect((await canRead(FhevmType.euint64, handle, address, stranger)).ok).to.eq(false);

      // A transfer writes a new balance handle; the grant does not follow it.
      const enc = await fhevm.createEncryptedInput(address, alice.address).add64(10n * UNIT).encrypt();
      await (
        await credits.connect(alice)["confidentialTransfer(address,bytes32,bytes)"](carol.address, enc.handles[0]!, enc.inputProof)
      ).wait();
      const next = await credits.confidentialBalanceOf(alice.address);
      expect(next).to.not.eq(handle);
      expect((await canRead(FhevmType.euint64, next, address, bob)).ok).to.eq(false);
    });
  });

  describe("SkillAuction escrowed bid", function () {
    let credits: ConfidentialSkirmCredits;
    let auction: SkillAuction;
    let address: string;
    let id: bigint;

    beforeEach(async function () {
      credits = await (await ethers.getContractFactory("ConfidentialSkirmCredits")).deploy(owner.address, FAUCET, 0n);
      auction = await (await ethers.getContractFactory("SkillAuction")).deploy(await credits.getAddress(), owner.address, 250);
      address = await auction.getAddress();
      await (await credits.connect(alice).claimFaucet()).wait();
      await (await credits.connect(alice).setOperator(address, (await time.latest()) + 86_400)).wait();
      id = await auction.nextAuctionId();
      const end = BigInt(await time.latest()) + 3_600n;
      await (await auction.connect(owner).createAuction(ethers.id("skirm-skill:skl_x:1"), end, 0n)).wait();
      const enc = await fhevm.createEncryptedInput(address, alice.address).add64(25n * UNIT).encrypt();
      await (await auction.connect(alice).bid(id, enc.handles[0]!, enc.inputProof)).wait();
    });

    it("the bidder grants one viewer; a stranger and a non-holder can't read or grant", async function () {
      const handle = await auction.bidOf(id, alice.address);
      await expect(acl.connect(eve).getFunction("allow")(handle, eve.address)).to.be.revertedWithCustomError(acl, "SenderNotAllowed");

      await (await acl.connect(alice).getFunction("allow")(handle, bob.address)).wait();
      expect(await canRead(FhevmType.euint64, handle, address, bob)).to.deep.eq({ ok: true, value: 25n * UNIT });
      expect((await canRead(FhevmType.euint64, handle, address, eve)).ok).to.eq(false);
    });
  });
});
