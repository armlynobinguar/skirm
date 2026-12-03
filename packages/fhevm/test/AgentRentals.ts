import { FhevmType } from "@fhevm/hardhat-plugin";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { expect } from "chai";
import type { ContractTransactionResponse, TransactionReceipt } from "ethers";
import { ethers, fhevm } from "hardhat";

import { agentRefPreimage, rentalSettlement } from "../../shared/src/sealed-rental";
import type { AgentRentals, ConfidentialSkirmCredits } from "../types";

const UNIT = 10n ** 6n; // cSKIRM has 6 decimals
const FAUCET = 1_000n * UNIT;
const AGENT_REF = ethers.id(agentRefPreimage("agt_rental"));
const PassStatus = { None: 0n, Pending: 1n, Granted: 2n, Refused: 3n };

/** Gas and HCU per call, printed after the suite (the numbers in the README come from here). */
const report = new Map<string, { gas: bigint; hcu: number; depth: number }>();

async function measure(label: string, tx: Promise<ContractTransactionResponse>): Promise<TransactionReceipt> {
  const receipt = (await (await tx).wait())!;
  const hcu = fhevm.computeTransactionHCU(receipt);
  const prev = report.get(label);
  if (!prev || receipt.gasUsed > prev.gas) report.set(label, { gas: receipt.gasUsed, hcu: hcu.globalHCU, depth: hcu.maxHCUDepth });
  return receipt;
}

describe("AgentRentals", function () {
  let deployer: HardhatEthersSigner;
  let owner: HardhatEthersSigner;
  let renter: HardhatEthersSigner;
  let eve: HardhatEthersSigner;
  let treasury: HardhatEthersSigner;
  let credits: ConfidentialSkirmCredits;
  let creditsAddress: string;
  let rentals: AgentRentals;
  let address: string;

  async function balanceOf(who: HardhatEthersSigner): Promise<bigint> {
    const handle = await credits.confidentialBalanceOf(who.address);
    if (handle === ethers.ZeroHash) return 0n;
    return fhevm.userDecryptEuint(FhevmType.euint64, handle, creditsAddress, who);
  }

  async function deploy(treasuryAddress: string, feeBps: number) {
    rentals = await (await ethers.getContractFactory("AgentRentals")).deploy(creditsAddress, treasuryAddress, feeBps);
    address = await rentals.getAddress();
    const until = (await time.latest()) + 7 * 24 * 3600;
    await (await credits.connect(renter).setOperator(address, until)).wait();
  }

  async function post(price: bigint, from = owner): Promise<bigint> {
    const id = await rentals.nextOfferId();
    const enc = await fhevm.createEncryptedInput(address, from.address).add64(price).encrypt();
    await measure("postOffer", rentals.connect(from).postOffer(AGENT_REF, enc.handles[0]!, enc.inputProof));
    return id;
  }

  async function rent(offerId: bigint, amount: bigint, from = renter): Promise<bigint> {
    const id = await rentals.nextPassId();
    const enc = await fhevm.createEncryptedInput(address, from.address).add64(amount).encrypt();
    await measure("rent", rentals.connect(from).rent(offerId, enc.handles[0]!, enc.inputProof));
    return id;
  }

  /** Public-decrypts the pass's flag and submits it with its KMS proof, as the renter's tab does. */
  async function confirm(passId: bigint) {
    const res = await fhevm.publicDecrypt([await rentals.okHandle(passId)]);
    return rentals.confirm(passId, res.abiEncodedClearValues, res.decryptionProof);
  }

  before(async function () {
    [deployer, owner, renter, eve, treasury] = await ethers.getSigners();
  });

  beforeEach(async function () {
    if (!fhevm.isMock) {
      console.warn("AgentRentals tests need the FHEVM mock (hardhat network)");
      this.skip();
    }
    credits = await (await ethers.getContractFactory("ConfidentialSkirmCredits")).deploy(deployer.address, FAUCET, 0n);
    creditsAddress = await credits.getAddress();
    await (await credits.connect(renter).claimFaucet()).wait();
    await deploy(ethers.ZeroAddress, 0);
  });

  after(function () {
    if (report.size === 0) return;
    console.log("\n    AgentRentals gas / HCU (FHEVM mock, worst case seen):");
    for (const [label, r] of report) {
      console.log(`      ${label.padEnd(20)} gas ${r.gas.toString().padStart(9)}   HCU ${String(r.hcu).padStart(9)}   depth ${String(r.depth).padStart(8)}`);
    }
  });

  describe("deployment", function () {
    it("records the token and fee terms (default no fee) and validates them", async function () {
      expect(await rentals.credits()).to.eq(creditsAddress);
      expect(await rentals.treasury()).to.eq(ethers.ZeroAddress);
      expect(await rentals.feeBps()).to.eq(0n);
      const factory = await ethers.getContractFactory("AgentRentals");
      await expect(factory.deploy(ethers.ZeroAddress, ethers.ZeroAddress, 0)).to.be.revertedWithCustomError(rentals, "ZeroAddress");
      await expect(factory.deploy(creditsAddress, treasury.address, 1001)).to.be.revertedWithCustomError(rentals, "InvalidFee");
    });

    it("lets only the owner change the fee", async function () {
      await expect(rentals.connect(eve).setFee(eve.address, 0)).to.be.revertedWithCustomError(rentals, "OwnableUnauthorizedAccount");
      await expect(rentals.setFee(treasury.address, 100)).to.emit(rentals, "FeeSet").withArgs(treasury.address, 100);
      await expect(rentals.setFee(treasury.address, 1001)).to.be.revertedWithCustomError(rentals, "InvalidFee");
    });
  });

  describe("offers", function () {
    it("posts an offer whose price only the owner can read", async function () {
      const enc = await fhevm.createEncryptedInput(address, owner.address).add64(25n * UNIT).encrypt();
      await expect(rentals.connect(owner).postOffer(AGENT_REF, enc.handles[0]!, enc.inputProof))
        .to.emit(rentals, "OfferPosted")
        .withArgs(1n, owner.address, AGENT_REF, (h: string) => h !== ethers.ZeroHash);
      const o = await rentals.getOffer(1n);
      expect(o.owner).to.eq(owner.address);
      expect(o.agentRef).to.eq(AGENT_REF);
      expect(o.active).to.eq(true);
      expect(o.rentals).to.eq(0n);
      const handle = await rentals.priceHandle(1n);
      expect(await fhevm.userDecryptEuint(FhevmType.euint64, handle, address, owner)).to.eq(25n * UNIT);
      // Nobody else holds ACL access to the price, nor can it be publicly decrypted.
      await expect(fhevm.userDecryptEuint(FhevmType.euint64, handle, address, renter)).to.be.rejected;
      await expect(fhevm.publicDecrypt([handle])).to.be.rejected;
    });

    it("refuses an empty agent reference", async function () {
      const enc = await fhevm.createEncryptedInput(address, owner.address).add64(UNIT).encrypt();
      await expect(rentals.connect(owner).postOffer(ethers.ZeroHash, enc.handles[0]!, enc.inputProof)).to.be.revertedWithCustomError(
        rentals,
        "InvalidAgentRef",
      );
    });

    it("lets only the offer's owner withdraw it, once", async function () {
      const id = await post(10n * UNIT);
      await expect(rentals.connect(eve).withdrawOffer(id)).to.be.revertedWithCustomError(rentals, "NotOfferOwner").withArgs(eve.address);
      await expect(rentals.connect(owner).withdrawOffer(id)).to.emit(rentals, "OfferWithdrawn").withArgs(id, owner.address);
      expect((await rentals.getOffer(id)).active).to.eq(false);
      await expect(rentals.connect(owner).withdrawOffer(id)).to.be.revertedWithCustomError(rentals, "OfferNotActive");
      await expect(rentals.connect(owner).withdrawOffer(99n)).to.be.revertedWithCustomError(rentals, "UnknownOffer");
    });
  });

  describe("renting", function () {
    it("exact pay: the owner gets the price, the renter a pass and nothing back", async function () {
      const id = await post(40n * UNIT);
      const passId = await rent(id, 40n * UNIT);
      const p = await rentals.getPass(passId);
      expect(p.renter).to.eq(renter.address);
      expect(p.offerId).to.eq(id);
      expect(p.status).to.eq(PassStatus.Pending);
      await expect(confirm(passId)).to.emit(rentals, "Rented").withArgs(passId, id, renter.address);
      expect((await rentals.getPass(passId)).status).to.eq(PassStatus.Granted);
      expect((await rentals.getOffer(id)).rentals).to.eq(1n);
      expect(await balanceOf(owner)).to.eq(40n * UNIT);
      expect(await balanceOf(renter)).to.eq(FAUCET - 40n * UNIT);
      // The contract keeps nothing.
      expect(await balanceOf(renter)).to.eq(FAUCET - (await balanceOf(owner)));
    });

    it("overpay: the change is refunded, the owner still gets only the price", async function () {
      const id = await post(30n * UNIT);
      const passId = await rent(id, 75n * UNIT);
      await expect(confirm(passId)).to.emit(rentals, "Rented");
      expect(await balanceOf(owner)).to.eq(30n * UNIT);
      expect(await balanceOf(renter)).to.eq(FAUCET - 30n * UNIT);
      // Only the renter can read what it sent.
      const paid = await rentals.paidHandle(passId);
      expect(await fhevm.userDecryptEuint(FhevmType.euint64, paid, address, renter)).to.eq(75n * UNIT);
      await expect(fhevm.userDecryptEuint(FhevmType.euint64, paid, address, owner)).to.be.rejected;
    });

    it("underpay: everything comes back and no pass is granted", async function () {
      const id = await post(50n * UNIT);
      const passId = await rent(id, 49n * UNIT);
      await expect(confirm(passId)).to.emit(rentals, "RentRefused").withArgs(passId, id, renter.address).and.not.to.emit(rentals, "Rented");
      expect((await rentals.getPass(passId)).status).to.eq(PassStatus.Refused);
      expect((await rentals.getOffer(id)).rentals).to.eq(0n);
      expect(await balanceOf(owner)).to.eq(0n);
      expect(await balanceOf(renter)).to.eq(FAUCET);
    });

    it("an unfunded payment moves 0 and is refused like a short one", async function () {
      const id = await post(5n * UNIT);
      const until = (await time.latest()) + 3600;
      await (await credits.connect(eve).setOperator(address, until)).wait();
      const passId = await rent(id, 5n * UNIT, eve);
      await expect(confirm(passId)).to.emit(rentals, "RentRefused");
      expect(await balanceOf(owner)).to.eq(0n);
    });

    it("a withdrawn offer cannot be rented", async function () {
      const id = await post(10n * UNIT);
      await (await rentals.connect(owner).withdrawOffer(id)).wait();
      const enc = await fhevm.createEncryptedInput(address, renter.address).add64(10n * UNIT).encrypt();
      await expect(rentals.connect(renter).rent(id, enc.handles[0]!, enc.inputProof)).to.be.revertedWithCustomError(rentals, "OfferNotActive");
      expect(await balanceOf(renter)).to.eq(FAUCET);
    });

    it("a rental paid before the withdrawal still confirms", async function () {
      const id = await post(10n * UNIT);
      const passId = await rent(id, 10n * UNIT);
      await (await rentals.connect(owner).withdrawOffer(id)).wait();
      await expect(confirm(passId)).to.emit(rentals, "Rented");
    });

    it("wrong callers revert: the owner renting its own agent, an unknown offer, no operator approval", async function () {
      const id = await post(10n * UNIT);
      const own = await fhevm.createEncryptedInput(address, owner.address).add64(10n * UNIT).encrypt();
      await expect(rentals.connect(owner).rent(id, own.handles[0]!, own.inputProof)).to.be.revertedWithCustomError(rentals, "OwnerCannotRent");
      const enc = await fhevm.createEncryptedInput(address, renter.address).add64(UNIT).encrypt();
      await expect(rentals.connect(renter).rent(99n, enc.handles[0]!, enc.inputProof)).to.be.revertedWithCustomError(rentals, "UnknownOffer");
      // eve never approved the contract as her cSKIRM operator.
      const eveEnc = await fhevm.createEncryptedInput(address, eve.address).add64(UNIT).encrypt();
      await expect(rentals.connect(eve).rent(id, eveEnc.handles[0]!, eveEnc.inputProof)).to.be.reverted;
      // An input encrypted for another sender is refused.
      await expect(rentals.connect(eve).rent(id, enc.handles[0]!, enc.inputProof)).to.be.reverted;
    });

    it("confirm: a forged value reverts, a pass confirms once, an unknown pass reverts", async function () {
      const id = await post(10n * UNIT);
      const passId = await rent(id, 5n * UNIT);
      const res = await fhevm.publicDecrypt([await rentals.okHandle(passId)]);
      const forged = ethers.AbiCoder.defaultAbiCoder().encode(["uint256"], [1n]);
      await expect(rentals.confirm(passId, forged, res.decryptionProof)).to.be.reverted;
      await measure("confirm", rentals.connect(eve).confirm(passId, res.abiEncodedClearValues, res.decryptionProof));
      await expect(rentals.confirm(passId, res.abiEncodedClearValues, res.decryptionProof)).to.be.revertedWithCustomError(rentals, "PassNotPending");
      await expect(rentals.confirm(42n, res.abiEncodedClearValues, res.decryptionProof)).to.be.revertedWithCustomError(rentals, "UnknownPass");
    });

    it("never opens the price or the amount: the only public handle is the ok flag", async function () {
      const id = await post(10n * UNIT);
      const passId = await rent(id, 12n * UNIT);
      await expect(fhevm.publicDecrypt([await rentals.priceHandle(id)])).to.be.rejected;
      await expect(fhevm.publicDecrypt([await rentals.paidHandle(passId)])).to.be.rejected;
      const ok = (await rentals.okHandle(passId)) as `0x${string}`;
      const res = await fhevm.publicDecrypt([ok]);
      expect(res.clearValues[ok]).to.eq(true);
    });
  });

  describe("fee", function () {
    it("splits the price with the treasury, as rentalSettlement computes", async function () {
      await deploy(treasury.address, 250);
      const price = 40n * UNIT;
      const id = await post(price);
      expect((await rentals.getOffer(id)).feeBps).to.eq(250n);
      const passId = await rent(id, 50n * UNIT);
      await (await confirm(passId)).wait();
      const want = rentalSettlement(price, 50n * UNIT, 250);
      expect(await balanceOf(owner)).to.eq(want.owner);
      expect(await balanceOf(treasury)).to.eq(want.fee);
      expect(await balanceOf(renter)).to.eq(FAUCET - price);
    });

    it("a fee without a treasury is not charged", async function () {
      await deploy(ethers.ZeroAddress, 500);
      const id = await post(20n * UNIT);
      expect((await rentals.getOffer(id)).feeBps).to.eq(0n);
      await (await confirm(await rent(id, 20n * UNIT))).wait();
      expect(await balanceOf(owner)).to.eq(20n * UNIT);
    });
  });
});
