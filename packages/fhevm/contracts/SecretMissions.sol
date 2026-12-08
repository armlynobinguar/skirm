// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint16, euint32, externalEuint16} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title SecretMissions
/// @author skirm
/// @notice Daily quests with a hidden target. Each UTC day the operator (the game server) opens one
///         mission: its TYPE is public ("deliver the goal in at most N rounds"), its target N is drawn
///         here with FHE randomness, so nobody can read it: not the players, not the operator, not
///         the deployer. After each ranked match the operator submits each player's metric as an
///         encrypted input; the contract checks it against N under FHE and keeps an encrypted
///         per-player "completed" flag that only that player can decrypt. A completion makes nothing
///         public. Once the day is over anyone opens N and the number of players who completed it
///         for public decryption and submits the KMS-signed values, which the contract stores.
/// @dev Why N is drawn on chain rather than picked by the server: a server-picked N would be known to
///      the operator, who also submits the metrics, so it could steer or leak it. `FHE.randEuint16(span)`
///      is drawn by the coprocessor in the transaction that opens the mission, the handle is ACL'd to
///      this contract alone, and the opening transaction cannot be re-rolled (one mission per day).
///      Types (kind ids as SECRET_MISSIONS in packages/shared, metric compared with N):
///        0 goal_rounds  metric <= N, N in 60 .. 123   (rounds to deliver the goal, on a goal win)
///        1 quiet_win    metric <= N, N in 2 .. 17     (team lines sent, on a win)
///        2 win_margin   metric == N, N in 1 .. 2      (delivered minus the rival's, on a win)
///      A match that cannot count (a loss, a draw) is submitted as NOT_MET, which never meets N; the
///      operator submits every ranked match, so observers cannot tell wins from losses by who was
///      submitted. Each player's flag learns one bit per match, which is the game: "did I do it?".
///      Known limit: the operator could submit metrics for an address it controls and decrypt that
///      flag to narrow N down. Every submission is a public event (`Submitted`), so such probing is
///      visible on chain, and it cannot change N or anyone else's flag.
contract SecretMissions is ZamaEthereumConfig, Ownable2Step {
    /// @notice Mission types.
    uint8 public constant GOAL_ROUNDS = 0;
    uint8 public constant QUIET_WIN = 1;
    uint8 public constant WIN_MARGIN = 2;
    uint8 public constant KIND_COUNT = 3;
    /// @notice The metric of a match that cannot count (never meets any N).
    uint16 public constant NOT_MET = type(uint16).max;
    /// @notice A mission day: block.timestamp / DAY_SECONDS (the UTC day).
    uint64 public constant DAY_SECONDS = 1 days;

    /// @notice One day's public record.
    /// @param kind The mission type.
    /// @param set Whether the day has a mission.
    /// @param revealRequested Whether N and the completion count are open for public decryption.
    /// @param revealed Whether they were decrypted with a KMS proof (`target`, `completions` valid).
    /// @param target N, once revealed.
    /// @param completions Players who completed it, once revealed.
    /// @param submissions Metrics submitted (public anyway: each is a transaction).
    struct Mission {
        uint8 kind;
        bool set;
        bool revealRequested;
        bool revealed;
        uint16 target;
        uint32 completions;
        uint32 submissions;
    }

    /// @notice The game server signer that opens missions and submits metrics.
    address public operator;

    mapping(uint64 day => Mission) private _missions;
    mapping(uint64 day => euint16) internal _targets;
    mapping(uint64 day => euint32) private _counts;
    mapping(uint64 day => mapping(address player => ebool)) private _completed;
    mapping(uint64 day => mapping(bytes32 submissionKey => bool)) private _submitted;

    event OperatorSet(address indexed operator);
    /// @notice `day`'s mission is open: a public type and an encrypted target nobody can decrypt.
    event MissionSet(uint64 indexed day, uint8 kind, bytes32 targetHandle);
    /// @notice A match's metric was checked against N; `completedHandle` is the player's flag (only they can decrypt it).
    event Submitted(uint64 indexed day, address indexed player, bytes32 indexed matchKey, bytes32 completedHandle);
    /// @notice N and the completion count are open for public decryption.
    event RevealRequested(uint64 indexed day, bytes32[] handles);
    /// @notice N and the completion count, decrypted with a KMS proof.
    event MissionRevealed(uint64 indexed day, uint16 target, uint32 completions);

    error ZeroAddress();
    error NotOperator(address caller);
    error InvalidKind(uint8 kind);
    error MissionAlreadySet(uint64 day);
    error NoMission(uint64 day);
    error WrongDay(uint64 day, uint64 today);
    error InvalidMatchKey();
    error AlreadySubmitted(uint64 day, address player, bytes32 matchKey);
    error RevealNotDue(uint64 day, uint64 dueAt);
    error RevealAlreadyRequested(uint64 day);
    error RevealNotRequested(uint64 day);
    error AlreadyRevealed(uint64 day);

    modifier onlyOperator() {
        if (msg.sender != operator) revert NotOperator(msg.sender);
        _;
    }

    /// @param operator_ The game server signer.
    constructor(address operator_) Ownable(msg.sender) {
        if (operator_ == address(0)) revert ZeroAddress();
        operator = operator_;
        emit OperatorSet(operator_);
    }

    /// @notice Changes the game server signer.
    function setOperator(address operator_) external onlyOwner {
        if (operator_ == address(0)) revert ZeroAddress();
        operator = operator_;
        emit OperatorSet(operator_);
    }

    /// @notice Today's mission day number.
    function today() public view returns (uint64) {
        return uint64(block.timestamp / DAY_SECONDS);
    }

    /// @notice N's range for a type: N = min + a random value in [0, span).
    function targetRange(uint8 kind) public pure returns (uint16 min, uint16 span) {
        if (kind == GOAL_ROUNDS) return (60, 64);
        if (kind == QUIET_WIN) return (2, 16);
        if (kind == WIN_MARGIN) return (1, 2);
        revert InvalidKind(kind);
    }

    /// @notice Opens today's mission of type `kind`, drawing its encrypted target on chain. Once a day.
    function setMission(uint8 kind) external onlyOperator returns (uint64 day) {
        day = today();
        Mission storage m = _missions[day];
        if (m.set) revert MissionAlreadySet(day);
        (uint16 min, uint16 span) = targetRange(kind);
        euint16 target = FHE.add(FHE.randEuint16(span), min);
        FHE.allowThis(target);
        euint32 count = FHE.asEuint32(0);
        FHE.allowThis(count);
        m.kind = kind;
        m.set = true;
        _targets[day] = target;
        _counts[day] = count;
        emit MissionSet(day, kind, euint16.unwrap(target));
    }

    /// @notice Checks one player's metric for one ranked match against today's N, under FHE.
    /// @param day The day the match ended on (must be today: a match finishing across midnight is dropped).
    /// @param matchKey keccak256 of the off-chain match id.
    /// @param player The player's linked address (the only one who can decrypt its flag).
    /// @param metric The encrypted metric (secretMissionMetric in packages/shared), input bound to (this, operator).
    function submit(uint64 day, bytes32 matchKey, address player, externalEuint16 metric, bytes calldata inputProof) external onlyOperator {
        uint64 current = today();
        if (day != current) revert WrongDay(day, current);
        Mission storage m = _missions[day];
        if (!m.set) revert NoMission(day);
        if (player == address(0)) revert ZeroAddress();
        if (matchKey == bytes32(0)) revert InvalidMatchKey();
        bytes32 key = keccak256(abi.encode(matchKey, player));
        if (_submitted[day][key]) revert AlreadySubmitted(day, player, matchKey);
        _submitted[day][key] = true;
        m.submissions++;
        ebool done = _check(day, player, m.kind == WIN_MARGIN, FHE.fromExternal(metric, inputProof));
        emit Submitted(day, player, matchKey, ebool.unwrap(done));
    }

    /// @dev met = metric == N (or <= N); the player's flag becomes flag OR met, and the encrypted count
    ///      goes up by one only on the player's first completion of the day.
    function _check(uint64 day, address player, bool exact, euint16 value) private returns (ebool done) {
        euint16 target = _targets[day];
        // NOT_MET can never meet: it is above every N (<=) and outside every N's range (==).
        ebool met = exact ? FHE.eq(value, target) : FHE.le(value, target);
        ebool prev = _completed[day][player];
        ebool first = met;
        done = met;
        if (FHE.isInitialized(prev)) {
            first = FHE.and(met, FHE.not(prev));
            done = FHE.or(prev, met);
        }
        euint32 count = FHE.add(_counts[day], FHE.asEuint32(first));
        FHE.allowThis(count);
        _counts[day] = count;
        FHE.allowThis(done);
        FHE.allow(done, player);
        _completed[day][player] = done;
    }

    /// @notice Once `day` is over, opens its N and completion count for public decryption. Anyone.
    function requestReveal(uint64 day) external returns (bytes32[] memory handles) {
        Mission storage m = _missions[day];
        if (!m.set) revert NoMission(day);
        uint64 dueAt = (day + 1) * DAY_SECONDS;
        if (block.timestamp < dueAt) revert RevealNotDue(day, dueAt);
        if (m.revealRequested) revert RevealAlreadyRequested(day);
        m.revealRequested = true;
        FHE.makePubliclyDecryptable(_targets[day]);
        FHE.makePubliclyDecryptable(_counts[day]);
        handles = revealHandles(day);
        emit RevealRequested(day, handles);
    }

    /// @notice Stores `day`'s N and completion count after checking the KMS proof. Anyone; a forged value reverts.
    /// @param abiEncodedClearValues ABI-encoded (target, completions) for `revealHandles(day)`.
    /// @param decryptionProof KMS signatures from the relayer's public decryption.
    function finalizeReveal(uint64 day, bytes calldata abiEncodedClearValues, bytes calldata decryptionProof) external {
        Mission storage m = _missions[day];
        if (!m.revealRequested) revert RevealNotRequested(day);
        if (m.revealed) revert AlreadyRevealed(day);
        FHE.checkSignatures(revealHandles(day), abiEncodedClearValues, decryptionProof);
        (uint256 target, uint256 completions) = abi.decode(abiEncodedClearValues, (uint256, uint256));
        m.target = uint16(target);
        m.completions = uint32(completions);
        m.revealed = true;
        emit MissionRevealed(day, m.target, m.completions);
    }

    /// @notice `day`'s public record.
    function missionOf(uint64 day) external view returns (Mission memory) {
        return _missions[day];
    }

    /// @notice The handles the reveal opens: [target, completions] (zero before the mission is set).
    function revealHandles(uint64 day) public view returns (bytes32[] memory handles) {
        handles = new bytes32[](2);
        handles[0] = euint16.unwrap(_targets[day]);
        handles[1] = euint32.unwrap(_counts[day]);
    }

    /// @notice `player`'s encrypted "completed" flag for `day` (zero before its first submission). Only `player` can decrypt it.
    function completedHandle(uint64 day, address player) external view returns (bytes32) {
        return ebool.unwrap(_completed[day][player]);
    }

    /// @notice Whether a match's metric was submitted for `player` on `day`.
    function submitted(uint64 day, bytes32 matchKey, address player) external view returns (bool) {
        return _submitted[day][keccak256(abi.encode(matchKey, player))];
    }
}
