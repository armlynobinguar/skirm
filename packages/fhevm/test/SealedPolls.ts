import { FhevmType } from "@fhevm/hardhat-plugin";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { expect } from "chai";
import type { ContractTransactionResponse, TransactionReceipt } from "ethers";
import { ethers, fhevm } from "hardhat";

import { SKILL_OF_THE_WEEK, pollIdPreimage, pollTally } from "../../shared/src/sealed-polls";
import type { SealedPolls } from "../types";

const WEEK = 7n * 24n * 60n * 60n;
const Status = { None: 0n, Open: 1n, Closing: 2n, Finalized: 3n };
const POLL = ethers.id(pollIdPreimage(SKILL_OF_THE_WEEK.kind, "2026-W49"));
const LABELS = ["Gap Sealer", "Flank Watch", "Drop Runner"];
/** HCU limits per transaction on the coprocessor. */
const HCU_LIMIT = 20_000_000;
const HCU_DEPTH_LIMIT = 5_000_000;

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

describe("SealedPolls", function () {
  let owner: HardhatEthersSigner;
  let server: HardhatEthersSigner;
  let alice: HardhatEthersSigner;
  let bob: HardhatEthersSigner;
  let carol: HardhatEthersSigner;
  let eve: HardhatEthersSigner;
  let voters: HardhatEthersSigner[];
  let polls: SealedPolls;
  let address: string;

  async function create(labels = LABELS, opts: { id?: string; allowlistOnly?: boolean; label?: string } = {}) {
    const endTime = BigInt(await time.latest()) + WEEK;
    await measure(opts.label ?? `createPoll (${labels.length} options)`, polls.connect(server).createPoll(opts.id ?? POLL, "Skill of the week", labels, endTime, opts.allowlistOnly ?? false));
    return endTime;
  }

  function voteTx(who: HardhatEthersSigner, choice: number, id = POLL) {
    return fhevm
      .createEncryptedInput(address, who.address)
      .add8(choice)
      .encrypt()
      .then((enc) => polls.connect(who).vote(id, enc.handles[0]!, enc.inputProof));
  }

  const vote = async (who: HardhatEthersSigner, choice: number, id = POLL, options = LABELS.length) => {
    const changed = await polls.hasVoted(id, who.address);
    return measure(`vote, ${changed ? "a change" : "first"} (${options} options)`, voteTx(who, choice, id));
  };

  async function closeAndFinalize(id = POLL): Promise<bigint[]> {
    await measure("close", polls.connect(eve).close(id));
    const res = await fhevm.publicDecrypt([...(await polls.tallyHandles(id))]);
    await measure("finalize", polls.connect(eve).finalize(id, res.abiEncodedClearValues, res.decryptionProof));
    return [...(await polls.getPoll(id)).results];
  }

  const ballot = async (who: HardhatEthersSigner, id = POLL) =>
    fhevm.userDecryptEuint(FhevmType.euint8, await polls.ballotOf(id, who.address), address, who);

  before(async function () {
    const signers = await ethers.getSigners();
    [owner, server, alice, bob, carol, eve] = signers as [HardhatEthersSigner, HardhatEthersSigner, HardhatEthersSigner, HardhatEthersSigner, HardhatEthersSigner, HardhatEthersSigner];
    voters = signers.slice(6);
  });

  beforeEach(async function () {
    if (!fhevm.isMock) {
      console.warn("SealedPolls tests need the FHEVM mock (hardhat network)");
      this.skip();
    }
    polls = await (await ethers.getContractFactory("SealedPolls")).deploy(server.address);
    address = await polls.getAddress();
  });

  after(function () {
    if (report.size === 0) return;
    console.log("\n    SealedPolls gas / HCU (FHEVM mock, worst case seen):");
    for (const [label, r] of report) {
      console.log(`      ${label.padEnd(30)} gas ${r.gas.toString().padStart(9)}   HCU ${String(r.hcu).padStart(9)}   depth ${String(r.depth).padStart(8)}`);
    }
  });

  describe("deployment", function () {
    it("records the operator and lets only the owner change it", async function () {
      expect(await polls.operator()).to.eq(server.address);
      const f = await ethers.getContractFactory("SealedPolls");
      await expect(f.deploy(ethers.ZeroAddress)).to.be.revertedWithCustomError(polls, "ZeroAddress");
      await expect(polls.connect(eve).setOperator(eve.address)).to.be.revertedWithCustomError(polls, "OwnableUnauthorizedAccount");
      await expect(polls.setOperator(ethers.ZeroAddress)).to.be.revertedWithCustomError(polls, "ZeroAddress");
      await expect(polls.setOperator(eve.address)).to.emit(polls, "OperatorSet").withArgs(eve.address);
    });
  });

  describe("createPoll", function () {
    it("opens a poll for the operator or the owner, once, with public labels and every tally sealed", async function () {
      const now = BigInt(await time.latest());
      await expect(polls.connect(eve).createPoll(POLL, "t", LABELS, now + WEEK, false)).to.be.revertedWithCustomError(polls, "NotOperator");
      const endTime = await create();
      const p = await polls.getPoll(POLL);
      expect(p.status).to.eq(Status.Open);
      expect(p.endTime).to.eq(endTime);
      expect(p.title).to.eq("Skill of the week");
      expect([...p.labels]).to.deep.eq(LABELS);
      expect(p.voters).to.eq(0n);
      expect(p.results).to.deep.eq([]);
      await expect(polls.connect(server).createPoll(POLL, "again", LABELS, endTime, false)).to.be.revertedWithCustomError(polls, "PollExists");
      // The owner may open one too.
      const other = ethers.id("other");
      await expect(polls.connect(owner).createPoll(other, "Owner poll", ["a", "b"], endTime, false)).to.emit(polls, "PollCreated").withArgs(other, endTime, 2, false, "Owner poll");
      // Tallies start sealed: nobody can decrypt them.
      const handles = await polls.tallyHandles(POLL);
      expect(handles.length).to.eq(3);
      await expect(fhevm.publicDecrypt([...handles])).to.be.rejected;
      await expect(fhevm.userDecryptEuint(FhevmType.euint32, handles[0]!, address, server)).to.be.rejected;
    });

    it("validates the id, options, labels, title and end time", async function () {
      const now = BigInt(await time.latest());
      const c = (id: string, title: string, labels: string[], end: bigint) => polls.connect(server).createPoll(id, title, labels, end, false);
      await expect(c(ethers.ZeroHash, "t", LABELS, now + WEEK)).to.be.revertedWithCustomError(polls, "InvalidPollId");
      await expect(c(POLL, "t", ["only"], now + WEEK)).to.be.revertedWithCustomError(polls, "InvalidOptions").withArgs(1);
      await expect(c(POLL, "t", Array.from({ length: 9 }, (_, i) => `o${i}`), now + WEEK)).to.be.revertedWithCustomError(polls, "InvalidOptions").withArgs(9);
      await expect(c(POLL, "t", ["a", ""], now + WEEK)).to.be.revertedWithCustomError(polls, "InvalidLabel").withArgs(1);
      await expect(c(POLL, "t", ["a", "x".repeat(33)], now + WEEK)).to.be.revertedWithCustomError(polls, "InvalidLabel").withArgs(1);
      await expect(c(POLL, "", LABELS, now + WEEK)).to.be.revertedWithCustomError(polls, "InvalidTitle");
      await expect(c(POLL, "x".repeat(65), LABELS, now + WEEK)).to.be.revertedWithCustomError(polls, "InvalidTitle");
      await expect(c(POLL, "t", LABELS, now)).to.be.revertedWithCustomError(polls, "InvalidEndTime");
      await expect(c(POLL, "t", LABELS, now + 31n * 86_400n)).to.be.revertedWithCustomError(polls, "InvalidEndTime");
      await expect(polls.vote(ethers.id("nope"), ethers.ZeroHash, "0x")).to.be.revertedWithCustomError(polls, "UnknownPoll");
    });
  });

  describe("vote", function () {
    beforeEach(async function () {
      await create();
    });

    it("keeps a ballot readable by its voter only: not a stranger, the operator or the owner", async function () {
      await expect(voteTx(alice, 2)).to.emit(polls, "Voted").withArgs(POLL, alice.address, 1, false);
      expect(await polls.hasVoted(POLL, alice.address)).to.eq(true);
      expect(await polls.hasVoted(POLL, bob.address)).to.eq(false);
      expect(await ballot(alice)).to.eq(2n);
      const handle = await polls.ballotOf(POLL, alice.address);
      for (const who of [eve, server, owner]) {
        await expect(fhevm.userDecryptEuint(FhevmType.euint8, handle, address, who)).to.be.rejected;
      }
      await expect(fhevm.publicDecrypt([handle])).to.be.rejected;
    });

    it("hides the running tallies while voting is open", async function () {
      await vote(alice, 0);
      await vote(bob, 0);
      await vote(carol, 1);
      expect((await polls.getPoll(POLL)).voters).to.eq(3n);
      const handles = await polls.tallyHandles(POLL);
      await expect(fhevm.publicDecrypt([...handles])).to.be.rejected;
      for (const who of [alice, server, owner]) {
        await expect(fhevm.userDecryptEuint(FhevmType.euint32, handles[0]!, address, who)).to.be.rejected;
      }
      // Too early to close, and nothing to finalize yet.
      await expect(polls.close(POLL)).to.be.revertedWithCustomError(polls, "StillOpen");
      await expect(polls.finalize(POLL, "0x", "0x")).to.be.revertedWithCustomError(polls, "WrongStatus").withArgs(Status.Open);
    });

    it("lets a voter change its ballot: the old choice comes off under FHE, and it still counts once", async function () {
      await vote(alice, 0);
      await vote(bob, 1);
      await expect(voteTx(alice, 2)).to.emit(polls, "Voted").withArgs(POLL, alice.address, 2, true);
      await vote(alice, 2); // the same choice again changes nothing
      expect((await polls.getPoll(POLL)).voters).to.eq(2n);
      expect(await ballot(alice)).to.eq(2n);
      await time.increase(WEEK);
      expect(await closeAndFinalize()).to.deep.eq([0n, 1n, 1n]);
    });

    it("counts an index that matches no option as a blank ballot", async function () {
      await vote(alice, 7);
      await vote(bob, 1);
      await time.increase(WEEK);
      expect(await closeAndFinalize()).to.deep.eq([0n, 1n, 0n]);
      expect((await polls.getPoll(POLL)).voters).to.eq(2n);
    });

    it("refuses a ballot at or after the end time", async function () {
      await vote(alice, 0);
      await time.increase(WEEK);
      await expect(voteTx(bob, 1)).to.be.revertedWithCustomError(polls, "VotingClosed");
      await expect(voteTx(alice, 1)).to.be.revertedWithCustomError(polls, "VotingClosed");
      await (await polls.close(POLL)).wait();
      await expect(voteTx(bob, 1)).to.be.revertedWithCustomError(polls, "WrongStatus").withArgs(Status.Closing);
    });
  });

  describe("tally", function () {
    it("adds up many voters (with changes and blanks) to exactly the plaintext count", async function () {
      const labels = ["a", "b", "c", "d", "e", "f", "g", "h"];
      await create(labels);
      const ballots: [string, number][] = [];
      // Deterministic spread over the 8 options, a few changes and one blank.
      for (const [i, v] of voters.entries()) {
        const choice = (i * 5 + 3) % 8;
        ballots.push([v.address, choice]);
        await vote(v, choice, POLL, labels.length);
      }
      for (const [i, v] of voters.slice(0, 4).entries()) {
        const choice = (i * 3) % 8;
        ballots.push([v.address, choice]);
        await vote(v, choice, POLL, labels.length);
      }
      ballots.push([alice.address, 200]);
      await vote(alice, 200, POLL, labels.length);

      const p = await polls.getPoll(POLL);
      expect(p.voters).to.eq(BigInt(voters.length + 1));
      await time.increase(WEEK);
      const results = await closeAndFinalize();
      expect(results.map(Number)).to.deep.eq(pollTally(ballots, labels.length));
      expect(results.reduce((a, b) => a + b, 0n)).to.eq(BigInt(voters.length)); // the blank counts in no option
    });

    it("keeps every vote under the coprocessor's per-transaction HCU limits", async function () {
      const labels = ["a", "b", "c", "d", "e", "f", "g", "h"];
      await create(labels);
      const first = fhevm.computeTransactionHCU(await vote(alice, 3, POLL, labels.length));
      const change = fhevm.computeTransactionHCU(await vote(alice, 5, POLL, labels.length));
      for (const h of [first, change]) {
        expect(h.globalHCU).to.be.lessThan(HCU_LIMIT);
        expect(h.maxHCUDepth).to.be.lessThan(HCU_DEPTH_LIMIT);
      }
      // A change does the subtraction too, so it costs more, never less.
      expect(change.globalHCU).to.be.greaterThan(first.globalHCU);
    });
  });

  describe("close and finalize", function () {
    beforeEach(async function () {
      await create();
      await vote(alice, 0);
      await vote(bob, 2);
      await vote(carol, 2);
    });

    it("publishes the totals with a KMS proof (anyone can send it), and rejects a forged one", async function () {
      await time.increase(WEEK);
      await expect(polls.connect(eve).close(POLL)).to.emit(polls, "PollClosed");
      expect((await polls.getPoll(POLL)).status).to.eq(Status.Closing);
      const res = await fhevm.publicDecrypt([...(await polls.tallyHandles(POLL))]);
      const coder = ethers.AbiCoder.defaultAbiCoder();
      const forged = coder.encode(["uint256", "uint256", "uint256"], [3n, 0n, 0n]);
      await expect(polls.finalize(POLL, forged, res.decryptionProof)).to.be.reverted;
      await expect(polls.finalize(POLL, res.abiEncodedClearValues, "0x")).to.be.reverted;
      await expect(polls.finalize(POLL, coder.encode(["uint256"], [3n]), res.decryptionProof)).to.be.revertedWithCustomError(polls, "InvalidClearValues");
      await expect(polls.connect(eve).finalize(POLL, res.abiEncodedClearValues, res.decryptionProof)).to.emit(polls, "PollFinalized").withArgs(POLL, [1n, 0n, 2n]);
      const p = await polls.getPoll(POLL);
      expect(p.status).to.eq(Status.Finalized);
      expect([...p.results]).to.deep.eq([1n, 0n, 2n]);
      await expect(polls.finalize(POLL, res.abiEncodedClearValues, res.decryptionProof)).to.be.revertedWithCustomError(polls, "WrongStatus").withArgs(Status.Finalized);
      await expect(polls.close(POLL)).to.be.revertedWithCustomError(polls, "WrongStatus");
    });

    it("never opens a ballot: after the totals are public, a stranger still can't decrypt one", async function () {
      await time.increase(WEEK);
      await closeAndFinalize();
      for (const who of [alice, bob, carol]) {
        const handle = await polls.ballotOf(POLL, who.address);
        await expect(fhevm.publicDecrypt([handle])).to.be.rejected;
        await expect(fhevm.userDecryptEuint(FhevmType.euint8, handle, address, eve)).to.be.rejected;
        await expect(fhevm.userDecryptEuint(FhevmType.euint8, handle, address, server)).to.be.rejected;
      }
      // Each voter can still read its own.
      expect(await ballot(bob)).to.eq(2n);
    });

    it("finalizes a poll nobody voted in at once, with zero totals", async function () {
      const empty = ethers.id("empty");
      await create(["a", "b"], { id: empty, label: "createPoll (2 options)" });
      await time.increase(WEEK);
      await expect(polls.close(empty)).to.emit(polls, "PollFinalized").withArgs(empty, [0n, 0n]);
      expect((await polls.getPoll(empty)).status).to.eq(Status.Finalized);
    });
  });

  describe("allowlist", function () {
    const LISTED = ethers.id("listed");

    it("lets only allowlisted addresses vote on an allowlist-only poll", async function () {
      await create(LABELS, { id: LISTED, allowlistOnly: true });
      expect(await polls.isEligible(LISTED, alice.address)).to.eq(false);
      await expect(voteTx(alice, 0, LISTED)).to.be.revertedWithCustomError(polls, "NotEligible").withArgs(alice.address);
      await expect(polls.connect(eve).setAllowlist(LISTED, [eve.address], true)).to.be.revertedWithCustomError(polls, "NotOperator");
      await expect(polls.connect(server).setAllowlist(LISTED, [alice.address, bob.address], true)).to.emit(polls, "AllowlistSet").withArgs(LISTED, 2, true);
      expect(await polls.isEligible(LISTED, alice.address)).to.eq(true);
      await vote(alice, 1, LISTED);
      await (await polls.connect(owner).setAllowlist(LISTED, [bob.address], false)).wait();
      await expect(voteTx(bob, 0, LISTED)).to.be.revertedWithCustomError(polls, "NotEligible");
      await expect(polls.connect(server).setAllowlist(LISTED, Array(201).fill(bob.address), true)).to.be.revertedWithCustomError(polls, "BatchTooLarge");
    });

    it("leaves an open poll open to anyone, with no allowlist to set", async function () {
      await create();
      expect(await polls.isEligible(POLL, eve.address)).to.eq(true);
      expect(await polls.isEligible(ethers.id("unknown"), eve.address)).to.eq(false);
      await expect(polls.connect(server).setAllowlist(POLL, [eve.address], true)).to.be.revertedWithCustomError(polls, "NotAllowlistPoll");
    });
  });
});
