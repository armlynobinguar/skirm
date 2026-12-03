// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint32, externalEuint32} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @notice ERC-5192 (minimal soulbound NFTs): wallets and explorers read `locked` to know a token
///         can never move. Not shipped by OpenZeppelin, so declared here.
interface IERC5192 {
    /// @notice Emitted once per token, when it is minted locked.
    event Locked(uint256 tokenId);
    /// @notice Emitted when a token becomes transferable (never, here).
    event Unlocked(uint256 tokenId);

    /// @notice True when `tokenId` can never be transferred.
    function locked(uint256 tokenId) external view returns (bool);
}

/// @title SkirmBadges
/// @author skirm
/// @notice Soulbound skirm achievement badges with an encrypted stat. "Player X earned badge Y" is
///         public (an ERC-721 token that can never move, ERC-5192 `locked`), so anyone can check a
///         badge. The number behind it (the exact win count, the streak, the fastest goal) is an FHE
///         ciphertext only the holder can decrypt: a badge proves "at least the threshold" without
///         publishing how far past it the player is. The holder may show the number to one other
///         address of its choice (a friend, a team captain, a tournament organiser).
/// @dev Flow.
///      - `mint(player, badgeId, stat, proof)` (operator = the game server): once per (player,
///        badgeId). The stat comes in as an encrypted input the server made for this contract and
///        its own address (the input proof binds the ciphertext to both), so the plaintext never
///        appears in calldata or storage. ACL: this contract and the player.
///      - `grantStatAccess(badgeId, viewer)` (the holder): `FHE.allow` for one more address. FHEVM ACL
///        grants cannot be withdrawn, so this is once per badge, and the viewer is public.
///      - `revoke(player, badgeId)` (the owner, not the operator): burns a badge minted by mistake
///        (wrong address, wrong stat, an account banned for cheating). Soulbound means the holder
///        cannot move or fix a wrong badge, so without a revoke a mistake would be permanent; it sits
///        with the owner (a cold key) rather than the operator (a hot server key), so a leaked
///        operator key can mint junk but cannot erase real badges. After a revoke the operator may
///        mint that badge again. The old stat handle keeps its ACL (FHEVM grants are permanent), but
///        nothing on chain points to it any more.
///      Badge ids are `keccak256("skirm-badge:<achievementId>")` (badgeIdPreimage in
///      packages/shared/src/zama-badges.ts): public, so anyone can map a badge to its achievement.
contract SkirmBadges is ERC721, IERC5192, ZamaEthereumConfig, Ownable2Step {
    /// @notice Public badge record. `tokenId` 0 means "no badge".
    /// @param tokenId The soulbound ERC-721 token.
    /// @param mintedAt Block time of the mint.
    /// @param viewer The one extra address the holder let decrypt the stat (address(0): none).
    struct Badge {
        uint256 tokenId;
        uint64 mintedAt;
        address viewer;
    }

    /// @notice The game server account that mints badges.
    address public operator;
    /// @notice Badges minted so far (token ids start at 1; revoked ones are not reused).
    uint256 public totalMinted;

    mapping(address player => mapping(bytes32 badgeId => Badge)) private _badges;
    mapping(uint256 tokenId => bytes32 badgeId) private _badgeIdOf;
    mapping(uint256 tokenId => euint32) private _stats;

    /// @notice `player` earned `badgeId`. `statHandle` only the player (and the contract) can decrypt.
    event BadgeMinted(address indexed player, bytes32 indexed badgeId, uint256 tokenId, bytes32 statHandle);
    /// @notice The holder let `viewer` decrypt the stat of its badge `badgeId`.
    event StatAccessGranted(address indexed player, bytes32 indexed badgeId, address indexed viewer);
    /// @notice The owner burned a badge.
    event BadgeRevoked(address indexed player, bytes32 indexed badgeId, uint256 tokenId);
    /// @notice The owner changed the operator.
    event OperatorSet(address indexed operator);

    error ZeroAddress();
    error InvalidBadgeId();
    error NotOperator(address caller);
    error AlreadyMinted(address player, bytes32 badgeId);
    error NoBadge(address player, bytes32 badgeId);
    error ViewerAlreadyGranted(address viewer);
    error InvalidViewer(address viewer);
    /// @notice Badges never move: transfers and approvals revert.
    error Soulbound();

    modifier onlyOperator() {
        if (msg.sender != operator) revert NotOperator(msg.sender);
        _;
    }

    /// @param operator_ The game server account (holds the operator key in the api).
    constructor(address operator_) ERC721("skirm badges", "SKIRMBADGE") Ownable(msg.sender) {
        _setOperator(operator_);
    }

    /// @notice Changes the operator.
    function setOperator(address operator_) external onlyOwner {
        _setOperator(operator_);
    }

    /// @notice Mints `badgeId` to `player` with its encrypted stat. Once per (player, badgeId).
    /// @param player The holder: the EVM address linked to the player's skirm account.
    /// @param badgeId keccak256("skirm-badge:<achievementId>") (nonzero).
    /// @param stat The stat behind the badge, encrypted by the operator for this contract.
    /// @param inputProof The input proof covering `stat`.
    /// @return tokenId The new token.
    function mint(address player, bytes32 badgeId, externalEuint32 stat, bytes calldata inputProof)
        external
        onlyOperator
        returns (uint256 tokenId)
    {
        if (player == address(0)) revert ZeroAddress();
        if (badgeId == bytes32(0)) revert InvalidBadgeId();
        Badge storage b = _badges[player][badgeId];
        if (b.tokenId != 0) revert AlreadyMinted(player, badgeId);

        euint32 value = FHE.fromExternal(stat, inputProof);
        FHE.allowThis(value);
        FHE.allow(value, player);

        tokenId = ++totalMinted;
        b.tokenId = tokenId;
        b.mintedAt = uint64(block.timestamp);
        _badgeIdOf[tokenId] = badgeId;
        _stats[tokenId] = value;
        _mint(player, tokenId);
        emit Locked(tokenId);
        emit BadgeMinted(player, badgeId, tokenId, euint32.unwrap(value));
    }

    /// @notice Lets one more address decrypt the stat of the caller's badge `badgeId`. Once per
    ///         badge: an FHEVM ACL grant cannot be taken back.
    function grantStatAccess(bytes32 badgeId, address viewer) external {
        Badge storage b = _badges[msg.sender][badgeId];
        if (b.tokenId == 0) revert NoBadge(msg.sender, badgeId);
        if (viewer == address(0) || viewer == msg.sender) revert InvalidViewer(viewer);
        if (b.viewer != address(0)) revert ViewerAlreadyGranted(b.viewer);
        b.viewer = viewer;
        FHE.allow(_stats[b.tokenId], viewer);
        emit StatAccessGranted(msg.sender, badgeId, viewer);
    }

    /// @notice Burns `player`'s badge `badgeId` (owner only; see the contract notes for why).
    function revoke(address player, bytes32 badgeId) external onlyOwner {
        Badge storage b = _badges[player][badgeId];
        uint256 tokenId = b.tokenId;
        if (tokenId == 0) revert NoBadge(player, badgeId);
        delete _badges[player][badgeId];
        delete _badgeIdOf[tokenId];
        _stats[tokenId] = euint32.wrap(bytes32(0));
        _burn(tokenId);
        emit BadgeRevoked(player, badgeId, tokenId);
    }

    /// @notice True when `player` holds `badgeId`.
    function hasBadge(address player, bytes32 badgeId) external view returns (bool) {
        return _badges[player][badgeId].tokenId != 0;
    }

    /// @notice The public record of `player`'s badge `badgeId` (all zero when there is none).
    function badgeOf(address player, bytes32 badgeId) external view returns (Badge memory) {
        return _badges[player][badgeId];
    }

    /// @notice The encrypted stat's handle (bytes32(0) when there is no badge). Decryptable by the
    ///         holder and its granted viewer only.
    function statHandle(address player, bytes32 badgeId) external view returns (bytes32) {
        uint256 tokenId = _badges[player][badgeId].tokenId;
        return tokenId == 0 ? bytes32(0) : euint32.unwrap(_stats[tokenId]);
    }

    /// @notice The badge id a token stands for; reverts for a token that does not exist.
    function badgeIdOf(uint256 tokenId) external view returns (bytes32) {
        _requireOwned(tokenId);
        return _badgeIdOf[tokenId];
    }

    /// @inheritdoc IERC5192
    function locked(uint256 tokenId) external view returns (bool) {
        _requireOwned(tokenId);
        return true;
    }

    /// @notice Approvals are pointless on a token that never moves.
    function approve(address, uint256) public pure override {
        revert Soulbound();
    }

    /// @notice Approvals are pointless on a token that never moves.
    function setApprovalForAll(address, bool) public pure override {
        revert Soulbound();
    }

    /// @notice ERC-721 + ERC-5192 (0xb45a3c0e).
    function supportsInterface(bytes4 interfaceId) public view override returns (bool) {
        return interfaceId == type(IERC5192).interfaceId || super.supportsInterface(interfaceId);
    }

    /// @dev Every transfer path (transferFrom, both safeTransferFrom) ends here: only mints and burns pass.
    function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
        address from = _ownerOf(tokenId);
        if (from != address(0) && to != address(0)) revert Soulbound();
        return super._update(to, tokenId, auth);
    }

    function _setOperator(address operator_) private {
        if (operator_ == address(0)) revert ZeroAddress();
        operator = operator_;
        emit OperatorSet(operator_);
    }
}
