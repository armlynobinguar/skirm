// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title skirm sealed draft
/// @author skirm
/// @notice Simultaneous encrypted picks before a match, so nobody can counter-pick. In skirm's draft
///         mode each crew bans skills the rival crew has equipped. Taken in turns, whoever bans
///         second sees the first ban and answers it. Here both players submit their picks as FHE
///         ciphertexts: until both have picked (or the deadline passed), nobody (the rival, the game
///         server, a block explorer) can read a pick, only the player who made it. Then anyone calls
///         `reveal`, which marks the picks publicly decryptable, and the KMS-signed plaintexts are
///         posted back with `finalizeReveal`, checked on chain and stored. Both sides learn both
///         picks at the same moment.
/// @dev A pick is a 1-based index into the pool that side picks from (0 = pass). For skill bans the
///      pool is the rival's equipped skills, in the order the game server lists them (v2_draft `pool`).
///      Pool sizes are public (both players see both pools' sizes).
///
///      Conflict rules, applied under FHE when the picks land so that no rule leaks a value:
///      - out of range: a pick above the side's pool size becomes a pass (0);
///      - duplicate: a pick equal to an earlier pick of the same side becomes a pass, so a side can
///        never spend two of its picks on one item, and the revealed picks are always distinct.
///      Each side picks from its own pool (the rival's skills), so the two sides cannot clash.
///
///      A side that never picks counts as passing: once the deadline passed, `reveal` opens the picks
///      that were made (or, when nobody picked, resolves the draft at once with nothing to decrypt).
///
///      Public decryption follows the current FHEVM flow (no oracle callback): `reveal` calls
///      `FHE.makePubliclyDecryptable`, a client fetches the clear values and the KMS proof from the
///      relayer (`publicDecrypt(revealHandles(id))`), and `finalizeReveal` checks them with
///      `FHE.checkSignatures`.
contract SealedDraft is ZamaEthereumConfig {
    /// @notice Most picks a side can make in one draft.
    uint8 public constant MAX_PICKS = 3;

    /// @notice Shortest and longest pick window a draft can be created with.
    uint64 public constant MIN_WINDOW = 1 minutes;
    uint64 public constant MAX_WINDOW = 1 days;

    /// @notice Lifecycle of a draft: None → Open → Revealing → Revealed (or Open → Revealed when
    ///         the deadline passed and nobody picked).
    enum Status {
        None,
        Open,
        Revealing,
        Revealed
    }

    /// @notice Public draft header.
    /// @param players Side 0 (team A) and side 1 (team B); address(0) is an open seat claimed by the first picker.
    /// @param poolSizes How many items each side picks from (side 0's pool, side 1's pool).
    /// @param picks Picks per side (1 to MAX_PICKS).
    /// @param deadline Timestamp after which no pick is accepted and `reveal` opens whatever was picked.
    /// @param status Current lifecycle step.
    /// @param picked Whether each side has submitted its picks.
    struct DraftInfo {
        address[2] players;
        uint8[2] poolSizes;
        uint8 picks;
        uint64 deadline;
        Status status;
        bool[2] picked;
    }

    mapping(bytes32 draftId => DraftInfo) private _drafts;
    mapping(bytes32 draftId => euint8[3][2]) private _sealed;
    mapping(bytes32 draftId => uint8[3][2]) private _revealed;

    /// @notice A draft was created.
    event DraftCreated(bytes32 indexed draftId, address playerA, address playerB, uint8[2] poolSizes, uint8 picks, uint64 deadline);

    /// @notice A side submitted its picks. The values stay encrypted.
    event PicksSealed(bytes32 indexed draftId, uint8 indexed side, address indexed player);

    /// @notice Both sides picked; `reveal` can be called before the deadline.
    event BothPicked(bytes32 indexed draftId);

    /// @notice The picks were opened for public decryption (handles in `revealHandles` order).
    event RevealRequested(bytes32 indexed draftId, bytes32[] handles);

    /// @notice One side's verified picks (0 = pass; a side that never picked reveals all passes).
    event PicksRevealed(bytes32 indexed draftId, uint8 indexed side, uint8[3] picks);

    /// @notice The draft is over: every pick is public.
    event DraftRevealed(bytes32 indexed draftId);

    error DraftExists(bytes32 draftId);
    error UnknownDraft(bytes32 draftId);
    error InvalidPlayers();
    error InvalidWindow(uint64 window);
    error InvalidPicks(uint8 picks);
    error InvalidSide(uint8 side);
    error WrongStatus(Status status);
    error NotPlayer(address caller);
    error AlreadyPicked(uint8 side);
    error PickClosed(uint64 deadline);
    error PickStillOpen(uint64 deadline);

    /// @notice Creates a draft. A seat left as address(0) goes to the first account that picks on it.
    /// @dev When a seat is fixed, the creator must be one of the fixed players, so nobody can bind two
    ///      other people to a draft id. Both seats open is allowed (the client that gets there first
    ///      creates it; the game server checks each seat's address against the one its player declared).
    /// @param draftId Off-chain match id, hashed: keccak256(utf8(matchId)).
    /// @param playerA Side 0 (team A), or address(0) for an open seat.
    /// @param playerB Side 1 (team B), or address(0) for an open seat.
    /// @param poolSizes Items side 0 and side 1 pick from.
    /// @param picks Picks per side, 1 to MAX_PICKS.
    /// @param window Seconds from now until the pick deadline.
    function createDraft(bytes32 draftId, address playerA, address playerB, uint8[2] calldata poolSizes, uint8 picks, uint64 window) external {
        DraftInfo storage d = _drafts[draftId];
        if (d.status != Status.None) revert DraftExists(draftId);
        if (playerA != address(0) && playerA == playerB) revert InvalidPlayers();
        if ((playerA != address(0) || playerB != address(0)) && msg.sender != playerA && msg.sender != playerB) {
            revert InvalidPlayers();
        }
        if (picks == 0 || picks > MAX_PICKS) revert InvalidPicks(picks);
        if (window < MIN_WINDOW || window > MAX_WINDOW) revert InvalidWindow(window);

        uint64 deadline = uint64(block.timestamp) + window;
        d.players = [playerA, playerB];
        d.poolSizes = poolSizes;
        d.picks = picks;
        d.deadline = deadline;
        d.status = Status.Open;
        emit DraftCreated(draftId, playerA, playerB, poolSizes, picks, deadline);
    }

    /// @notice Submits the caller's encrypted picks for `side`. One submission per side, before the deadline.
    /// @dev All three values share one input proof (created for this contract and the caller); only the
    ///      first `picks` are kept. The conflict rules run under FHE here, so the stored handles are
    ///      already normalized; only the caller and this contract get ACL access to them.
    /// @param draftId The draft.
    /// @param side 0 for team A, 1 for team B.
    /// @param picks Encrypted 1-based pool indexes (0 = pass); entries past the draft's `picks` are ignored.
    /// @param inputProof Proof for the encrypted inputs.
    function submitPicks(bytes32 draftId, uint8 side, externalEuint8[3] calldata picks, bytes calldata inputProof) external {
        DraftInfo storage d = _requireDraft(draftId);
        if (side > 1) revert InvalidSide(side);
        if (d.status != Status.Open) revert WrongStatus(d.status);
        if (block.timestamp > d.deadline) revert PickClosed(d.deadline);
        address seat = d.players[side];
        if (seat == address(0)) {
            // Claim the open seat, unless the caller already holds the other one.
            if (d.players[1 - side] == msg.sender) revert NotPlayer(msg.sender);
            d.players[side] = msg.sender;
        } else if (seat != msg.sender) {
            revert NotPlayer(msg.sender);
        }
        if (d.picked[side]) revert AlreadyPicked(side);

        euint8[3] storage out = _sealed[draftId][side];
        euint8 pass = FHE.asEuint8(0);
        uint8 poolSize = d.poolSizes[side];
        for (uint256 i = 0; i < d.picks; i++) {
            euint8 p = FHE.fromExternal(picks[i], inputProof);
            // Out of range: past the pool becomes a pass.
            p = FHE.select(FHE.le(p, poolSize), p, pass);
            // Duplicate: the same item as an earlier pick becomes a pass (two passes stay a pass).
            for (uint256 j = 0; j < i; j++) {
                ebool dup = FHE.eq(p, out[j]);
                p = FHE.select(dup, pass, p);
            }
            FHE.allowThis(p);
            FHE.allow(p, msg.sender);
            out[i] = p;
        }
        d.picked[side] = true;
        emit PicksSealed(draftId, side, msg.sender);
        if (d.picked[1 - side]) emit BothPicked(draftId);
    }

    /// @notice Opens the picks for public decryption. Anyone can call it once both sides picked, or
    ///         after the deadline with whatever was picked (a side that did not pick passes). With no
    ///         picks at all there is nothing to decrypt, and the draft is resolved at once.
    /// @param draftId The draft.
    function reveal(bytes32 draftId) external {
        DraftInfo storage d = _requireDraft(draftId);
        if (d.status != Status.Open) revert WrongStatus(d.status);
        if (!(d.picked[0] && d.picked[1]) && block.timestamp <= d.deadline) revert PickStillOpen(d.deadline);
        if (!d.picked[0] && !d.picked[1]) {
            d.status = Status.Revealed;
            emit DraftRevealed(draftId);
            return;
        }
        d.status = Status.Revealing;
        bytes32[] memory handles = revealHandles(draftId);
        for (uint256 i = 0; i < handles.length; i++) {
            FHE.makePubliclyDecryptable(euint8.wrap(handles[i]));
        }
        emit RevealRequested(draftId, handles);
    }

    /// @notice Stores the plaintext picks after checking the KMS decryption proof.
    /// @dev Anyone can submit it: the proof binds the values to the handles, so a wrong value reverts.
    /// @param draftId The draft.
    /// @param abiEncodedClearValues ABI-encoded clear values, one 32-byte word per handle, in `revealHandles` order.
    /// @param decryptionProof KMS signatures from the relayer's public decryption.
    function finalizeReveal(bytes32 draftId, bytes calldata abiEncodedClearValues, bytes calldata decryptionProof) external {
        DraftInfo storage d = _requireDraft(draftId);
        if (d.status != Status.Revealing) revert WrongStatus(d.status);
        FHE.checkSignatures(revealHandles(draftId), abiEncodedClearValues, decryptionProof);

        d.status = Status.Revealed;
        uint256 word = 0;
        for (uint8 side = 0; side < 2; side++) {
            uint8[3] storage r = _revealed[draftId][side];
            if (d.picked[side]) {
                for (uint256 i = 0; i < d.picks; i++) {
                    r[i] = uint8(uint256(bytes32(abiEncodedClearValues[word * 32:(word + 1) * 32])));
                    word++;
                }
            }
            emit PicksRevealed(draftId, side, r);
        }
        emit DraftRevealed(draftId);
    }

    // ---------------------------------------------------------------- views

    /// @notice The public draft header (status None for an unknown id).
    function getDraft(bytes32 draftId) external view returns (DraftInfo memory) {
        return _drafts[draftId];
    }

    /// @notice One side's sealed pick handles (zero before it picks, and past the draft's `picks`).
    /// @dev Handles are public; reading the values needs ACL access (the player, or anyone after reveal).
    function sealedPicks(bytes32 draftId, uint8 side) external view returns (bytes32[3] memory handles) {
        if (side > 1) revert InvalidSide(side);
        for (uint256 i = 0; i < MAX_PICKS; i++) handles[i] = euint8.unwrap(_sealed[draftId][side][i]);
    }

    /// @notice One side's revealed picks (all zero before `finalizeReveal`; 0 = pass).
    function revealedPicks(bytes32 draftId, uint8 side) external view returns (uint8[3] memory) {
        if (side > 1) revert InvalidSide(side);
        return _revealed[draftId][side];
    }

    /// @notice Every handle `reveal` opens, in the order `finalizeReveal` expects the clear values:
    ///         side 0's picks then side 1's, the first `picks` of each side that picked.
    function revealHandles(bytes32 draftId) public view returns (bytes32[] memory handles) {
        DraftInfo storage d = _drafts[draftId];
        uint256 sides = (d.picked[0] ? 1 : 0) + (d.picked[1] ? 1 : 0);
        handles = new bytes32[](sides * d.picks);
        uint256 k = 0;
        for (uint8 side = 0; side < 2; side++) {
            if (!d.picked[side]) continue;
            for (uint256 i = 0; i < d.picks; i++) handles[k++] = euint8.unwrap(_sealed[draftId][side][i]);
        }
    }

    function _requireDraft(bytes32 draftId) internal view returns (DraftInfo storage d) {
        d = _drafts[draftId];
        if (d.status == Status.None) revert UnknownDraft(draftId);
    }
}
