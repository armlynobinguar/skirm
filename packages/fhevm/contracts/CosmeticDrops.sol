// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title CosmeticDrops
/// @author skirm
/// @notice Earned cosmetic drops whose rarity is drawn with on-chain FHE randomness and sealed until
///         the player opens them. A drop is earned by playing (the game server grants one on every
///         5th ranked win); it is never sold, and nothing here takes payment. The rarity is decided
///         by the FHEVM coprocessor in the grant transaction and stored as a ciphertext only the
///         player can decrypt: skirm, the operator and everyone else learn it only if the player
///         opens the drop, which makes it public with a KMS proof so the server can grant the item.
///         A player who never opens it keeps the rarity to themselves for good.
/// @dev Flow.
///      1. `grant(dropId, player)` (operator): draws one uniform 8-bit roll (`FHE.randEuint8`) and maps
///         it to a rarity under FHE with the public thresholds below (a select chain on encrypted
///         comparisons). Both ciphertexts are stored; the ACL holds this contract and the player only.
///         `dropId` is keccak256("skirm-drop:<accountId>:ranked-wins:<n>"), so one milestone can
///         never earn two drops (a known id reverts).
///      2. Peek: the player user-decrypts `rarityHandle(dropId)` (and the roll, if curious). Nothing
///         changes on chain and nobody else learns anything.
///      3. `claim(dropId)` (the player): opens the roll and the rarity for public decryption.
///      4. `finalizeClaim(dropId, cleartexts, proof)` (anyone): checks the KMS proof for both values,
///         checks the rarity is `rarityOf(roll)` (the encrypted mapping matched the published table)
///         and stores them; `Claimed` is what the server grants the item on.
///
///      Odds. The roll is uniform over 0..255; rarity i covers WEIGHT_i consecutive rolls:
///      Common 160/256 (62.5%), Rare 64/256 (25%), Epic 24/256 (9.375%), Legendary 8/256 (3.125%).
///      `rarityOf` is the same mapping in plaintext, `odds()` returns the table, and every claimed
///      drop stores its roll, so anyone can recheck the rarity it got.
///
///      Trust model. The operator chooses who gets a drop and when, never what is in it: the roll is
///      drawn by the coprocessor in the grant itself and the operator is not on its ACL. A player
///      cannot re-roll a drop (a drop is drawn once) and cannot claim someone else's.
contract CosmeticDrops is ZamaEthereumConfig, Ownable2Step {
    /// @notice Rarity tiers.
    uint8 public constant COMMON = 0;
    uint8 public constant RARE = 1;
    uint8 public constant EPIC = 2;
    uint8 public constant LEGENDARY = 3;
    uint8 public constant RARITY_COUNT = 4;

    /// @notice The odds table: rolls (out of ROLLS) per rarity.
    uint16 public constant ROLLS = 256;
    uint16 public constant WEIGHT_COMMON = 160;
    uint16 public constant WEIGHT_RARE = 64;
    uint16 public constant WEIGHT_EPIC = 24;
    uint16 public constant WEIGHT_LEGENDARY = 8;

    /// @notice The first roll of each rarity above Common (cumulative weights).
    uint8 public constant RARE_FROM = 160;
    uint8 public constant EPIC_FROM = 224;
    uint8 public constant LEGENDARY_FROM = 248;

    /// @notice Lifecycle. None → Sealed (drawn, only the player can read it) → Opening (public
    ///         decryption requested) → Claimed (verified and public).
    enum Status {
        None,
        Sealed,
        Opening,
        Claimed
    }

    /// @notice Public drop record.
    /// @param player Who earned it (the only address that can decrypt or claim it).
    /// @param grantedAt When it was drawn.
    /// @param status Lifecycle step.
    /// @param roll The verified roll once Claimed, else 0.
    /// @param rarity The verified rarity once Claimed, else 0.
    struct Drop {
        address player;
        uint64 grantedAt;
        Status status;
        uint8 roll;
        uint8 rarity;
    }

    /// @notice The game server account that grants drops.
    address public operator;

    mapping(bytes32 dropId => Drop) private _drops;
    mapping(bytes32 dropId => euint8) private _rolls;
    mapping(bytes32 dropId => euint8) private _rarities;
    mapping(address player => bytes32[]) private _dropsOf;

    /// @notice A drop was granted and drawn. Only `player` can decrypt the handles.
    event Granted(bytes32 indexed dropId, address indexed player, bytes32 rollHandle, bytes32 rarityHandle);
    /// @notice The player opened the drop: both handles are now publicly decryptable.
    event ClaimStarted(bytes32 indexed dropId, address indexed player, bytes32[] handles);
    /// @notice The KMS proof checked out: the roll and the rarity are stored and public.
    event Claimed(bytes32 indexed dropId, address indexed player, uint8 roll, uint8 rarity);
    /// @notice The owner changed the operator.
    event OperatorSet(address indexed operator);

    error ZeroAddress();
    error NotOperator(address caller);
    error NotPlayer(address caller);
    error InvalidDropId();
    error AlreadyGranted(bytes32 dropId);
    error WrongStatus(Status status);
    error RarityMismatch(uint8 roll, uint8 rarity);

    modifier onlyOperator() {
        if (msg.sender != operator) revert NotOperator(msg.sender);
        _;
    }

    /// @param operator_ The game server account (holds ZAMA_OPERATOR_PRIVATE_KEY).
    constructor(address operator_) Ownable(msg.sender) {
        _setOperator(operator_);
    }

    /// @notice Changes the operator. Drops already granted are unaffected.
    function setOperator(address operator_) external onlyOwner {
        _setOperator(operator_);
    }

    /// @notice Grants a drop to `player` and draws its sealed rarity.
    /// @param dropId keccak256(dropIdPreimage(accountId, rankedWins)) (packages/shared cosmetic-drops.ts).
    /// @param player The player's linked address.
    function grant(bytes32 dropId, address player) external onlyOperator {
        if (dropId == bytes32(0)) revert InvalidDropId();
        if (player == address(0)) revert ZeroAddress();
        Drop storage d = _drops[dropId];
        if (d.status != Status.None) revert AlreadyGranted(dropId);

        euint8 roll = FHE.randEuint8();
        euint8 rarity = _rarityUnderFhe(roll);
        FHE.allowThis(roll);
        FHE.allowThis(rarity);
        FHE.allow(roll, player);
        FHE.allow(rarity, player);
        _rolls[dropId] = roll;
        _rarities[dropId] = rarity;

        d.player = player;
        d.grantedAt = uint64(block.timestamp);
        d.status = Status.Sealed;
        _dropsOf[player].push(dropId);
        emit Granted(dropId, player, euint8.unwrap(roll), euint8.unwrap(rarity));
    }

    /// @notice Opens the caller's drop for public decryption (then anyone can `finalizeClaim`).
    function claim(bytes32 dropId) external {
        Drop storage d = _drops[dropId];
        if (d.status != Status.Sealed) revert WrongStatus(d.status);
        if (msg.sender != d.player) revert NotPlayer(msg.sender);
        d.status = Status.Opening;
        FHE.makePubliclyDecryptable(_rolls[dropId]);
        FHE.makePubliclyDecryptable(_rarities[dropId]);
        emit ClaimStarted(dropId, d.player, claimHandles(dropId));
    }

    /// @notice Stores the roll and the rarity after checking the KMS decryption proof (anyone can
    ///         submit it: the proof binds the values to the handles, so a forged value reverts).
    /// @param abiEncodedClearValues ABI-encoded (roll, rarity), as the relayer returns them for
    ///        `claimHandles(dropId)`.
    /// @param decryptionProof KMS signatures from the relayer's public decryption.
    function finalizeClaim(bytes32 dropId, bytes calldata abiEncodedClearValues, bytes calldata decryptionProof) external {
        Drop storage d = _drops[dropId];
        if (d.status != Status.Opening) revert WrongStatus(d.status);
        FHE.checkSignatures(claimHandles(dropId), abiEncodedClearValues, decryptionProof);
        (uint256 rollRaw, uint256 rarityRaw) = abi.decode(abiEncodedClearValues, (uint256, uint256));
        uint8 roll = uint8(rollRaw);
        uint8 rarity = uint8(rarityRaw);
        if (rarity != rarityOf(roll)) revert RarityMismatch(roll, rarity);
        d.roll = roll;
        d.rarity = rarity;
        d.status = Status.Claimed;
        emit Claimed(dropId, d.player, roll, rarity);
    }

    /// @notice The public drop record.
    function getDrop(bytes32 dropId) external view returns (Drop memory) {
        return _drops[dropId];
    }

    /// @notice The drop ids granted to `player`, oldest first.
    function dropsOf(address player) external view returns (bytes32[] memory) {
        return _dropsOf[player];
    }

    /// @notice The roll ciphertext handle (bytes32(0) before the grant). Only the player can decrypt
    ///         it until the drop is claimed.
    function rollHandle(bytes32 dropId) external view returns (bytes32) {
        return euint8.unwrap(_rolls[dropId]);
    }

    /// @notice The rarity ciphertext handle (bytes32(0) before the grant). Only the player can decrypt
    ///         it until the drop is claimed.
    function rarityHandle(bytes32 dropId) external view returns (bytes32) {
        return euint8.unwrap(_rarities[dropId]);
    }

    /// @notice The handles `finalizeClaim` checks, in order: (roll, rarity).
    function claimHandles(bytes32 dropId) public view returns (bytes32[] memory handles) {
        handles = new bytes32[](2);
        handles[0] = euint8.unwrap(_rolls[dropId]);
        handles[1] = euint8.unwrap(_rarities[dropId]);
    }

    /// @notice The odds table: rolls out of ROLLS per rarity, Common first.
    function odds() external pure returns (uint16[4] memory weights, uint16 rolls) {
        weights = [WEIGHT_COMMON, WEIGHT_RARE, WEIGHT_EPIC, WEIGHT_LEGENDARY];
        rolls = ROLLS;
    }

    /// @notice The rarity of a roll in plaintext: exactly the mapping `grant` evaluates under FHE.
    function rarityOf(uint8 roll) public pure returns (uint8) {
        if (roll >= LEGENDARY_FROM) return LEGENDARY;
        if (roll >= EPIC_FROM) return EPIC;
        if (roll >= RARE_FROM) return RARE;
        return COMMON;
    }

    /// @dev rarityOf on a ciphertext: a select chain over encrypted comparisons with the public
    ///      thresholds, so the result is the table's answer without the roll ever being decrypted.
    function _rarityUnderFhe(euint8 roll) private returns (euint8) {
        ebool rare = FHE.ge(roll, RARE_FROM);
        ebool epic = FHE.ge(roll, EPIC_FROM);
        ebool legendary = FHE.ge(roll, LEGENDARY_FROM);
        euint8 r = FHE.select(rare, FHE.asEuint8(RARE), FHE.asEuint8(COMMON));
        r = FHE.select(epic, FHE.asEuint8(EPIC), r);
        return FHE.select(legendary, FHE.asEuint8(LEGENDARY), r);
    }

    function _setOperator(address operator_) private {
        if (operator_ == address(0)) revert ZeroAddress();
        operator = operator_;
        emit OperatorSet(operator_);
    }
}
