import { FhevmType } from "@fhevm/hardhat-plugin";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import type { Authorization, HDNodeWallet } from "ethers";

import type { ConfidentialSkirmCredits, SkirmSponsoredDelegate } from "../types";

// EIP-7702 sponsored calls on the hardhat network (osaka, so type-4 transactions are live) with the
// FHEVM mock. The player is a fresh key that never holds ETH: every transaction below is paid by the
// sponsor, yet the game contracts see the player as msg.sender (input proofs, ACL, operators).

const FAUCET_AMOUNT = 1_000n * 10n ** 6n;
const CALL_TYPES = {
  SponsoredCall: [
    { name: "target", type: "address" },
    { name: "data", type: "bytes" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};

describe("SkirmSponsoredDelegate (EIP-7702)", function () {
  let owner: HardhatEthersSigner;
  let sponsor: HardhatEthersSigner;
  let bob: HardhatEthersSigner;
  let player: HDNodeWallet;
  let delegate: SkirmSponsoredDelegate;
  let delegateAddress: string;
  let token: ConfidentialSkirmCredits;
  let tokenAddress: string;
  let chainId: bigint;

  async function signCall(signer: HDNodeWallet, account: string, target: string, data: string, nonce: bigint, deadline: bigint) {
    const domain = { name: "SkirmSponsoredDelegate", version: "1", chainId, verifyingContract: account };
    return signer.signTypedData(domain, CALL_TYPES, { target, data, nonce, deadline });
  }

  async function authorize(signer: HDNodeWallet, to = delegateAddress): Promise<Authorization> {
    const nonce = await ethers.provider.getTransactionCount(signer.address);
    return signer.authorize({ address: to, nonce, chainId });
  }

  /** The player's account seen through the delegate ABI. */
  function account(addr = player.address): SkirmSponsoredDelegate {
    return delegate.attach(addr) as SkirmSponsoredDelegate;
  }

  async function deadline(): Promise<bigint> {
    return BigInt(await time.latest()) + 600n;
  }

  /** Sponsor sends execute(...) to the player's EOA, with the 7702 authorization when given. */
  async function sponsored(target: string, data: string, opts: { auth?: Authorization; sig?: string; dl?: bigint; nonce?: bigint } = {}) {
    const dl = opts.dl ?? (await deadline());
    const nonce = opts.nonce ?? (opts.auth ? 0n : await account().nonce());
    const sig = opts.sig ?? (await signCall(player, player.address, target, data, nonce, dl));
    const calldata = delegate.interface.encodeFunctionData("execute", [target, data, dl, sig]);
    return sponsor.sendTransaction({
      to: player.address,
      data: calldata,
      gasLimit: 3_000_000n,
      ...(opts.auth ? { type: 4, authorizationList: [opts.auth] } : {}),
    });
  }

  before(async function () {
    [owner, sponsor, bob] = await ethers.getSigners();
    chainId = (await ethers.provider.getNetwork()).chainId;
  });

  beforeEach(async function () {
    if (!fhevm.isMock) {
      console.warn("SkirmSponsoredDelegate tests need the FHEVM mock (hardhat network)");
      this.skip();
    }
    delegate = await (await ethers.getContractFactory("SkirmSponsoredDelegate")).deploy();
    delegateAddress = await delegate.getAddress();
    token = await (await ethers.getContractFactory("ConfidentialSkirmCredits")).deploy(owner.address, FAUCET_AMOUNT, 86_400n);
    tokenAddress = await token.getAddress();
    player = ethers.Wallet.createRandom().connect(ethers.provider);
  });

  it("stores the nonce in the ERC-7201 slot it declares", async function () {
    const expected =
      BigInt(ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["uint256"], [BigInt(ethers.id("skirm.sponsored-delegate")) - 1n]))) &
      ~0xffn;
    expect(BigInt(await delegate.STORAGE_SLOT())).to.eq(expected);
    expect(await delegate.CALL_TYPEHASH()).to.eq(ethers.id("SponsoredCall(address target,bytes data,uint256 nonce,uint256 deadline)"));
  });

  it("delegates a fresh EOA and claims the cSKIRM faucet as the player, gas paid by the sponsor", async function () {
    expect(await ethers.provider.getBalance(player.address)).to.eq(0n);
    const data = token.interface.encodeFunctionData("claimFaucet");
    const tx = await sponsored(tokenAddress, data, { auth: await authorize(player) });
    await expect(tx).to.emit(token, "FaucetClaimed").withArgs(player.address, FAUCET_AMOUNT);

    expect(await ethers.provider.getCode(player.address)).to.eq(ethers.concat(["0xef0100", delegateAddress]).toLowerCase());
    expect(await ethers.provider.getBalance(player.address)).to.eq(0n);
    expect(await account().nonce()).to.eq(1n);
    // The nonce is readable straight from storage (the server does this before delegation too).
    expect(BigInt(await ethers.provider.getStorage(player.address, await delegate.STORAGE_SLOT()))).to.eq(1n);

    const handle = await token.confidentialBalanceOf(player.address);
    expect(await fhevm.userDecryptEuint(FhevmType.euint64, handle, tokenAddress, player)).to.eq(FAUCET_AMOUNT);
  });

  it("keeps the player as msg.sender for encrypted inputs bound to (contract, player)", async function () {
    await sponsored(tokenAddress, token.interface.encodeFunctionData("claimFaucet"), { auth: await authorize(player) });

    // The input proof is made for the player, exactly like a self-sent transaction.
    const enc = await fhevm.createEncryptedInput(tokenAddress, player.address).add64(250n * 10n ** 6n).encrypt();
    const data = token.interface.encodeFunctionData("confidentialTransfer(address,bytes32,bytes)", [bob.address, enc.handles[0], enc.inputProof]);
    await (await sponsored(tokenAddress, data)).wait();

    const bobHandle = await token.confidentialBalanceOf(bob.address);
    expect(await fhevm.userDecryptEuint(FhevmType.euint64, bobHandle, tokenAddress, bob)).to.eq(250n * 10n ** 6n);
    const mine = await token.confidentialBalanceOf(player.address);
    expect(await fhevm.userDecryptEuint(FhevmType.euint64, mine, tokenAddress, player)).to.eq(750n * 10n ** 6n);
    expect(await account().nonce()).to.eq(2n);
  });

  it("records operator approvals for the player's own address", async function () {
    await sponsored(tokenAddress, token.interface.encodeFunctionData("claimFaucet"), { auth: await authorize(player) });
    const until = BigInt(await time.latest()) + 3600n;
    await (await sponsored(tokenAddress, token.interface.encodeFunctionData("setOperator", [bob.address, until]))).wait();
    expect(await token.isOperator(player.address, bob.address)).to.eq(true);
    expect(await token.isOperator(sponsor.address, bob.address)).to.eq(false);
  });

  it("rejects a call signed by anyone but the account", async function () {
    await sponsored(tokenAddress, token.interface.encodeFunctionData("claimFaucet"), { auth: await authorize(player) });
    const data = token.interface.encodeFunctionData("setOperator", [bob.address, 1n]);
    const dl = await deadline();
    const stranger = ethers.Wallet.createRandom();
    const sig = await signCall(stranger as unknown as HDNodeWallet, player.address, tokenAddress, data, 1n, dl);
    await expect(sponsored(tokenAddress, data, { sig, dl })).to.be.revertedWithCustomError(delegate, "BadSignature");
    await expect(sponsored(tokenAddress, data, { sig: "0x1234", dl })).to.be.revertedWithCustomError(delegate, "BadSignature");
  });

  it("rejects a signature over different calldata, target or nonce", async function () {
    await sponsored(tokenAddress, token.interface.encodeFunctionData("claimFaucet"), { auth: await authorize(player) });
    const dl = await deadline();
    const signed = token.interface.encodeFunctionData("setOperator", [bob.address, 1n]);
    const sig = await signCall(player, player.address, tokenAddress, signed, 1n, dl);
    const swapped = token.interface.encodeFunctionData("setOperator", [sponsor.address, 1n]);
    await expect(sponsored(tokenAddress, swapped, { sig, dl })).to.be.revertedWithCustomError(delegate, "BadSignature");
    await expect(sponsored(delegateAddress, signed, { sig, dl })).to.be.revertedWithCustomError(delegate, "BadSignature");
    const stale = await signCall(player, player.address, tokenAddress, signed, 0n, dl);
    await expect(sponsored(tokenAddress, signed, { sig: stale, dl })).to.be.revertedWithCustomError(delegate, "BadSignature");
  });

  it("runs each signature once (replay fails after the nonce moves)", async function () {
    const auth = await authorize(player);
    const data = token.interface.encodeFunctionData("claimFaucet");
    const dl = await deadline();
    const sig = await signCall(player, player.address, tokenAddress, data, 0n, dl);
    await (await sponsored(tokenAddress, data, { auth, sig, dl })).wait();
    await expect(sponsored(tokenAddress, data, { sig, dl, nonce: 0n })).to.be.revertedWithCustomError(delegate, "BadSignature");
  });

  it("rejects expired calls and calls to the account itself", async function () {
    await sponsored(tokenAddress, token.interface.encodeFunctionData("claimFaucet"), { auth: await authorize(player) });
    const data = token.interface.encodeFunctionData("setOperator", [bob.address, 1n]);
    const past = BigInt(await time.latest()) - 1n;
    await expect(sponsored(tokenAddress, data, { dl: past })).to.be.revertedWithCustomError(delegate, "Expired");
    const self = delegate.interface.encodeFunctionData("nonce");
    await expect(sponsored(player.address, self)).to.be.revertedWithCustomError(delegate, "SelfCall");
  });

  it("does not accept a signature made for another chain", async function () {
    const auth = await authorize(player);
    const data = token.interface.encodeFunctionData("claimFaucet");
    const dl = await deadline();
    const domain = { name: "SkirmSponsoredDelegate", version: "1", chainId: 11155111n, verifyingContract: player.address };
    const sig = await player.signTypedData(domain, CALL_TYPES, { target: tokenAddress, data, nonce: 0n, deadline: dl });
    await expect(sponsored(tokenAddress, data, { auth, sig, dl })).to.be.revertedWithCustomError(delegate, "BadSignature");
  });

  it("bubbles a failing game call up and keeps the nonce", async function () {
    const data = token.interface.encodeFunctionData("claimFaucet");
    await sponsored(tokenAddress, data, { auth: await authorize(player) });
    // A second claim inside the cooldown reverts in the token, so the whole transaction reverts.
    await expect(sponsored(tokenAddress, data)).to.be.revertedWithCustomError(delegate, "CallFailed");
    expect(await account().nonce()).to.eq(1n);
  });

  it("accepts plain ETH once delegated", async function () {
    await sponsored(tokenAddress, token.interface.encodeFunctionData("claimFaucet"), { auth: await authorize(player) });
    await (await sponsor.sendTransaction({ to: player.address, value: 1n })).wait();
    expect(await ethers.provider.getBalance(player.address)).to.eq(1n);
  });
});
