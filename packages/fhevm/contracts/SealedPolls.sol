// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint8, euint32, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title SealedPolls
/// @author skirm
/// @notice Sealed community votes ("Skill of the week"): each ballot is an encrypted option index,
///         the running tallies are ciphertexts, and only the final totals are ever decrypted, after
///         the poll ends, with a KMS proof. Voters can't follow the crowd (there is no running count
///         to follow), nobody can buy or check a vote (a ballot is readable by its voter only), and
///         the result is verifiable.
/// @dev Flow.
///      1. `createPoll(pollId, title, labels, endTime, allowlistOnly)` (operator or owner): 2 to
///         MAX_OPTIONS public option labels and a public end time. Every tally starts as an
///         encrypted 0 readable by this contract only.
///      2. `vote(pollId, encChoice, proof)`: one ballot per address, until `endTime`. For every
///         option i the contract adds `asEuint32(choice == i)` to tally i, so every vote touches
///         every tally the same way and neither the transaction nor the tallies show the choice.
///         There is no branch on the choice anywhere. An index that matches no option is a blank
///         ballot: counted in `voters`, in no tally (the web never sends one).
///         A second `vote` replaces the first: the old ballot is subtracted the same way
///         (`tally_i -= asEuint32(old == i)`) before the new one counts, so changing your mind
///         leaks nothing either. `voters` counts addresses, not transactions.
///      3. `close(pollId)` (anyone, from `endTime`): makes the tallies publicly decryptable. A poll
///         nobody voted in is finalized at once with zero totals.
///      4. `finalize(pollId, clear, proof)` (anyone): `FHE.checkSignatures` checks the relayer's
///         KMS proof for the tallies, then the totals are stored and emitted. A forged total reverts.
///      Eligibility: a poll is open to anyone, or (allowlistOnly) to the addresses the operator
///      allowlisted. A cSKIRM-balance rule was considered and left out: this contract has no ACL on
///      a holder's balance handle (ERC-7984 grants it to the holder and the token only), so every
///      voter would first have to grant it with an extra ACL transaction, again after every
///      transfer, and the public faucet makes a balance a weak sybil filter anyway.
///      ACL: a ballot is readable by its voter (and this contract), never by anyone else, before or
///      after the close. The tallies are readable by this contract only until `close`.
contract SealedPolls is ZamaEthereumConfig, Ownable2Step {
    /// @notice Most options per poll (one encrypted tally each; bounds the HCU of a vote).
    uint8 public constant MAX_OPTIONS = 8;
    /// @notice Fewest options per poll.
    uint8 public constant MIN_OPTIONS = 2;
    /// @notice Longest voting window.
    uint64 public constant MAX_DURATION = 30 days;
    /// @notice Longest option label and title, in bytes (UTF-8).
    uint256 public constant MAX_LABEL_BYTES = 32;
    uint256 public constant MAX_TITLE_BYTES = 64;
    /// @notice Most addresses per `setAllowlist` call.
    uint256 public constant MAX_ALLOWLIST_BATCH = 200;

    /// @notice Lifecycle. None → Open → Closing (tallies decrypting) → Finalized.
    enum Status {
        None,
        Open,
        Closing,
        Finalized
    }

    /// @notice Public poll record.
    /// @param endTime No ballot lands at or after this timestamp; anyone may close from then on.
    /// @param status Lifecycle step.
    /// @param allowlistOnly Only allowlisted addresses may vote.
    /// @param voters Addresses that voted ("N sealed votes": the count is public).
    /// @param title What is being voted on.
    /// @param labels One public label per option, in index order.
    /// @param results One total per option once Finalized (empty before).
    struct PollView {
        uint64 endTime;
        Status status;
        bool allowlistOnly;
        uint32 voters;
        string title;
        string[] labels;
        uint32[] results;
    }

    struct Poll {
        uint64 endTime;
        Status status;
        bool allowlistOnly;
        uint8 options;
        uint32 voters;
        string title;
        string[] labels;
        uint32[] results;
    }

    /// @notice The account that creates polls and keeps their allowlists (the game server's operator).
    address public operator;

    mapping(bytes32 pollId => Poll) private _polls;
    mapping(bytes32 pollId => euint32[MAX_OPTIONS]) private _tallies;
    mapping(bytes32 pollId => mapping(address voter => euint8)) private _ballots;
    mapping(bytes32 pollId => mapping(address voter => bool)) private _allowed;

    event PollCreated(bytes32 indexed pollId, uint64 endTime, uint8 options, bool allowlistOnly, string title);
    /// @notice `voter` cast (or, with `changed`, replaced) a sealed ballot; the choice stays encrypted.
    event Voted(bytes32 indexed pollId, address indexed voter, uint32 voters, bool changed);
    /// @notice Voting ended; the tallies are open for public decryption.
    event PollClosed(bytes32 indexed pollId, bytes32[] tallyHandles);
    /// @notice The totals, checked against the KMS proof (all zero for a poll nobody voted in).
    event PollFinalized(bytes32 indexed pollId, uint32[] results);
    event AllowlistSet(bytes32 indexed pollId, uint256 count, bool allowed);
    event OperatorSet(address indexed operator);

    error ZeroAddress();
    error NotOperator(address caller);
    error InvalidPollId();
    error PollExists(bytes32 pollId);
    error UnknownPoll(bytes32 pollId);
    error InvalidOptions(uint256 count);
    error InvalidLabel(uint256 index);
    error InvalidTitle();
    error InvalidEndTime(uint64 endTime);
    error WrongStatus(Status status);
    error VotingClosed(uint64 endTime);
    error StillOpen(uint64 endTime);
    error NotEligible(address voter);
    error NotAllowlistPoll(bytes32 pollId);
    error BatchTooLarge(uint256 count);
    error InvalidClearValues(uint256 length);

    modifier onlyOperatorOrOwner() {
        if (msg.sender != operator && msg.sender != owner()) revert NotOperator(msg.sender);
        _;
    }

    /// @param operator_ The account that creates polls (the game server's operator key).
    constructor(address operator_) Ownable(msg.sender) {
        if (operator_ == address(0)) revert ZeroAddress();
        operator = operator_;
        emit OperatorSet(operator_);
    }

    /// @notice Changes the operator.
    function setOperator(address operator_) external onlyOwner {
        if (operator_ == address(0)) revert ZeroAddress();
        operator = operator_;
        emit OperatorSet(operator_);
    }

    /// @notice Opens a poll.
    /// @param pollId Nonzero key chosen by the creator (the server uses keccak256 of
    ///        "skirm-poll:<kind>:<ISO week>", so re-running its weekly job never opens a second poll).
    /// @param title What is being voted on (1..MAX_TITLE_BYTES bytes).
    /// @param labels MIN_OPTIONS..MAX_OPTIONS option labels (1..MAX_LABEL_BYTES bytes each).
    /// @param endTime When voting ends (in the future, at most MAX_DURATION away).
    /// @param allowlistOnly Only addresses passed to `setAllowlist` may vote.
    function createPoll(bytes32 pollId, string calldata title, string[] calldata labels, uint64 endTime, bool allowlistOnly) external onlyOperatorOrOwner {
        if (pollId == bytes32(0)) revert InvalidPollId();
        Poll storage p = _polls[pollId];
        if (p.status != Status.None) revert PollExists(pollId);
        if (labels.length < MIN_OPTIONS || labels.length > MAX_OPTIONS) revert InvalidOptions(labels.length);
        uint256 titleLen = bytes(title).length;
        if (titleLen == 0 || titleLen > MAX_TITLE_BYTES) revert InvalidTitle();
        if (endTime <= block.timestamp || endTime > block.timestamp + MAX_DURATION) revert InvalidEndTime(endTime);

        p.endTime = endTime;
        p.status = Status.Open;
        p.allowlistOnly = allowlistOnly;
        p.options = uint8(labels.length);
        p.title = title;
        euint32[MAX_OPTIONS] storage t = _tallies[pollId];
        for (uint256 i; i < labels.length; ++i) {
            uint256 len = bytes(labels[i]).length;
            if (len == 0 || len > MAX_LABEL_BYTES) revert InvalidLabel(i);
            p.labels.push(labels[i]);
            t[i] = FHE.asEuint32(0);
            FHE.allowThis(t[i]);
        }
        emit PollCreated(pollId, endTime, uint8(labels.length), allowlistOnly, title);
    }

    /// @notice Allowlists (or removes) voters on an allowlist-only poll while it is open.
    function setAllowlist(bytes32 pollId, address[] calldata voters, bool allowed) external onlyOperatorOrOwner {
        Poll storage p = _require(pollId);
        if (!p.allowlistOnly) revert NotAllowlistPoll(pollId);
        if (p.status != Status.Open) revert WrongStatus(p.status);
        if (voters.length > MAX_ALLOWLIST_BATCH) revert BatchTooLarge(voters.length);
        mapping(address => bool) storage list = _allowed[pollId];
        for (uint256 i; i < voters.length; ++i) list[voters[i]] = allowed;
        emit AllowlistSet(pollId, voters.length, allowed);
    }

    /// @notice Casts (or replaces) the caller's sealed ballot: an encrypted option index.
    /// @param pollId The poll.
    /// @param encChoice Encrypted option index (0-based; one that matches no option is blank).
    /// @param inputProof Proof for the input (for this contract and the caller).
    function vote(bytes32 pollId, externalEuint8 encChoice, bytes calldata inputProof) external {
        Poll storage p = _require(pollId);
        if (p.status != Status.Open) revert WrongStatus(p.status);
        if (block.timestamp >= p.endTime) revert VotingClosed(p.endTime);
        if (p.allowlistOnly && !_allowed[pollId][msg.sender]) revert NotEligible(msg.sender);

        euint8 choice = FHE.fromExternal(encChoice, inputProof);
        euint8 old = _ballots[pollId][msg.sender];
        bool changed = FHE.isInitialized(old);
        euint32[MAX_OPTIONS] storage t = _tallies[pollId];
        uint8 n = p.options;
        // Branch-free: every option's tally moves by an encrypted 0 or 1, whatever the choice.
        for (uint8 i; i < n; ++i) {
            euint32 next = FHE.add(t[i], FHE.asEuint32(FHE.eq(choice, i)));
            // The old ballot counted 1 in exactly one tally (or none if blank), so this never wraps.
            if (changed) next = FHE.sub(next, FHE.asEuint32(FHE.eq(old, i)));
            FHE.allowThis(next);
            t[i] = next;
        }
        if (!changed) p.voters++;

        FHE.allowThis(choice);
        FHE.allow(choice, msg.sender);
        _ballots[pollId][msg.sender] = choice;
        emit Voted(pollId, msg.sender, p.voters, changed);
    }

    /// @notice Ends voting (anyone, from `endTime`): the tallies become publicly decryptable. A poll
    ///         nobody voted in is finalized at once with zero totals.
    function close(bytes32 pollId) external {
        Poll storage p = _require(pollId);
        if (p.status != Status.Open) revert WrongStatus(p.status);
        if (block.timestamp < p.endTime) revert StillOpen(p.endTime);
        if (p.voters == 0) {
            p.results = new uint32[](p.options);
            p.status = Status.Finalized;
            emit PollFinalized(pollId, p.results);
            return;
        }
        p.status = Status.Closing;
        euint32[MAX_OPTIONS] storage t = _tallies[pollId];
        for (uint256 i; i < p.options; ++i) FHE.makePubliclyDecryptable(t[i]);
        emit PollClosed(pollId, tallyHandles(pollId));
    }

    /// @notice Stores the totals after checking the KMS proof (anyone can submit it: the proof binds
    ///         the values to the tally handles, so a forged total reverts).
    /// @param abiEncodedClearValues ABI-encoded totals, one 32-byte word per option in `tallyHandles` order.
    /// @param decryptionProof KMS signatures from the relayer's public decryption.
    function finalize(bytes32 pollId, bytes calldata abiEncodedClearValues, bytes calldata decryptionProof) external {
        Poll storage p = _require(pollId);
        if (p.status != Status.Closing) revert WrongStatus(p.status);
        uint256 n = p.options;
        if (abiEncodedClearValues.length != n * 32) revert InvalidClearValues(abiEncodedClearValues.length);
        FHE.checkSignatures(tallyHandles(pollId), abiEncodedClearValues, decryptionProof);
        uint32[] memory results = new uint32[](n);
        for (uint256 i; i < n; ++i) results[i] = uint32(uint256(bytes32(abiEncodedClearValues[i * 32:(i + 1) * 32])));
        p.results = results;
        p.status = Status.Finalized;
        emit PollFinalized(pollId, results);
    }

    /// @notice The public poll record (status None for an unknown id).
    function getPoll(bytes32 pollId) external view returns (PollView memory) {
        Poll storage p = _polls[pollId];
        return PollView({endTime: p.endTime, status: p.status, allowlistOnly: p.allowlistOnly, voters: p.voters, title: p.title, labels: p.labels, results: p.results});
    }

    /// @notice The tally handles, one per option. Publicly decryptable only once the poll is closed.
    function tallyHandles(bytes32 pollId) public view returns (bytes32[] memory handles) {
        uint256 n = _polls[pollId].options;
        euint32[MAX_OPTIONS] storage t = _tallies[pollId];
        handles = new bytes32[](n);
        for (uint256 i; i < n; ++i) handles[i] = euint32.unwrap(t[i]);
    }

    /// @notice `voter`'s sealed ballot handle (zero before it voted). Only that voter can decrypt it.
    function ballotOf(bytes32 pollId, address voter) external view returns (bytes32) {
        return euint8.unwrap(_ballots[pollId][voter]);
    }

    /// @notice Whether `voter` has a ballot in the poll (public: the vote transaction is).
    function hasVoted(bytes32 pollId, address voter) external view returns (bool) {
        return FHE.isInitialized(_ballots[pollId][voter]);
    }

    /// @notice Whether `voter` may vote in the poll (always true on an open-to-anyone poll).
    function isEligible(bytes32 pollId, address voter) external view returns (bool) {
        Poll storage p = _polls[pollId];
        if (p.status == Status.None) return false;
        return !p.allowlistOnly || _allowed[pollId][voter];
    }

    function _require(bytes32 pollId) private view returns (Poll storage p) {
        p = _polls[pollId];
        if (p.status == Status.None) revert UnknownPoll(pollId);
    }
}
