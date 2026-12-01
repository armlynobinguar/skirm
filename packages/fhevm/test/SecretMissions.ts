import { FhevmType } from "@fhevm/hardhat-plugin";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { expect } from "chai";
import type { ContractTransactionResponse, TransactionReceipt } from "ethers";
import { ethers, fhevm } from "hardhat";

import { SECRET_MISSIONS, SECRET_MISSION_NOT_MET } from "../../shared/src/secret-missions";
import type { SecretMissionsHarness } from "../types";

const GOAL_ROUNDS = 0;
const QUIET_WIN = 1;
const WIN_MARGIN = 2;
const DAY = 86_400n;
const matchKey = (offchainId: string) => ethers.keccak256(ethers.toUtf8Bytes(offchainId));
let nextMatch = 0;
const freshKey = () => matchKey(`mat_ranked_mission_${++nextMatch}`);

/** Gas and HCU per call, printed after the suite. */
const report = new Map<string, { gas: bigint; hcu: number; depth: number }>();

async function measure(label: string, tx: Promise<ContractTransactionResponse>): Promise<TransactionReceipt> {
  const receipt = (await (await tx).wait())!;
  const hcu = fhevm.computeTransactionHCU(receipt);
  const prev = report.get(label);
  if (!prev || receipt.gasUsed > prev.gas) report.set(label, { gas: receipt.gasUsed, hcu: hcu.globalHCU, depth: hcu.maxHCUDepth });
  return receipt;
}

describe("SecretMissions", function () {
  let owner: HardhatEthersSigner;
  let server: HardhatEthersSigner;
  let alice: HardhatEthersSigner;
  let bob: HardhatEthersSigner;
  let eve: HardhatEthersSigner;
  let missions: SecretMissionsHarness;
  let address: string;

  const today = async () => (await missions.today()) as bigint;

  /** The operator encrypts `metric` (bound to the contract and itself) and submits it for `player`. */
  async function submit(player: HardhatEthersSigner, metric: number, key = freshKey(), day?: bigint) {
    const input = await fhevm.createEncryptedInput(address, server.address).add16(metric).encrypt();
    return measure("submit", missions.connect(server).submit(day ?? (await today()), key, player.address, input.handles[0]!, input.inputProof));
  }

  /** The player's own flag, decrypted with its own key. */
  async function completed(player: HardhatEthersSigner, day?: bigint): Promise<boolean> {
    const handle = await missions.completedHandle(day ?? (await today()), player.address);
    return fhevm.userDecryptEbool(handle, address, player);
  }

  /** N for tests only, through the harness's ACL grant to the owner. */
  async function targetOf(day: bigint): Promise<number> {
    await missions.allowTargetForTest(day, owner.address);
    const [handle] = await missions.revealHandles(day);
    return Number(await fhevm.userDecryptEuint(FhevmType.euint16, handle!, address, owner));
  }

  async function endDay(day: bigint) {
    await time.increaseTo((day + 1n) * DAY);
  }

  async function reveal(day: bigint) {
    await measure("requestReveal", missions.connect(eve).requestReveal(day));
    const res = await fhevm.publicDecrypt([...(await missions.revealHandles(day))]);
    await measure("finalizeReveal", missions.connect(eve).finalizeReveal(day, res.abiEncodedClearValues, res.decryptionProof));
    return missions.missionOf(day);
  }

  before(async function () {
    [owner, server, alice, bob, eve] = await ethers.getSigners();
  });

  beforeEach(async function () {
    if (!fhevm.isMock) {
      console.warn("SecretMissions tests need the FHEVM mock (hardhat network)");
      this.skip();
    }
    missions = await (await ethers.getContractFactory("SecretMissionsHarness")).deploy(server.address);
    address = await missions.getAddress();
  });

  after(function () {
    if (report.size === 0) return;
    console.log("\n    SecretMissions gas / HCU (FHEVM mock, worst case seen):");
    for (const [label, r] of report) {
      console.log(`      ${label.padEnd(30)} gas ${r.gas.toString().padStart(9)}   HCU ${String(r.hcu).padStart(9)}   depth ${String(r.depth).padStart(8)}`);
    }
  });

  describe("deployment", function () {
    it("records the operator, validates it, and lets only the owner change it", async function () {
      expect(await missions.operator()).to.eq(server.address);
      const f = await ethers.getContractFactory("SecretMissions");
      await expect(f.deploy(ethers.ZeroAddress)).to.be.revertedWithCustomError(missions, "ZeroAddress");
      await expect(missions.connect(eve).setOperator(eve.address)).to.be.revertedWithCustomError(missions, "OwnableUnauthorizedAccount");
      await expect(missions.setOperator(ethers.ZeroAddress)).to.be.revertedWithCustomError(missions, "ZeroAddress");
      await expect(missions.setOperator(eve.address)).to.emit(missions, "OperatorSet").withArgs(eve.address);
    });

    it("matches the shared mission types and target ranges", async function () {
      expect(Number(await missions.KIND_COUNT())).to.eq(SECRET_MISSIONS.length);
      expect(Number(await missions.NOT_MET())).to.eq(SECRET_MISSION_NOT_MET);
      for (const spec of SECRET_MISSIONS) {
        const [min, span] = await missions.targetRange(spec.id);
        expect([Number(min), Number(span)]).to.deep.eq([spec.min, spec.span]);
      }
      expect(Number(await missions.GOAL_ROUNDS())).to.eq(GOAL_ROUNDS);
      expect(Number(await missions.QUIET_WIN())).to.eq(QUIET_WIN);
      expect(Number(await missions.WIN_MARGIN())).to.eq(WIN_MARGIN);
      await expect(missions.targetRange(3)).to.be.revertedWithCustomError(missions, "InvalidKind");
    });
  });

  describe("setMission", function () {
    it("opens one mission per day with a public type and an N in its range", async function () {
      const day = await today();
      await expect(measure("setMission", missions.connect(server).setMission(GOAL_ROUNDS))).to.not.be.reverted;
      const m = await missions.missionOf(day);
      expect(m.set).to.eq(true);
      expect(Number(m.kind)).to.eq(GOAL_ROUNDS);
      expect(m.revealed).to.eq(false);
      const n = await targetOf(day);
      expect(n).to.be.gte(60).and.lt(124);
      await expect(missions.connect(server).setMission(QUIET_WIN)).to.be.revertedWithCustomError(missions, "MissionAlreadySet").withArgs(day);
      // The next day takes a new one.
      await endDay(day);
      await expect(missions.connect(server).setMission(QUIET_WIN)).to.emit(missions, "MissionSet");
      expect(Number((await missions.missionOf(day + 1n)).kind)).to.eq(QUIET_WIN);
    });

    it("is operator-only and checks the type", async function () {
      await expect(missions.connect(eve).setMission(GOAL_ROUNDS)).to.be.revertedWithCustomError(missions, "NotOperator");
      await expect(missions.connect(owner).setMission(GOAL_ROUNDS)).to.be.revertedWithCustomError(missions, "NotOperator");
      await expect(missions.connect(server).setMission(3)).to.be.revertedWithCustomError(missions, "InvalidKind");
    });

    it("keeps N hidden from everyone before the reveal (stranger, players, operator, owner)", async function () {
      const real = await (await ethers.getContractFactory("SecretMissions")).deploy(server.address);
      const realAddress = await real.getAddress();
      await real.connect(server).setMission(QUIET_WIN);
      const day = (await real.today()) as bigint;
      const input = await fhevm.createEncryptedInput(realAddress, server.address).add16(3).encrypt();
      await real.connect(server).submit(day, freshKey(), alice.address, input.handles[0]!, input.inputProof);
      const [target, count] = await real.revealHandles(day);
      for (const who of [eve, alice, server, owner]) {
        await expect(fhevm.userDecryptEuint(FhevmType.euint16, target!, realAddress, who)).to.be.rejected;
        await expect(fhevm.userDecryptEuint(FhevmType.euint32, count!, realAddress, who)).to.be.rejected;
      }
      await expect(fhevm.publicDecrypt([target!])).to.be.rejected;
      await expect(fhevm.publicDecrypt([count!])).to.be.rejected;
      // The player's flag is theirs alone.
      const flag = await real.completedHandle(day, alice.address);
      for (const who of [eve, bob, server, owner]) await expect(fhevm.userDecryptEbool(flag, realAddress, who)).to.be.rejected;
      await expect(fhevm.publicDecrypt([flag])).to.be.rejected;
      await expect(real.connect(eve).requestReveal(day)).to.be.revertedWithCustomError(real, "RevealNotDue");
    });
  });

  describe("submit", function () {
    it("goal_rounds (<=): met at N, not met above N, and losses never count", async function () {
      await missions.connect(server).setMission(GOAL_ROUNDS);
      const day = await today();
      const n = await targetOf(day);
      await submit(alice, n + 1);
      expect(await completed(alice)).to.eq(false);
      await submit(bob, SECRET_MISSION_NOT_MET);
      expect(await completed(bob)).to.eq(false);
      await expect(submit(alice, n)).to.emit(missions, "Submitted");
      expect(await completed(alice)).to.eq(true);
      // A later miss keeps it completed.
      await submit(alice, n + 5);
      expect(await completed(alice)).to.eq(true);
      expect(Number((await missions.missionOf(day)).submissions)).to.eq(4);
    });

    it("win_margin (==): met only at exactly N", async function () {
      await missions.connect(server).setMission(WIN_MARGIN);
      const n = await targetOf(await today());
      await submit(alice, n + 1);
      await submit(bob, n - 1);
      expect(await completed(alice)).to.eq(false);
      expect(await completed(bob)).to.eq(false);
      await submit(bob, n);
      expect(await completed(bob)).to.eq(true);
    });

    it("is operator-only, today-only, once per match and player, and needs a mission", async function () {
      const day = await today();
      await expect(submit(alice, 1)).to.be.revertedWithCustomError(missions, "NoMission");
      await missions.connect(server).setMission(QUIET_WIN);
      const input = await fhevm.createEncryptedInput(address, eve.address).add16(1).encrypt();
      await expect(missions.connect(eve).submit(day, freshKey(), alice.address, input.handles[0]!, input.inputProof)).to.be.revertedWithCustomError(
        missions,
        "NotOperator",
      );
      await expect(submit(alice, 1, freshKey(), day - 1n)).to.be.revertedWithCustomError(missions, "WrongDay");
      await expect(submit(alice, 1, ethers.ZeroHash)).to.be.revertedWithCustomError(missions, "InvalidMatchKey");
      const key = freshKey();
      await submit(alice, 1, key);
      expect(await missions.submitted(day, key, alice.address)).to.eq(true);
      await expect(submit(alice, 1, key)).to.be.revertedWithCustomError(missions, "AlreadySubmitted");
      // The same match for the other player is fine.
      await submit(bob, 1, key);
      // After midnight the day is closed to submissions.
      await endDay(day);
      await expect(submit(alice, 1, freshKey(), day)).to.be.revertedWithCustomError(missions, "WrongDay");
    });
  });

  describe("reveal", function () {
    it("opens N and the completion count at day end, with the KMS proof; anyone can trigger it", async function () {
      await missions.connect(server).setMission(GOAL_ROUNDS);
      const day = await today();
      const n = await targetOf(day);
      await submit(alice, n); // completes
      await submit(alice, n - 1); // already completed: counted once
      await submit(bob, n + 1); // misses
      await submit(eve, Math.max(60, n - 3)); // completes
      await expect(missions.requestReveal(day)).to.be.revertedWithCustomError(missions, "RevealNotDue");
      await expect(missions.finalizeReveal(day, "0x", "0x")).to.be.revertedWithCustomError(missions, "RevealNotRequested");
      await endDay(day);
      const m = await reveal(day);
      expect(m.revealed).to.eq(true);
      expect(Number(m.target)).to.eq(n);
      expect(Number(m.completions)).to.eq(2);
      await expect(missions.requestReveal(day)).to.be.revertedWithCustomError(missions, "RevealAlreadyRequested");
      await expect(missions.finalizeReveal(day, "0x", "0x")).to.be.revertedWithCustomError(missions, "AlreadyRevealed");
      // Each flag stays private after the reveal.
      await expect(fhevm.publicDecrypt([await missions.completedHandle(day, alice.address)])).to.be.rejected;
    });

    it("reveals a day nobody completed as zero, and refuses a forged value", async function () {
      await missions.connect(server).setMission(QUIET_WIN);
      const day = await today();
      await endDay(day);
      await missions.requestReveal(day);
      const handles = [...(await missions.revealHandles(day))];
      const res = await fhevm.publicDecrypt(handles);
      const forged = ethers.AbiCoder.defaultAbiCoder().encode(["uint256", "uint256"], [1, 99]);
      await expect(missions.finalizeReveal(day, forged, res.decryptionProof)).to.be.reverted;
      await missions.finalizeReveal(day, res.abiEncodedClearValues, res.decryptionProof);
      const m = await missions.missionOf(day);
      expect(Number(m.completions)).to.eq(0);
      expect(Number(m.target)).to.be.gte(2).and.lt(18);
    });

    it("needs a mission", async function () {
      const day = await today();
      await expect(missions.requestReveal(day - 1n)).to.be.revertedWithCustomError(missions, "NoMission");
    });
  });
});

