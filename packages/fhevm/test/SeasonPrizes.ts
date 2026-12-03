import { FhevmType } from "@fhevm/hardhat-plugin";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { expect } from "chai";
import type { ContractTransactionResponse, TransactionReceipt } from "ethers";
import { ethers, fhevm } from "hardhat";

import type { ConfidentialSkirmCredits, SeasonPrizes } from "../types";

const UNIT = 10n ** 6n; // cSKIRM has 6 decimals
const FAUCET = 1_000n * UNIT;
const BPS = 10_000n;
// The off-chain season split (packages/shared DEFAULTS.season.splitBps).
const SPLITS = [3000, 2000, 1500, 500, 500, 500, 500, 500, 500, 500];

/** Gas and HCU per call, printed after the suite. */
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

describe("SeasonPrizes", function () {
  let owner: HardhatEthersSigner;
  let server: HardhatEthersSigner;
  let funders: HardhatEthersSigner[];
  let players: HardhatEthersSigner[];
  let eve: HardhatEthersSigner;
  let credits: ConfidentialSkirmCredits;
  let creditsAddress: string;
  let prizes: SeasonPrizes;
  let address: string;

  async function balanceOf(who: HardhatEthersSigner): Promise<bigint> {
    const handle = await credits.confidentialBalanceOf(who.address);
    if (handle === ethers.ZeroHash) return 0n;
    return fhevm.userDecryptEuint(FhevmType.euint64, handle, creditsAddress, who);
  }

  /** The contract's own cSKIRM balance, read with the mock's debugger (only the contract may decrypt it). */
  async function held(): Promise<bigint> {
    const handle = await credits.confidentialBalanceOf(address);
    if (handle === ethers.ZeroHash) return 0n;
    return fhevm.debugger.decryptEuint(FhevmType.euint64, handle);
  }

  async function approve(who: HardhatEthersSigner) {
    const until = (await time.latest()) + 7 * 24 * 3600;
    await (await credits.connect(who).setOperator(address, until)).wait();
  }

  function fundTx(who: HardhatEthersSigner, season: bigint, amount: bigint) {
    return fhevm
      .createEncryptedInput(address, who.address)
      .add64(amount)
      .encrypt()
      .then((enc) => prizes.connect(who).fund(season, enc.handles[0]!, enc.inputProof));
  }

  const fund = (who: HardhatEthersSigner, season: bigint, amount: bigint) => measure("fund", fundTx(who, season, amount));

  async function prizeOf(season: bigint, who: HardhatEthersSigner): Promise<bigint> {
    const handle = await prizes.prizeOf(season, who.address);
    if (handle === ethers.ZeroHash) return 0n;
    // Through SeasonPrizes, as the web does (the token grants it and the winner access on transfer).
    return fhevm.userDecryptEuint(FhevmType.euint64, handle, address, who);
  }

  /** The contract's share: floor(pot / 10000) * bps (one basis point of the pot, times the place's split). */
  const share = (pot: bigint, bps: number) => (pot / BPS) * BigInt(bps);

  before(async function () {
    const signers = await ethers.getSigners();
    [owner, server, eve] = signers;
    funders = signers.slice(3, 6);
    players = signers.slice(6, 17);
  });

  beforeEach(async function () {
    if (!fhevm.isMock) {
      console.warn("SeasonPrizes tests need the FHEVM mock (hardhat network)");
      this.skip();
    }
    credits = await (await ethers.getContractFactory("ConfidentialSkirmCredits")).deploy(owner.address, FAUCET, 0n);
    creditsAddress = await credits.getAddress();
    prizes = await (await ethers.getContractFactory("SeasonPrizes")).deploy(creditsAddress, server.address, SPLITS);
    address = await prizes.getAddress();
    for (const f of funders) {
      await (await credits.connect(f).claimFaucet()).wait();
      await approve(f);
    }
  });

  after(function () {
    if (report.size === 0) return;
    console.log("\n    SeasonPrizes gas / HCU (FHEVM mock, worst case seen):");
    for (const [label, r] of report) {
      console.log(`      ${label.padEnd(30)} gas ${r.gas.toString().padStart(9)}   HCU ${String(r.hcu).padStart(9)}   depth ${String(r.depth).padStart(8)}`);
    }
  });

  describe("deployment", function () {
    it("records the token, operator and split, and validates them", async function () {
      expect(await prizes.credits()).to.eq(creditsAddress);
      expect(await prizes.operator()).to.eq(server.address);
      expect((await prizes.splits()).map(Number)).to.deep.eq(SPLITS);
      const f = await ethers.getContractFactory("SeasonPrizes");
      await expect(f.deploy(ethers.ZeroAddress, server.address, SPLITS)).to.be.revertedWithCustomError(prizes, "ZeroAddress");
      await expect(f.deploy(creditsAddress, ethers.ZeroAddress, SPLITS)).to.be.revertedWithCustomError(prizes, "ZeroAddress");
      await expect(f.deploy(creditsAddress, server.address, [])).to.be.revertedWithCustomError(prizes, "InvalidSplits");
      await expect(f.deploy(creditsAddress, server.address, [6000, 4001])).to.be.revertedWithCustomError(prizes, "InvalidSplits");
      await expect(f.deploy(creditsAddress, server.address, new Array(11).fill(100))).to.be.revertedWithCustomError(prizes, "InvalidSplits");
    });

    it("lets only the owner change the operator and the split", async function () {
      await expect(prizes.connect(eve).setOperator(eve.address)).to.be.revertedWithCustomError(prizes, "OwnableUnauthorizedAccount");
      await expect(prizes.connect(server).setSplits([10_000])).to.be.revertedWithCustomError(prizes, "OwnableUnauthorizedAccount");
      await expect(prizes.setOperator(ethers.ZeroAddress)).to.be.revertedWithCustomError(prizes, "ZeroAddress");
      await expect(prizes.setOperator(eve.address)).to.emit(prizes, "OperatorSet").withArgs(eve.address);
      await expect(prizes.setSplits([7000, 3000])).to.emit(prizes, "SplitsSet");
      expect((await prizes.splits()).map(Number)).to.deep.eq([7000, 3000]);
    });
  });

  describe("fund", function () {
    it("escrows encrypted contributions from anyone; each funder can read only its own total", async function () {
      const [a, b] = funders as [HardhatEthersSigner, HardhatEthersSigner];
      await expect(fundTx(a, 1n, 100n * UNIT)).to.emit(prizes, "Funded");
      await fund(a, 1n, 50n * UNIT);
      await fund(b, 1n, 25n * UNIT);
      expect(await balanceOf(a)).to.eq(FAUCET - 150n * UNIT);
      expect(await held()).to.eq(175n * UNIT);
      expect((await prizes.getSeason(1n)).contributions).to.eq(3n);
      const mine = await prizes.contributionOf(1n, a.address);
      expect(await fhevm.userDecryptEuint(FhevmType.euint64, mine, address, a)).to.eq(150n * UNIT);
      await expect(fhevm.userDecryptEuint(FhevmType.euint64, mine, address, b)).to.be.rejected;
      // The pool is the contract's alone: no funder, the operator or the owner can read it, nor is it public.
      const pool = await prizes.poolHandle(1n);
      for (const who of [a, b, server, owner]) await expect(fhevm.userDecryptEuint(FhevmType.euint64, pool, address, who)).to.be.rejected;
      await expect(fhevm.publicDecrypt([pool])).to.be.rejected;
    });

    it("adds 0 for a short balance, and rejects season 0", async function () {
      const a = funders[0]!;
      await fund(a, 1n, FAUCET + 1n);
      expect(await balanceOf(a)).to.eq(FAUCET);
      expect(await held()).to.eq(0n);
      await expect(fundTx(a, 0n, UNIT)).to.be.revertedWithCustomError(prizes, "InvalidSeason");
    });

    it("needs the funder's cSKIRM operator approval", async function () {
      await (await credits.connect(eve).claimFaucet()).wait();
      await expect(fundTx(eve, 1n, UNIT)).to.be.reverted;
    });
  });

  describe("payout", function () {
    it("pays the top N their split confidentially; the shares and the carry sum to the pot", async function () {
      const pot = 1_000n * UNIT + 7_777n; // the odd base units make the rounding visible
      await fund(funders[0]!, 1n, 600n * UNIT);
      await fund(funders[1]!, 1n, 400n * UNIT + 7_777n);
      const top = players.slice(0, SPLITS.length);
      await expect(measure("payout (10 places)", prizes.connect(server).payout(1n, top.map((p) => p.address))))
        .to.emit(prizes, "SeasonPaid")
        .withArgs(1n, SPLITS.length);

      let paid = 0n;
      for (const [i, p] of top.entries()) {
        const prize = await prizeOf(1n, p);
        expect(prize, `place ${i + 1}`).to.eq(share(pot, SPLITS[i]!));
        expect(await balanceOf(p)).to.eq(prize);
        paid += prize;
      }
      // Splits sum to 10000: everything but the rounding dust (pot % 10000 base units) is paid.
      expect(pot - paid).to.eq(pot % BPS);
      expect(paid).to.be.at.most((pot * 10_000n) / BPS);
      expect(await held()).to.eq(pot - paid);

      // A winner reads only its own prize.
      const h = await prizes.prizeOf(1n, top[0]!.address);
      for (const who of [top[1]!, server, owner, funders[0]!]) await expect(fhevm.userDecryptEuint(FhevmType.euint64, h, address, who)).to.be.rejected;

      const s = await prizes.getSeason(1n);
      expect(s.paid).to.eq(true);
      expect(s.winners).to.eq(BigInt(SPLITS.length));
      expect(await prizes.winnersOf(1n)).to.deep.eq(top.map((p) => p.address));
    });

    it("keeps the arithmetic exact for a pot whose pot*bps would pass 64 bits", async function () {
      // Mint close to the 64-bit limit straight to a funder (owner mints).
      const big = (1n << 63n) + 12_345n;
      const f = funders[2]!;
      const enc = await fhevm.createEncryptedInput(creditsAddress, owner.address).add64(big).encrypt();
      await (await credits.mint(f.address, enc.handles[0]!, enc.inputProof)).wait();
      await fund(f, 1n, big);
      const top = players.slice(0, 3);
      await (await prizes.connect(server).payout(1n, top.map((p) => p.address))).wait();
      // Only `big` was sent (the funder keeps its faucet credits).
      for (const [i, p] of top.entries()) expect(await prizeOf(1n, p), `place ${i + 1}`).to.eq(share(big, SPLITS[i]!));
    });

    it("carries unpaid places and dust into the next season's payout", async function () {
      await fund(funders[0]!, 1n, 100n * UNIT);
      // Only two places and an unlinked second place: 3000 bps paid, 7000 carried.
      await (await prizes.connect(server).payout(1n, [players[0]!.address, ethers.ZeroAddress])).wait();
      expect(await prizeOf(1n, players[0]!)).to.eq(30n * UNIT);
      expect(await prizes.prizeOf(1n, ethers.ZeroAddress)).to.eq(ethers.ZeroHash);
      expect((await prizes.getSeason(1n)).winners).to.eq(1n);
      expect(await held()).to.eq(70n * UNIT);

      await fund(funders[1]!, 2n, 30n * UNIT);
      await (await prizes.connect(server).payout(2n, [players[1]!.address])).wait();
      expect(await prizeOf(2n, players[1]!)).to.eq(share(100n * UNIT, 3000)); // 30% of (30 + 70 carried)
      expect(await held()).to.eq(70n * UNIT);
    });

    it("pays an empty pool as encrypted zeros and still closes the season", async function () {
      const top = players.slice(0, 3);
      await expect(prizes.connect(server).payout(5n, top.map((p) => p.address))).to.emit(prizes, "SeasonPaid").withArgs(5n, 3n);
      for (const p of top) {
        expect(await prizes.prizeOf(5n, p.address)).to.not.eq(ethers.ZeroHash);
        expect(await prizeOf(5n, p)).to.eq(0n);
      }
      expect((await prizes.getSeason(5n)).paid).to.eq(true);
      // A season with nobody ranked carries everything forward.
      await fund(funders[0]!, 6n, 10n * UNIT);
      await (await prizes.connect(server).payout(6n, [])).wait();
      expect((await prizes.getSeason(6n)).winners).to.eq(0n);
      expect(await held()).to.eq(10n * UNIT);
    });

    it("pays a season once and refuses contributions after it", async function () {
      await fund(funders[0]!, 1n, 10n * UNIT);
      await (await prizes.connect(server).payout(1n, [players[0]!.address])).wait();
      await expect(prizes.connect(server).payout(1n, [players[1]!.address])).to.be.revertedWithCustomError(prizes, "AlreadyPaid").withArgs(1n);
      await expect(fundTx(funders[0]!, 1n, UNIT)).to.be.revertedWithCustomError(prizes, "AlreadyPaid").withArgs(1n);
      expect(await prizeOf(1n, players[1]!)).to.eq(0n);
    });

    it("refuses the same winner twice in one payout, too many places and season 0", async function () {
      const [p, q] = players as [HardhatEthersSigner, HardhatEthersSigner];
      await expect(prizes.connect(server).payout(1n, [p.address, q.address, p.address])).to.be.revertedWithCustomError(prizes, "DuplicateWinner").withArgs(p.address);
      // Two unlinked places are not duplicates.
      const tooMany = players.slice(0, SPLITS.length + 1).map((x) => x.address);
      await expect(prizes.connect(server).payout(1n, tooMany)).to.be.revertedWithCustomError(prizes, "TooManyWinners");
      await expect(prizes.connect(server).payout(0n, [p.address])).to.be.revertedWithCustomError(prizes, "InvalidSeason");
      await (await prizes.connect(server).payout(1n, [ethers.ZeroAddress, ethers.ZeroAddress, p.address])).wait();
      expect((await prizes.getSeason(1n)).winners).to.eq(1n);
    });

    it("is operator-only", async function () {
      await fund(funders[0]!, 1n, 10n * UNIT);
      for (const who of [eve, owner, players[0]!]) {
        await expect(prizes.connect(who).payout(1n, [who.address])).to.be.revertedWithCustomError(prizes, "NotOperator").withArgs(who.address);
      }
      expect((await prizes.getSeason(1n)).paid).to.eq(false);
    });
  });
});
