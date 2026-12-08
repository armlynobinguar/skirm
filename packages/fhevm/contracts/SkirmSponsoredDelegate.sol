// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";

/**
 * @title SkirmSponsoredDelegate
 * @notice EIP-7702 delegate that lets skirm's sponsor pay the gas for a player's call while the
 * player's own EOA stays `msg.sender`. NOT DEPLOYED YET (see docs/gas-sponsorship.md).
 *
 * Why 7702 and not a forwarder or a 4337 smart account: the deployed FHEVM contracts bind every
 * encrypted input proof to (contract, msg.sender), grant ACL to msg.sender and check ERC-7984 operator
 * approvals against msg.sender. A sponsored call has to reach them from the player's address itself.
 * With 7702 the player's EOA runs this code: the sponsor sends a transaction to the EOA, `execute`
 * checks the player's EIP-712 signature over the exact call and the EOA calls the game contract.
 *
 * Safety, kept minimal on purpose:
 * - Only a signature by the EOA itself (address(this) under delegation) authorizes a call. The
 *   domain binds the chain id and the EOA (verifyingContract = address(this)), so a signature can not
 *   be replayed on another chain or for another account.
 * - One nonce per account, consumed on success, plus a deadline: each signature runs at most once.
 * - Calls carry no ETH (the sponsor pays gas, never value) and can not target the account itself.
 * - A failed inner call reverts the whole transaction, so the nonce is only spent by a call that ran.
 * - The nonce lives in ERC-7201 namespaced storage: the code runs in the EOA's storage, which other
 *   delegates the player might use later share.
 * Anyone can submit a signed call (the relayer is not trusted for anything but paying gas); a
 * front-runner only pays the gas for the call the player asked for.
 */
contract SkirmSponsoredDelegate is EIP712 {
    /// @custom:storage-location erc7201:skirm.sponsored-delegate
    struct DelegateStorage {
        uint256 nonce;
    }

    // keccak256(abi.encode(uint256(keccak256("skirm.sponsored-delegate")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 public constant STORAGE_SLOT = 0x92a31a81014b7e6d12e2a4eb0669359384ec69339ad1c76dec317031b574f300;

    bytes32 public constant CALL_TYPEHASH =
        keccak256("SponsoredCall(address target,bytes data,uint256 nonce,uint256 deadline)");

    event SponsoredCall(address indexed target, bytes4 indexed selector, uint256 nonce);

    error Expired();
    error BadSignature();
    error SelfCall();
    error CallFailed(bytes reason);

    constructor() EIP712("SkirmSponsoredDelegate", "1") {}

    /// @notice The account's next nonce (read on the delegated EOA).
    function nonce() external view returns (uint256) {
        return _layout().nonce;
    }

    /**
     * @notice Runs `target.call(data)` from this account, if the account signed exactly this call.
     * @param signature the account's EIP-712 signature of SponsoredCall(target, data, nonce, deadline)
     */
    function execute(address target, bytes calldata data, uint256 deadline, bytes calldata signature)
        external
        returns (bytes memory result)
    {
        if (block.timestamp > deadline) revert Expired();
        if (target == address(this)) revert SelfCall();
        DelegateStorage storage s = _layout();
        uint256 n = s.nonce;
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(CALL_TYPEHASH, target, keccak256(data), n, deadline)));
        (address signer, ECDSA.RecoverError err, ) = ECDSA.tryRecover(digest, signature);
        if (err != ECDSA.RecoverError.NoError || signer != address(this)) revert BadSignature();
        s.nonce = n + 1;
        bool ok;
        (ok, result) = target.call(data);
        if (!ok) revert CallFailed(result);
        emit SponsoredCall(target, bytes4(data), n);
    }

    /// @notice A delegated EOA must still accept plain ETH (a faucet drip, a refund).
    receive() external payable {}

    function _layout() private pure returns (DelegateStorage storage s) {
        bytes32 slot = STORAGE_SLOT;
        assembly {
            s.slot := slot
        }
    }
}
