// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint16, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title SealedTournament
/// @author skirm
/// @notice Provably fair single-elimination brackets for skirm tournaments, with the entry fee and
///         the prizes paid in cSKIRM (ERC-7984). The bracket order is drawn with on-chain FHE
///         randomness after registration closes and opened with a KMS proof, so neither a player
///         nor skirm can choose who meets whom. The operator (the game server) records each match
///         winner; the contract checks every result against the seeded bracket and pays the
///         champion and runner-up by confidential transfer when the final is recorded.
/// @dev Flow.
///      1. `createTournament(id, size, entryFee, regClosesAt)` (operator). `id` is keccak256 of the
///         off-chain tournament id. `entryFee` is public: it is the posted price of a seat.
///      2. `register(id)` (each player, from their own wallet, after making this contract a cSKIRM
///         operator). The fee is pulled with `confidentialTransferFrom` as a trivially encrypted
///         amount; ERC-7984 moves 0 instead of reverting on a short balance, so the contract keeps
///         `paidOk = transferred == entryFee` as an encrypted flag (for the entrant), sets bit
///         `seat` of an encrypted paid mask, and adds what actually arrived to the encrypted prize
///         pool. One seat per address.
///      3. `closeRegistration(id)` (anyone, once every seat is taken): draws the seed with
///         `FHE.randEuint64()` and opens it, with the paid mask, for public decryption. (One mask
///         rather than a flag per seat: entrants whose transfer moved 0 end up with the very same
///         flag handle, since FHE handles are derived from the operation and its inputs, and a
///         decryption batch cannot hold one handle twice.) Every seat is already filled, so the draw cannot be aimed at a field, and the
///         coprocessor's randomness cannot be re-rolled by retrying a transaction.
///      4. `finalizeSeed(id, clear, proof)` (anyone): `FHE.checkSignatures` verifies the KMS proof,
///         then the seed and flags are stored and the bracket is built on chain: a Fisher-Yates
///         shuffle of the registration order driven by splitmix64(seed) (`shuffle`, mirrored by
///         `sealedBracketOrder` in packages/shared/src/sealed-tournament.ts). Positions 2k and 2k+1
///         meet in first-round match k; the winners of matches 2k and 2k+1 meet next.
///      5. `recordResult(id, round, slot, winner)` (operator): the winner must be one of that
///         match's two players. A player whose entry did not arrive cannot beat one whose did (the
///         paid player goes through; the api decides such matches at once). The final ends the
///         tournament and pays the pool: WINNER_BPS to the champion, the rest to the runner-up (all
///         of it to the champion when the runner-up never paid). Each prize handle decrypts only for
///         its recipient.
///      6. `cancel(id)`: the operator any time before the end; anyone when registration closed
///         without filling, or STALE_TIMEOUT after the seed draw. `refund(id, entrant)` (anyone)
///         then sends each entrant what actually arrived from them, once.
///
///      What is public: the fee, who registered, the seed, the bracket, who paid (by design: the
///      fee is public, so "paid" decides whether a seat is real), every result. What stays
///      encrypted: every transfer, the pool and both prizes (only the contract and the recipient
///      can decrypt them). The pool equals fee × paid seats, so its size can be worked out, but no
///      amount ever moves in the clear.
contract SealedTournament is ZamaEthereumConfig, Ownable2Step {
    /// @notice The champion's share of the pool in basis points; the runner-up gets the rest.
    uint16 public constant WINNER_BPS = 7_000;
    /// @notice Largest entry fee, in cSKIRM base units (100,000 cSKIRM at 6 decimals).
    uint64 public constant MAX_ENTRY_FEE = 100_000 * 1e6;
    /// @notice Longest registration window.
    uint64 public constant MAX_REGISTRATION = 30 days;
    /// @notice A seeded tournament nobody finished is cancellable by anyone this long after the draw.
    uint64 public constant STALE_TIMEOUT = 30 days;

    /// @notice Lifecycle. None → Open → Seeding (seed drawn, proof pending) → Running → Done, or
    ///         Cancelled from any step before Done.
    enum Status {
        None,
        Open,
        Seeding,
        Running,
        Done,
        Cancelled
    }

    /// @notice Public tournament record.
    /// @param size Seats (4, 8 or 16).
    /// @param entrants Seats taken.
    /// @param status Lifecycle step.
    /// @param entryFee cSKIRM base units per seat (0: free).
    /// @param regClosesAt No registration at or after this time.
    /// @param drawnAt When the seed was drawn (0 before).
    /// @param seed The verified seed once Running (0 before).
    /// @param champion The final's winner once Done.
    /// @param runnerUp The final's loser once Done.
    struct Tournament {
        uint8 size;
        uint8 entrants;
        Status status;
        uint64 entryFee;
        uint64 regClosesAt;
        uint64 drawnAt;
        uint64 seed;
        address champion;
        address runnerUp;
    }

    /// @dev One seat.
    struct Entry {
        bool registered;
        bool paid;
        bool refunded;
        euint64 transferred;
        ebool paidOk;
        euint64 prize;
    }

    /// @notice The cSKIRM token entries and prizes are paid in.
    IERC7984 public immutable credits;
    /// @notice The game server signer that creates tournaments and records results.
    address public operator;

    mapping(bytes32 id => Tournament) private _tournaments;
    mapping(bytes32 id => address[]) private _entrants;
    mapping(bytes32 id => address[]) private _bracket;
    mapping(bytes32 id => euint64) private _pool;
    mapping(bytes32 id => euint64) private _seedCt;
    mapping(bytes32 id => euint16) private _paidMask;
    mapping(bytes32 id => mapping(address player => Entry)) private _entries;
    mapping(bytes32 id => mapping(uint8 round => mapping(uint8 slot => address))) private _winners;

    event TournamentCreated(bytes32 indexed id, uint8 size, uint64 entryFee, uint64 regClosesAt);
    /// @notice `player` took a seat; `transferredHandle` is what arrived (only it and this contract can decrypt it).
    event Registered(bytes32 indexed id, address indexed player, uint8 entrants, bytes32 transferredHandle);
    /// @notice Registration closed and the seed was drawn; `handles` (seed, then the paid mask) are publicly decryptable.
    event SeedDrawn(bytes32 indexed id, bytes32[] handles);
    /// @notice The seed's KMS proof checked out; the bracket is built.
    event SeedRevealed(bytes32 indexed id, uint64 seed, address[] bracket);
    event ResultRecorded(bytes32 indexed id, uint8 round, uint8 slot, address indexed winner, address loser);
    /// @notice The final was recorded and the prizes sent (encrypted amounts, one handle per recipient).
    event PrizesPaid(bytes32 indexed id, address indexed champion, address runnerUp, bytes32 championPrize, bytes32 runnerUpPrize);
    event TournamentCancelled(bytes32 indexed id, address caller);
    event Refunded(bytes32 indexed id, address indexed entrant, bytes32 amountHandle);
    event OperatorSet(address indexed operator);

    error ZeroAddress();
    error NotOperator(address caller);
    error InvalidId();
    error InvalidSize(uint8 size);
    error InvalidFee(uint64 entryFee);
    error InvalidCloseTime(uint64 regClosesAt);
    error TournamentExists(bytes32 id);
    error UnknownTournament(bytes32 id);
    error WrongStatus(Status status);
    error RegistrationClosed(uint64 regClosesAt);
    error TournamentFull();
    error AlreadyRegistered(address player);
    error NotFull(uint8 entrants, uint8 size);
    error BadClearValues();
    error InvalidMatch(uint8 round, uint8 slot);
    error MatchNotReady(uint8 round, uint8 slot);
    error AlreadyRecorded(uint8 round, uint8 slot);
    error NotInMatch(address winner);
    error UnpaidCannotWin(address winner);
    error NotCancellable();
    error NotAnEntrant(address entrant);
    error AlreadyRefunded(address entrant);

    modifier onlyOperator() {
        if (msg.sender != operator) revert NotOperator(msg.sender);
        _;
    }

    /// @param credits_ The cSKIRM token.
    /// @param operator_ The game server signer (holds ZAMA_OPERATOR_PRIVATE_KEY).
    constructor(IERC7984 credits_, address operator_) Ownable(msg.sender) {
        if (address(credits_) == address(0) || operator_ == address(0)) revert ZeroAddress();
        credits = credits_;
        operator = operator_;
        emit OperatorSet(operator_);
    }

    /// @notice Changes the game server signer.
    function setOperator(address operator_) external onlyOwner {
        if (operator_ == address(0)) revert ZeroAddress();
        operator = operator_;
        emit OperatorSet(operator_);
    }

    /// @notice Opens registration for a tournament.
    /// @param id keccak256 of the off-chain tournament id (nonzero).
    /// @param size Seats: 4, 8 or 16.
    /// @param entryFee cSKIRM base units per seat (0..MAX_ENTRY_FEE).
    /// @param regClosesAt End of registration (future, at most MAX_REGISTRATION away).
    function createTournament(bytes32 id, uint8 size, uint64 entryFee, uint64 regClosesAt) external onlyOperator {
        if (id == bytes32(0)) revert InvalidId();
        if (_tournaments[id].status != Status.None) revert TournamentExists(id);
        if (size != 4 && size != 8 && size != 16) revert InvalidSize(size);
        if (entryFee > MAX_ENTRY_FEE) revert InvalidFee(entryFee);
        if (regClosesAt <= block.timestamp || regClosesAt > block.timestamp + MAX_REGISTRATION) revert InvalidCloseTime(regClosesAt);
        Tournament storage t = _tournaments[id];
        t.size = size;
        t.status = Status.Open;
        t.entryFee = entryFee;
        t.regClosesAt = regClosesAt;
        if (entryFee > 0) {
            _pool[id] = FHE.asEuint64(0);
            FHE.allowThis(_pool[id]);
            _paidMask[id] = FHE.asEuint16(0);
            FHE.allowThis(_paidMask[id]);
        }
        emit TournamentCreated(id, size, entryFee, regClosesAt);
    }

    /// @notice Takes a seat and pays the entry fee in cSKIRM (the caller must have made this
    ///         contract a cSKIRM operator when the fee is not 0).
    function register(bytes32 id) external {
        Tournament storage t = _require(id);
        if (t.status != Status.Open) revert WrongStatus(t.status);
        if (block.timestamp >= t.regClosesAt) revert RegistrationClosed(t.regClosesAt);
        if (t.entrants >= t.size) revert TournamentFull();
        Entry storage e = _entries[id][msg.sender];
        if (e.registered) revert AlreadyRegistered(msg.sender);
        e.registered = true;
        _entrants[id].push(msg.sender);
        uint8 seat = t.entrants;
        t.entrants++;

        bytes32 handle;
        if (t.entryFee > 0) {
            euint64 fee = FHE.asEuint64(t.entryFee);
            FHE.allowTransient(fee, address(credits));
            // Reverts only without operator approval (public anyway); a short balance moves 0.
            euint64 transferred = credits.confidentialTransferFrom(msg.sender, address(this), fee);
            ebool ok = FHE.eq(transferred, t.entryFee);
            euint64 pool = FHE.add(_pool[id], transferred);
            FHE.allowThis(pool);
            _pool[id] = pool;
            euint16 mask = FHE.or(_paidMask[id], FHE.shl(FHE.asEuint16(ok), seat));
            FHE.allowThis(mask);
            _paidMask[id] = mask;
            FHE.allowThis(transferred);
            FHE.allow(transferred, msg.sender);
            FHE.allowThis(ok);
            FHE.allow(ok, msg.sender);
            e.transferred = transferred;
            e.paidOk = ok;
            handle = euint64.unwrap(transferred);
        }
        emit Registered(id, msg.sender, t.entrants, handle);
    }

    /// @notice Closes a full tournament's registration and draws its seed (anyone can call it: the
    ///         seed is drawn by the coprocessor, so the caller cannot influence it). The seed and
    ///         every paid flag become publicly decryptable.
    function closeRegistration(bytes32 id) external {
        Tournament storage t = _require(id);
        if (t.status != Status.Open) revert WrongStatus(t.status);
        if (t.entrants != t.size) revert NotFull(t.entrants, t.size);
        euint64 seed = FHE.randEuint64();
        FHE.allowThis(seed);
        _seedCt[id] = seed;
        t.status = Status.Seeding;
        t.drawnAt = uint64(block.timestamp);
        FHE.makePubliclyDecryptable(seed);
        if (t.entryFee > 0) FHE.makePubliclyDecryptable(_paidMask[id]);
        emit SeedDrawn(id, seedHandles(id));
    }

    /// @notice Stores the seed and the paid flags after checking the KMS proof (anyone can submit
    ///         it: the proof binds the values to the handles, so a forged seed reverts), and builds
    ///         the bracket.
    /// @param abiEncodedClearValues ABI-encoded values in `seedHandles` order (one 32-byte word each).
    /// @param decryptionProof KMS signatures from the relayer's public decryption.
    function finalizeSeed(bytes32 id, bytes calldata abiEncodedClearValues, bytes calldata decryptionProof) external {
        Tournament storage t = _require(id);
        if (t.status != Status.Seeding) revert WrongStatus(t.status);
        bytes32[] memory handles = seedHandles(id);
        if (abiEncodedClearValues.length != handles.length * 32) revert BadClearValues();
        FHE.checkSignatures(handles, abiEncodedClearValues, decryptionProof);
        uint64 seed = uint64(uint256(bytes32(abiEncodedClearValues[0:32])));
        uint256 mask = t.entryFee == 0 ? type(uint256).max : uint256(bytes32(abiEncodedClearValues[32:64]));
        address[] storage entrants = _entrants[id];
        for (uint256 i = 0; i < entrants.length; i++) _entries[id][entrants[i]].paid = (mask >> i) & 1 == 1;
        uint8[] memory order = shuffle(seed, t.size);
        address[] storage bracket = _bracket[id];
        for (uint256 p = 0; p < order.length; p++) bracket.push(entrants[order[p]]);
        t.seed = seed;
        t.status = Status.Running;
        emit SeedRevealed(id, seed, bracket);
    }

    /// @notice Records a bracket match's winner (round 1 first; a match is recordable once both its
    ///         players are known). The final ends the tournament and pays the prizes.
    /// @param round 1-based round.
    /// @param slot 0-based match within the round.
    function recordResult(bytes32 id, uint8 round, uint8 slot, address winner) external onlyOperator {
        Tournament storage t = _require(id);
        if (t.status != Status.Running) revert WrongStatus(t.status);
        uint8 rounds = roundsOf(t.size);
        if (round == 0 || round > rounds || slot >= (t.size >> round)) revert InvalidMatch(round, slot);
        if (_winners[id][round][slot] != address(0)) revert AlreadyRecorded(round, slot);
        (address a, address b) = matchPlayers(id, round, slot);
        if (a == address(0) || b == address(0)) revert MatchNotReady(round, slot);
        if (winner != a && winner != b) revert NotInMatch(winner);
        address loser = winner == a ? b : a;
        if (!_entries[id][winner].paid && _entries[id][loser].paid) revert UnpaidCannotWin(winner);
        _winners[id][round][slot] = winner;
        emit ResultRecorded(id, round, slot, winner, loser);
        if (round == rounds) {
            t.champion = winner;
            t.runnerUp = loser;
            t.status = Status.Done;
            _payPrizes(id, t, winner, loser);
        }
    }

    /// @notice Calls a tournament off: the operator before the end; anyone once registration closed
    ///         without filling, or STALE_TIMEOUT after the draw. Entrants then `refund`.
    function cancel(bytes32 id) external {
        Tournament storage t = _require(id);
        Status s = t.status;
        if (s == Status.Done || s == Status.Cancelled) revert WrongStatus(s);
        if (msg.sender != operator) {
            bool unfilled = s == Status.Open && block.timestamp >= t.regClosesAt;
            bool stale = s != Status.Open && block.timestamp >= t.drawnAt + STALE_TIMEOUT;
            if (!unfilled && !stale) revert NotCancellable();
        }
        t.status = Status.Cancelled;
        emit TournamentCancelled(id, msg.sender);
    }

    /// @notice Sends a cancelled tournament's entrant what actually arrived from them (anyone can
    ///         call it; the money only goes to the entrant), once.
    function refund(bytes32 id, address entrant) external {
        Tournament storage t = _require(id);
        if (t.status != Status.Cancelled) revert WrongStatus(t.status);
        Entry storage e = _entries[id][entrant];
        if (!e.registered) revert NotAnEntrant(entrant);
        if (e.refunded) revert AlreadyRefunded(entrant);
        e.refunded = true;
        bytes32 handle;
        if (t.entryFee > 0) {
            _send(entrant, e.transferred);
            handle = euint64.unwrap(e.transferred);
        }
        emit Refunded(id, entrant, handle);
    }

    // ---------- Views ----------

    /// @notice The public record (status None for an unknown id).
    function getTournament(bytes32 id) external view returns (Tournament memory) {
        return _tournaments[id];
    }

    /// @notice Entrants in registration order (the order `shuffle` permutes).
    function entrantsOf(bytes32 id) external view returns (address[] memory) {
        return _entrants[id];
    }

    /// @notice The seeded bracket (empty until the seed is revealed).
    function bracketOf(bytes32 id) external view returns (address[] memory) {
        return _bracket[id];
    }

    /// @notice A seat: whether it is taken, whether the fee arrived (known once seeded), whether it
    ///         was refunded, and its encrypted handles (what arrived, the paid flag, the prize).
    function entryOf(bytes32 id, address player)
        external
        view
        returns (bool registered, bool paid, bool refunded, bytes32 transferred, bytes32 paidOk, bytes32 prize)
    {
        Entry storage e = _entries[id][player];
        return (e.registered, e.paid, e.refunded, euint64.unwrap(e.transferred), ebool.unwrap(e.paidOk), euint64.unwrap(e.prize));
    }

    /// @notice The recorded winner of (round, slot), or address(0).
    function winnerOf(bytes32 id, uint8 round, uint8 slot) external view returns (address) {
        return _winners[id][round][slot];
    }

    /// @notice The two players of (round, slot): bracket positions in round 1, the feeder matches'
    ///         winners after that (address(0) while unknown). The first is the even feeder (the host).
    function matchPlayers(bytes32 id, uint8 round, uint8 slot) public view returns (address a, address b) {
        if (round == 1) {
            address[] storage bracket = _bracket[id];
            uint256 i = uint256(slot) * 2;
            if (i + 1 >= bracket.length) return (address(0), address(0));
            return (bracket[i], bracket[i + 1]);
        }
        return (_winners[id][round - 1][slot * 2], _winners[id][round - 1][slot * 2 + 1]);
    }

    /// @notice The handles `finalizeSeed` checks: the seed, then the paid mask (bit i set when the
    ///         i-th entrant in registration order paid in full); just the seed for a free tournament.
    ///         Publicly decryptable once drawn.
    function seedHandles(bytes32 id) public view returns (bytes32[] memory handles) {
        bool paidEntry = _tournaments[id].entryFee > 0;
        handles = new bytes32[](paidEntry ? 2 : 1);
        handles[0] = euint64.unwrap(_seedCt[id]);
        if (paidEntry) handles[1] = euint16.unwrap(_paidMask[id]);
    }

    /// @notice Rounds in a bracket of `size` (4 → 2, 8 → 3, 16 → 4).
    function roundsOf(uint8 size) public pure returns (uint8 r) {
        while ((uint256(1) << r) < size) r++;
    }

    /// @notice The bracket order for `n` entrants: Fisher-Yates over 0..n-1 driven by splitmix64(seed)
    ///         (for i from n-1 down to 1, swap i with next() mod (i+1)). Position p holds the
    ///         registration index of the entrant at bracket position p.
    function shuffle(uint64 seed, uint8 n) public pure returns (uint8[] memory order) {
        order = new uint8[](n);
        for (uint8 i = 0; i < n; i++) order[i] = i;
        uint64 state = seed;
        for (uint256 i = n; i > 1; i--) {
            uint64 z;
            unchecked {
                state += 0x9E3779B97F4A7C15;
                z = state;
                z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9;
                z = (z ^ (z >> 27)) * 0x94D049BB133111EB;
                z = z ^ (z >> 31);
            }
            uint256 j = uint256(z) % i;
            (order[i - 1], order[j]) = (order[j], order[i - 1]);
        }
    }

    // ---------- Internals ----------

    function _require(bytes32 id) private view returns (Tournament storage t) {
        t = _tournaments[id];
        if (t.status == Status.None) revert UnknownTournament(id);
    }

    /// @dev The pool goes WINNER_BPS / rest to champion / runner-up, or all to the champion when the
    ///      runner-up never paid. The pool is at most 16 × MAX_ENTRY_FEE, so pool × WINNER_BPS fits 64 bits.
    function _payPrizes(bytes32 id, Tournament storage t, address champion, address runnerUp) private {
        if (t.entryFee == 0) return;
        euint64 pool = _pool[id];
        bool runnerPaid = _entries[id][runnerUp].paid;
        euint64 first = runnerPaid ? FHE.div(FHE.mul(pool, uint64(WINNER_BPS)), uint64(10_000)) : pool;
        FHE.allowThis(first);
        FHE.allow(first, champion);
        _entries[id][champion].prize = first;
        _send(champion, first);
        bytes32 second;
        if (runnerPaid) {
            euint64 rest = FHE.sub(pool, first);
            FHE.allowThis(rest);
            FHE.allow(rest, runnerUp);
            _entries[id][runnerUp].prize = rest;
            _send(runnerUp, rest);
            second = euint64.unwrap(rest);
        }
        emit PrizesPaid(id, champion, runnerUp, euint64.unwrap(first), second);
    }

    /// @dev Confidential transfer out of escrow.
    function _send(address to, euint64 amount) private {
        FHE.allowTransient(amount, address(credits));
        credits.confidentialTransfer(to, amount);
    }
}
