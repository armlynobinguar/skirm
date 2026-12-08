import { FhevmType } from "@fhevm/hardhat-plugin";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { expect } from "chai";
import type { ContractTransactionResponse, TransactionReceipt } from "ethers";
import { ethers, fhevm } from "hardhat";

import { checkSealedBracket, sealedBracket, sealedBracketOrder, sealedPrizeSplit } from "../../shared/src/sealed-tournament";
import type { ConfidentialSkirmCredits, SealedTournament } from "../types";

const UNIT = 10n ** 6n; // cSKIRM has 6 decimals
const FAUCET = 1_000n * UNIT;
const FEE = 25n * UNIT;
const DAY = 24n * 60n * 60n;
const STALE = 30n * DAY;
const Status = { None: 0n, Open: 1n, Seeding: 2n, Running: 3n, Done: 4n, Cancelled: 5n };

const tournamentKey = (offchainId: string) => ethers.keccak256(ethers.toUtf8Bytes(offchainId));
const ID = tournamentKey("trn_sealed_1");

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

describe("SealedTournament", function () {
  let owner: HardhatEthersSigner;
  let server: HardhatEthersSigner;
  let players: HardhatEthersSigner[];
  let broke: HardhatEthersSigner;
  let eve: HardhatEthersSigner;
  let brokeMore: HardhatEthersSigner[];
  let credits: ConfidentialSkirmCredits;
  let creditsAddress: string;
  let tour: SealedTournament;
  let address: string;

  async function balanceOf(who: HardhatEthersSigner): Promise<bigint> {
    const handle = await credits.confidentialBalanceOf(who.address);
    if (handle === ethers.ZeroHash) return 0n;
    return fhevm.userDecryptEuint(FhevmType.euint64, handle, creditsAddress, who);
  }

  async function approve(who: HardhatEthersSigner) {
    const until = (await time.latest()) + 7 * 24 * 3600;
    await (await credits.connect(who).setOperator(address, until)).wait();
  }

  async function create(size = 4, fee = FEE, id = ID) {
    const closes = BigInt(await time.latest()) + DAY;
    await measure("createTournament", tour.connect(server).createTournament(id, size, fee, closes));
    return closes;
  }

  async function fill(who: HardhatEthersSigner[], id = ID) {
    for (const p of who) await measure("register (pays the fee)", tour.connect(p).register(id));
  }

  async function seed(id = ID): Promise<bigint> {
    await measure("closeRegistration (draws the seed)", tour.connect(eve).closeRegistration(id));
    const res = await fhevm.publicDecrypt([...(await tour.seedHandles(id))]);
    await measure("finalizeSeed (KMS proof, bracket)", tour.connect(eve).finalizeSeed(id, res.abiEncodedClearValues, res.decryptionProof));
    return (await tour.getTournament(id)).seed;
  }

  /** Plays the whole bracket, the host (even feeder) always winning, as the operator. */
  async function playOut(id = ID) {
    const t = await tour.getTournament(id);
    const rounds = Number(await tour.roundsOf(t.size));
    for (let r = 1; r <= rounds; r++) {
      for (let s = 0; s < Number(t.size) >> r; s++) {
        const [a] = await tour.matchPlayers(id, r, s);
        await measure(r === rounds ? "recordResult (final, pays prizes)" : "recordResult", tour.connect(server).recordResult(id, r, s, a));
      }
    }
  }

  before(async function () {
    const signers = await ethers.getSigners();
    [owner, server, eve, broke] = signers;
    players = signers.slice(4, 12);
    brokeMore = signers.slice(12, 14);
  });

  beforeEach(async function () {
    if (!fhevm.isMock) {
      console.warn("SealedTournament tests need the FHEVM mock (hardhat network)");
      this.skip();
    }
    credits = await (await ethers.getContractFactory("ConfidentialSkirmCredits")).deploy(owner.address, FAUCET, 0n);
    creditsAddress = await credits.getAddress();
    tour = await (await ethers.getContractFactory("SealedTournament")).deploy(creditsAddress, server.address);
    address = await tour.getAddress();
    for (const p of players) {
      await (await credits.connect(p).claimFaucet()).wait();
      await approve(p);
    }
    for (const b of [broke, ...brokeMore]) await approve(b); // approved, but holding no cSKIRM
  });

  after(function () {
    if (report.size === 0) return;
    console.log("\n    SealedTournament gas / HCU (FHEVM mock, worst case seen):");
    for (const [label, r] of report) {
      console.log(`      ${label.padEnd(36)} gas ${r.gas.toString().padStart(9)}   HCU ${String(r.hcu).padStart(9)}   depth ${String(r.depth).padStart(8)}`);
    }
  });

  describe("deployment and operator", function () {
    it("records the token and operator, validates them, and lets only the owner change the operator", async function () {
      expect(await tour.credits()).to.eq(creditsAddress);
      expect(await tour.operator()).to.eq(server.address);
      const f = await ethers.getContractFactory("SealedTournament");
      await expect(f.deploy(ethers.ZeroAddress, server.address)).to.be.revertedWithCustomError(tour, "ZeroAddress");
      await expect(f.deploy(creditsAddress, ethers.ZeroAddress)).to.be.revertedWithCustomError(tour, "ZeroAddress");
      await expect(tour.connect(eve).setOperator(eve.address)).to.be.revertedWithCustomError(tour, "OwnableUnauthorizedAccount");
      await expect(tour.connect(owner).setOperator(eve.address)).to.emit(tour, "OperatorSet").withArgs(eve.address);
    });

    it("lets only the operator create, with a valid size, fee and window, once per id", async function () {
      const closes = BigInt(await time.latest()) + DAY;
      await expect(tour.connect(eve).createTournament(ID, 4, FEE, closes)).to.be.revertedWithCustomError(tour, "NotOperator");
      await expect(tour.connect(server).createTournament(ethers.ZeroHash, 4, FEE, closes)).to.be.revertedWithCustomError(tour, "InvalidId");
      await expect(tour.connect(server).createTournament(ID, 6, FEE, closes)).to.be.revertedWithCustomError(tour, "InvalidSize");
      await expect(tour.connect(server).createTournament(ID, 4, 100_001n * UNIT, closes)).to.be.revertedWithCustomError(tour, "InvalidFee");
      await expect(tour.connect(server).createTournament(ID, 4, FEE, 1n)).to.be.revertedWithCustomError(tour, "InvalidCloseTime");
      await expect(tour.connect(server).createTournament(ID, 4, FEE, closes + 31n * DAY)).to.be.revertedWithCustomError(tour, "InvalidCloseTime");
      await expect(tour.connect(server).createTournament(ID, 4, FEE, closes)).to.emit(tour, "TournamentCreated").withArgs(ID, 4, FEE, closes);
      await expect(tour.connect(server).createTournament(ID, 4, FEE, closes)).to.be.revertedWithCustomError(tour, "TournamentExists");
      const t = await tour.getTournament(ID);
      expect(t.status).to.eq(Status.Open);
      expect(t.size).to.eq(4n);
      expect(t.entryFee).to.eq(FEE);
    });
  });

  describe("registration", function () {
    it("takes the fee into escrow by confidential transfer; the entrant can decrypt what arrived", async function () {
      await create();
      await expect(tour.connect(players[0]!).register(ID)).to.emit(tour, "Registered");
      expect(await balanceOf(players[0]!)).to.eq(FAUCET - FEE);
      const [registered, , , transferred, paidOk] = await tour.entryOf(ID, players[0]!.address);
      expect(registered).to.eq(true);
      expect(await fhevm.userDecryptEuint(FhevmType.euint64, transferred, address, players[0]!)).to.eq(FEE);
      expect(await fhevm.userDecryptEbool(paidOk, address, players[0]!)).to.eq(true);
      // Nobody else can read it.
      await expect(fhevm.userDecryptEuint(FhevmType.euint64, transferred, address, eve)).to.be.rejected;
    });

    it("reverts a double registration, a full field, and a late one", async function () {
      await create();
      await tour.connect(players[0]!).register(ID);
      await expect(tour.connect(players[0]!).register(ID)).to.be.revertedWithCustomError(tour, "AlreadyRegistered");
      await fill(players.slice(1, 4));
      await expect(tour.connect(players[4]!).register(ID)).to.be.revertedWithCustomError(tour, "TournamentFull");

      const late = tournamentKey("trn_late");
      const closes = await create(4, FEE, late);
      await time.increaseTo(closes);
      await expect(tour.connect(players[0]!).register(late)).to.be.revertedWithCustomError(tour, "RegistrationClosed");
      await expect(tour.connect(players[0]!).register(tournamentKey("nope"))).to.be.revertedWithCustomError(tour, "UnknownTournament");
    });

    it("reverts without the cSKIRM operator approval", async function () {
      await create();
      await (await credits.connect(players[0]!).setOperator(address, 0)).wait();
      await expect(tour.connect(players[0]!).register(ID)).to.be.reverted;
    });
  });

  describe("seeding", function () {
    it("closes only when full, draws a seed nobody can read before the reveal, and builds the bracket from it", async function () {
      await create();
      await fill(players.slice(0, 3));
      await expect(tour.closeRegistration(ID)).to.be.revertedWithCustomError(tour, "NotFull");
      await fill([players[3]!]);
      await expect(tour.connect(eve).closeRegistration(ID)).to.emit(tour, "SeedDrawn");
      expect((await tour.getTournament(ID)).status).to.eq(Status.Seeding);
      const handles = [...(await tour.seedHandles(ID))];
      expect(handles).to.have.length(2); // the seed and the paid mask
      // Not on anyone's ACL: the operator and the players cannot user-decrypt the seed.
      await expect(fhevm.userDecryptEuint(FhevmType.euint64, handles[0]!, address, server)).to.be.rejected;

      const res = await fhevm.publicDecrypt(handles);
      await expect(tour.finalizeSeed(ID, res.abiEncodedClearValues, res.decryptionProof)).to.emit(tour, "SeedRevealed");
      const t = await tour.getTournament(ID);
      const seed = t.seed;
      expect(t.status).to.eq(Status.Running);
      const entrants = [...(await tour.entrantsOf(ID))];
      const bracket = [...(await tour.bracketOf(ID))];
      expect(entrants).to.deep.eq(players.slice(0, 4).map((p) => p.address));
      // The shared TS shuffle gives the same bracket, and the browser check accepts it.
      expect(bracket).to.deep.eq(sealedBracket(seed, entrants));
      expect(checkSealedBracket(seed, entrants, bracket).ok).to.eq(true);
      const [a, b] = await tour.matchPlayers(ID, 1, 0);
      expect([a, b]).to.deep.eq(bracket.slice(0, 2));
      for (const p of players.slice(0, 4)) expect((await tour.entryOf(ID, p.address)).paid).to.eq(true);
    });

    it("rejects a forged seed and a second finalize", async function () {
      await create();
      await fill(players.slice(0, 4));
      await tour.closeRegistration(ID);
      const handles = [...(await tour.seedHandles(ID))];
      const res = await fhevm.publicDecrypt(handles);
      const forged = ethers.AbiCoder.defaultAbiCoder().encode(["uint256", "uint256"], [12345n, 15n]);
      await expect(tour.finalizeSeed(ID, forged, res.decryptionProof)).to.be.reverted;
      await expect(tour.finalizeSeed(ID, "0x1234", res.decryptionProof)).to.be.revertedWithCustomError(tour, "BadClearValues");
      await tour.finalizeSeed(ID, res.abiEncodedClearValues, res.decryptionProof);
      await expect(tour.finalizeSeed(ID, res.abiEncodedClearValues, res.decryptionProof)).to.be.revertedWithCustomError(tour, "WrongStatus");
    });

    it("runs the same Fisher-Yates as the shared TS for many seeds and every size", async function () {
      const seeds = [0n, 1n, 42n, 2n ** 63n, 2n ** 64n - 1n, 0x9e3779b97f4a7c15n, 123456789012345n];
      for (const s of seeds) {
        for (const n of [4, 8, 16]) {
          const onChain = (await tour.shuffle(s, n)).map(Number);
          expect(onChain).to.deep.eq(sealedBracketOrder(s, n));
        }
      }
    });

    it("seeds a free tournament from the seed alone (no paid mask)", async function () {
      await create(4, 0n);
      await fill(players.slice(0, 4));
      const s = await seed();
      expect([...(await tour.seedHandles(ID))]).to.have.length(1);
      expect([...(await tour.bracketOf(ID))]).to.deep.eq(sealedBracket(s, players.slice(0, 4).map((p) => p.address)));
      expect(await balanceOf(players[0]!)).to.eq(FAUCET);
    });
  });

  describe("results and prizes", function () {
    it("records results along the bracket and pays 70/30 by confidential transfer at the final", async function () {
      await create();
      await fill(players.slice(0, 4));
      const s = await seed();
      const bracket = sealedBracket(s, players.slice(0, 4).map((p) => p.address));
      const signer = (a: string) => players.find((p) => p.address === a)!;

      await expect(tour.connect(server).recordResult(ID, 2, 0, bracket[0]!)).to.be.revertedWithCustomError(tour, "MatchNotReady");
      await expect(tour.connect(server).recordResult(ID, 1, 0, bracket[2]!)).to.be.revertedWithCustomError(tour, "NotInMatch");
      await expect(tour.connect(server).recordResult(ID, 1, 2, bracket[0]!)).to.be.revertedWithCustomError(tour, "InvalidMatch");
      await expect(tour.connect(server).recordResult(ID, 3, 0, bracket[0]!)).to.be.revertedWithCustomError(tour, "InvalidMatch");
      await expect(tour.connect(eve).recordResult(ID, 1, 0, bracket[0]!)).to.be.revertedWithCustomError(tour, "NotOperator");

      await expect(tour.connect(server).recordResult(ID, 1, 0, bracket[1]!))
        .to.emit(tour, "ResultRecorded")
        .withArgs(ID, 1, 0, bracket[1]!, bracket[0]!);
      await expect(tour.connect(server).recordResult(ID, 1, 0, bracket[1]!)).to.be.revertedWithCustomError(tour, "AlreadyRecorded");
      await tour.connect(server).recordResult(ID, 1, 1, bracket[2]!);
      expect(await tour.matchPlayers(ID, 2, 0)).to.deep.eq([bracket[1]!, bracket[2]!]);
      await measure("recordResult (final, pays prizes)", tour.connect(server).recordResult(ID, 2, 0, bracket[2]!));

      const t = await tour.getTournament(ID);
      expect(t.status).to.eq(Status.Done);
      expect(t.champion).to.eq(bracket[2]);
      expect(t.runnerUp).to.eq(bracket[1]);
      const pool = 4n * FEE;
      const split = sealedPrizeSplit(pool);
      expect(await balanceOf(signer(bracket[2]!))).to.eq(FAUCET - FEE + split.champion);
      expect(await balanceOf(signer(bracket[1]!))).to.eq(FAUCET - FEE + split.runnerUp);
      expect(await balanceOf(signer(bracket[0]!))).to.eq(FAUCET - FEE);
      // Each prize decrypts for its recipient only.
      const [, , , , , prize] = await tour.entryOf(ID, bracket[2]!);
      expect(await fhevm.userDecryptEuint(FhevmType.euint64, prize, address, signer(bracket[2]!))).to.eq(split.champion);
      await expect(fhevm.userDecryptEuint(FhevmType.euint64, prize, address, signer(bracket[1]!))).to.be.rejected;
      await expect(tour.connect(server).recordResult(ID, 1, 0, bracket[0]!)).to.be.revertedWithCustomError(tour, "WrongStatus");
    });

    it("plays out an 8-player bracket round by round", async function () {
      await create(8);
      await fill(players.slice(0, 8));
      await seed();
      await playOut();
      const t = await tour.getTournament(ID);
      expect(t.status).to.eq(Status.Done);
      const bracket = [...(await tour.bracketOf(ID))];
      expect(t.champion).to.eq(bracket[0]); // the host always won
      expect(t.runnerUp).to.eq(bracket[4]);
    });

    it("never lets an unpaid entrant beat a paid one; the pool is only what arrived", async function () {
      await create();
      await fill([...players.slice(0, 3), broke]);
      expect(await balanceOf(broke)).to.eq(0n);
      const s = await seed();
      expect((await tour.entryOf(ID, broke.address)).paid).to.eq(false);
      expect((await tour.entryOf(ID, players[0]!.address)).paid).to.eq(true);
      const bracket = sealedBracket(s, [...players.slice(0, 3), broke].map((p) => p.address));
      const pos = bracket.indexOf(broke.address);
      const slot = pos >> 1;
      const rival = bracket[pos ^ 1]!;
      await expect(tour.connect(server).recordResult(ID, 1, slot, broke.address)).to.be.revertedWithCustomError(tour, "UnpaidCannotWin");
      await tour.connect(server).recordResult(ID, 1, slot, rival);
      const other = slot ^ 1;
      const [oa] = await tour.matchPlayers(ID, 1, other);
      await tour.connect(server).recordResult(ID, 1, other, oa);
      const [fa] = await tour.matchPlayers(ID, 2, 0);
      await tour.connect(server).recordResult(ID, 2, 0, fa);
      const t = await tour.getTournament(ID);
      const champ = players.find((p) => p.address === t.champion)!;
      // The pool is the three fees that arrived.
      expect(await balanceOf(champ)).to.eq(FAUCET - FEE + sealedPrizeSplit(3n * FEE).champion);
    });

    it("gives the champion the whole pool when the runner-up never paid", async function () {
      await create();
      await fill([players[0]!, broke, ...brokeMore]);
      await seed();
      await playOutPaidFirst();
      const t = await tour.getTournament(ID);
      expect(t.champion).to.eq(players[0]!.address); // the only paid entrant beats every unpaid one
      expect((await tour.entryOf(ID, t.runnerUp)).paid).to.eq(false);
      expect(await balanceOf(players[0]!)).to.eq(FAUCET - FEE + sealedPrizeSplit(FEE, false).champion);
      expect((await tour.entryOf(ID, t.runnerUp)).prize).to.eq(ethers.ZeroHash);
    });
  });

  /** Plays out the bracket with the paid side winning when only one side paid, else the host. */
  async function playOutPaidFirst(id = ID) {
    const t = await tour.getTournament(id);
    const rounds = Number(await tour.roundsOf(t.size));
    for (let r = 1; r <= rounds; r++) {
      for (let s = 0; s < Number(t.size) >> r; s++) {
        const [a, b] = await tour.matchPlayers(id, r, s);
        const paidB = (await tour.entryOf(id, b)).paid;
        const paidA = (await tour.entryOf(id, a)).paid;
        await tour.connect(server).recordResult(id, r, s, paidB && !paidA ? b : a);
      }
    }
  }

  describe("cancel and refund", function () {
    it("lets the operator cancel and refunds each entrant once", async function () {
      await create();
      await fill(players.slice(0, 2));
      await expect(tour.connect(eve).cancel(ID)).to.be.revertedWithCustomError(tour, "NotCancellable");
      await expect(tour.connect(eve).refund(ID, players[0]!.address)).to.be.revertedWithCustomError(tour, "WrongStatus");
      await expect(tour.connect(server).cancel(ID)).to.emit(tour, "TournamentCancelled");
      await expect(tour.connect(eve).refund(ID, players[0]!.address)).to.emit(tour, "Refunded");
      expect(await balanceOf(players[0]!)).to.eq(FAUCET);
      await expect(tour.connect(eve).refund(ID, players[0]!.address)).to.be.revertedWithCustomError(tour, "AlreadyRefunded");
      await expect(tour.connect(eve).refund(ID, eve.address)).to.be.revertedWithCustomError(tour, "NotAnEntrant");
      await expect(tour.connect(server).cancel(ID)).to.be.revertedWithCustomError(tour, "WrongStatus");
    });

    it("lets anyone cancel an unfilled tournament after registration, or a stale one after the draw", async function () {
      const closes = await create();
      await fill(players.slice(0, 1));
      await time.increaseTo(closes);
      await expect(tour.connect(eve).cancel(ID)).to.emit(tour, "TournamentCancelled");

      const stale = tournamentKey("trn_stale");
      await create(4, FEE, stale);
      await fill(players.slice(0, 4), stale);
      await seed(stale);
      await expect(tour.connect(eve).cancel(stale)).to.be.revertedWithCustomError(tour, "NotCancellable");
      await time.increase(STALE);
      await tour.connect(eve).cancel(stale);
      await tour.connect(eve).refund(stale, players[3]!.address);
      expect(await balanceOf(players[3]!)).to.eq(FAUCET);
    });

    it("cannot cancel a finished tournament", async function () {
      await create();
      await fill(players.slice(0, 4));
      await seed();
      await playOut();
      await expect(tour.connect(server).cancel(ID)).to.be.revertedWithCustomError(tour, "WrongStatus");
    });
  });
});
