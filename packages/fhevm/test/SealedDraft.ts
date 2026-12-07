import { FhevmType } from "@fhevm/hardhat-plugin";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";

import type { SealedDraft } from "../types";

const WINDOW = 2n * 60n; // two minutes

/** Status enum values, as the contract numbers them. */
const Status = { None: 0n, Open: 1n, Revealing: 2n, Revealed: 3n };

const draftKey = (offchainId: string) => ethers.keccak256(ethers.toUtf8Bytes(offchainId));

describe("SealedDraft", function () {
  let alice: HardhatEthersSigner;
  let bob: HardhatEthersSigner;
  let eve: HardhatEthersSigner;
  let draft: SealedDraft;
  let draftAddress: string;
  const id = draftKey("mat_sealed_draft");

  /** Encrypts three picks for `player` (missing entries are 0) and submits them for `side`. */
  async function pick(player: HardhatEthersSigner, side: number, picks: number[], draftId = id) {
    const input = fhevm.createEncryptedInput(draftAddress, player.address);
    for (let i = 0; i < 3; i++) input.add8(picks[i] ?? 0);
    const enc = await input.encrypt();
    const h = enc.handles;
    return draft.connect(player).submitPicks(draftId, side, [h[0]!, h[1]!, h[2]!], enc.inputProof);
  }

  /** Runs reveal + relayer public decryption + finalizeReveal. */
  async function revealAndFinalize(draftId = id) {
    await (await draft.reveal(draftId)).wait();
    const handles = await draft.revealHandles(draftId);
    const res = await fhevm.publicDecrypt([...handles]);
    return draft.finalizeReveal(draftId, res.abiEncodedClearValues, res.decryptionProof);
  }

  const revealed = async (side: number, draftId = id) => (await draft.revealedPicks(draftId, side)).map(Number);

  before(async function () {
    [alice, bob, eve] = await ethers.getSigners();
  });

  beforeEach(async function () {
    if (!fhevm.isMock) {
      console.warn("SealedDraft tests need the FHEVM mock (hardhat network)");
      this.skip();
    }
    draft = await (await ethers.getContractFactory("SealedDraft")).deploy();
    draftAddress = await draft.getAddress();
  });

  describe("createDraft", function () {
    it("records the seats, pool sizes, picks and deadline", async function () {
      const tx = await draft.connect(alice).createDraft(id, ethers.ZeroAddress, ethers.ZeroAddress, [3, 2], 1, WINDOW);
      const deadline = BigInt(await time.latest()) + WINDOW;
      await expect(tx).to.emit(draft, "DraftCreated").withArgs(id, ethers.ZeroAddress, ethers.ZeroAddress, [3, 2], 1, deadline);
      const d = await draft.getDraft(id);
      expect(d.poolSizes).to.deep.eq([3n, 2n]);
      expect(d.picks).to.eq(1n);
      expect(d.deadline).to.eq(deadline);
      expect(d.status).to.eq(Status.Open);
      expect(d.picked).to.deep.eq([false, false]);
    });

    it("rejects a duplicate id, bad picks or window, and fixed seats the creator is not in", async function () {
      await draft.connect(alice).createDraft(id, ethers.ZeroAddress, ethers.ZeroAddress, [3, 2], 1, WINDOW);
      await expect(draft.connect(bob).createDraft(id, ethers.ZeroAddress, ethers.ZeroAddress, [3, 2], 1, WINDOW))
        .to.be.revertedWithCustomError(draft, "DraftExists")
        .withArgs(id);
      const other = draftKey("other");
      await expect(draft.createDraft(other, ethers.ZeroAddress, ethers.ZeroAddress, [3, 2], 0, WINDOW))
        .to.be.revertedWithCustomError(draft, "InvalidPicks")
        .withArgs(0);
      await expect(draft.createDraft(other, ethers.ZeroAddress, ethers.ZeroAddress, [3, 2], 4, WINDOW))
        .to.be.revertedWithCustomError(draft, "InvalidPicks")
        .withArgs(4);
      await expect(draft.createDraft(other, ethers.ZeroAddress, ethers.ZeroAddress, [3, 2], 1, 10n))
        .to.be.revertedWithCustomError(draft, "InvalidWindow")
        .withArgs(10n);
      await expect(draft.connect(eve).createDraft(other, alice.address, bob.address, [3, 2], 1, WINDOW)).to.be.revertedWithCustomError(
        draft,
        "InvalidPlayers",
      );
      await expect(draft.connect(alice).createDraft(other, alice.address, alice.address, [3, 2], 1, WINDOW)).to.be.revertedWithCustomError(
        draft,
        "InvalidPlayers",
      );
    });
  });

  describe("both pick, then reveal together", function () {
    beforeEach(async function () {
      await draft.connect(alice).createDraft(id, ethers.ZeroAddress, ethers.ZeroAddress, [3, 2], 1, WINDOW);
    });

    it("keeps each pick readable only by its player until both are revealed at once", async function () {
      await expect(pick(alice, 0, [2])).to.emit(draft, "PicksSealed").withArgs(id, 0, alice.address);
      // One pick is in: the rival's is not, and nothing can be revealed before the deadline.
      await expect(draft.reveal(id)).to.be.revertedWithCustomError(draft, "PickStillOpen");
      await expect(pick(bob, 1, [1])).to.emit(draft, "BothPicked").withArgs(id);

      const d = await draft.getDraft(id);
      expect(d.players).to.deep.eq([alice.address, bob.address]);
      expect(d.picked).to.deep.eq([true, true]);

      const [a0] = await draft.sealedPicks(id, 0);
      const [b0] = await draft.sealedPicks(id, 1);
      // Each player can decrypt its own pick, never the rival's (nor can anyone else).
      expect(await fhevm.userDecryptEuint(FhevmType.euint8, a0!, draftAddress, alice)).to.eq(2n);
      expect(await fhevm.userDecryptEuint(FhevmType.euint8, b0!, draftAddress, bob)).to.eq(1n);
      await expect(fhevm.userDecryptEuint(FhevmType.euint8, b0!, draftAddress, alice)).to.be.rejected;
      await expect(fhevm.userDecryptEuint(FhevmType.euint8, a0!, draftAddress, bob)).to.be.rejected;
      await expect(fhevm.userDecryptEuint(FhevmType.euint8, a0!, draftAddress, eve)).to.be.rejected;
      // Nothing public yet.
      await expect(fhevm.publicDecrypt([a0!])).to.be.rejected;
      expect(await revealed(0)).to.deep.eq([0, 0, 0]);

      // Both picked: anyone can reveal before the deadline.
      await expect(draft.connect(eve).reveal(id)).to.emit(draft, "RevealRequested");
      expect((await draft.getDraft(id)).status).to.eq(Status.Revealing);
      const handles = await draft.revealHandles(id);
      expect(handles).to.deep.eq([a0, b0]);
      const res = await fhevm.publicDecrypt([...handles]);
      const fin = draft.connect(eve).finalizeReveal(id, res.abiEncodedClearValues, res.decryptionProof);
      await expect(fin).to.emit(draft, "PicksRevealed").withArgs(id, 0, [2, 0, 0]);
      await expect(fin).to.emit(draft, "DraftRevealed").withArgs(id);
      expect(await revealed(0)).to.deep.eq([2, 0, 0]);
      expect(await revealed(1)).to.deep.eq([1, 0, 0]);
      expect((await draft.getDraft(id)).status).to.eq(Status.Revealed);
      await expect(draft.reveal(id)).to.be.revertedWithCustomError(draft, "WrongStatus").withArgs(Status.Revealed);
    });

    it("refuses a forged reveal", async function () {
      await pick(alice, 0, [2]);
      await pick(bob, 1, [1]);
      await draft.reveal(id);
      const handles = await draft.revealHandles(id);
      const res = await fhevm.publicDecrypt([...handles]);
      const forged = ethers.AbiCoder.defaultAbiCoder().encode(["uint256", "uint256"], [3, 1]);
      await expect(draft.finalizeReveal(id, forged, res.decryptionProof)).to.be.reverted;
      expect((await draft.getDraft(id)).status).to.eq(Status.Revealing);
    });
  });

  describe("double picks and seats", function () {
    beforeEach(async function () {
      await draft.connect(alice).createDraft(id, ethers.ZeroAddress, ethers.ZeroAddress, [3, 2], 1, WINDOW);
    });

    it("reverts a second pick for the same side, and a pick for a seat someone else holds", async function () {
      await pick(alice, 0, [1]);
      await expect(pick(alice, 0, [2])).to.be.revertedWithCustomError(draft, "AlreadyPicked").withArgs(0);
      await expect(pick(eve, 0, [2])).to.be.revertedWithCustomError(draft, "NotPlayer").withArgs(eve.address);
      // Alice holds side 0, so she cannot take side 1 too.
      await expect(pick(alice, 1, [1])).to.be.revertedWithCustomError(draft, "NotPlayer").withArgs(alice.address);
      await expect(pick(bob, 2, [1])).to.be.revertedWithCustomError(draft, "InvalidSide").withArgs(2);
      await pick(bob, 1, [1]);
      await expect(pick(bob, 1, [2])).to.be.revertedWithCustomError(draft, "AlreadyPicked").withArgs(1);
    });

    it("refuses picks after the deadline", async function () {
      await time.increase(WINDOW + 1n);
      await expect(pick(alice, 0, [1])).to.be.revertedWithCustomError(draft, "PickClosed");
    });
  });

  describe("the deadline resolves a rival who never picks", function () {
    beforeEach(async function () {
      await draft.connect(alice).createDraft(id, ethers.ZeroAddress, ethers.ZeroAddress, [3, 2], 1, WINDOW);
    });

    it("opens the one side that picked; the other side passes", async function () {
      await pick(alice, 0, [3]);
      await expect(draft.reveal(id)).to.be.revertedWithCustomError(draft, "PickStillOpen");
      await time.increase(WINDOW + 1n);
      const handles = await draft.revealHandles(id);
      expect(handles).to.have.length(1);
      const fin = await revealAndFinalize();
      await expect(fin).to.emit(draft, "PicksRevealed").withArgs(id, 1, [0, 0, 0]);
      expect(await revealed(0)).to.deep.eq([3, 0, 0]);
      expect(await revealed(1)).to.deep.eq([0, 0, 0]);
      expect((await draft.getDraft(id)).status).to.eq(Status.Revealed);
    });

    it("resolves at once with nothing to decrypt when nobody picked", async function () {
      await time.increase(WINDOW + 1n);
      await expect(draft.reveal(id)).to.emit(draft, "DraftRevealed").withArgs(id);
      expect((await draft.getDraft(id)).status).to.eq(Status.Revealed);
      await expect(draft.finalizeReveal(id, "0x", "0x")).to.be.revertedWithCustomError(draft, "WrongStatus").withArgs(Status.Revealed);
    });
  });

  describe("conflict rules under FHE", function () {
    it("turns duplicate picks of one side into passes, and keeps distinct ones", async function () {
      await draft.connect(alice).createDraft(id, ethers.ZeroAddress, ethers.ZeroAddress, [5, 4], 3, WINDOW);
      // Alice bans item 2 twice and item 4 once; Bob picks 1, 1, 1.
      await pick(alice, 0, [2, 2, 4]);
      await pick(bob, 1, [1, 1, 1]);
      await revealAndFinalize();
      expect(await revealed(0)).to.deep.eq([2, 0, 4]);
      expect(await revealed(1)).to.deep.eq([1, 0, 0]);
    });

    it("turns a pick past the pool into a pass", async function () {
      await draft.connect(alice).createDraft(id, ethers.ZeroAddress, ethers.ZeroAddress, [3, 0], 2, WINDOW);
      // Side 0's pool has 3 items: 4 and 200 are out of range. Side 1's pool is empty: anything passes.
      await pick(alice, 0, [4, 200]);
      await pick(bob, 1, [1, 2]);
      await revealAndFinalize();
      expect(await revealed(0)).to.deep.eq([0, 0, 0]);
      expect(await revealed(1)).to.deep.eq([0, 0, 0]);
    });

    it("ignores entries past the draft's pick count", async function () {
      await draft.connect(alice).createDraft(id, ethers.ZeroAddress, ethers.ZeroAddress, [3, 3], 1, WINDOW);
      await pick(alice, 0, [1, 2, 3]);
      await pick(bob, 1, [3, 1, 2]);
      const [, a1] = await draft.sealedPicks(id, 0);
      expect(a1).to.eq(ethers.ZeroHash);
      await revealAndFinalize();
      expect(await revealed(0)).to.deep.eq([1, 0, 0]);
      expect(await revealed(1)).to.deep.eq([3, 0, 0]);
    });
  });
});
