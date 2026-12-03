// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title SeasonPrizes
/// @author skirm
/// @notice Season prize pools paid in cSKIRM (ERC-7984), confidentially. Anyone adds encrypted
///         cSKIRM to a season's pool while it runs; at season end the game server (the operator)
///         posts the final top N of the ladder and the contract pays each place its fixed share of
///         the pool by confidential transfer. Contributions, the pool and every prize stay FHE
///         ciphertexts: a contributor can decrypt its own contribution, a winner its own prize, and
///         nobody else (the operator included) learns any amount.
/// @dev Design.
///      - Seasons are keyed by the off-chain season number (`seasons.number` in the database, from 1).
///        There is no "open" step: any season not yet paid takes contributions, so the pool of the
///        current season can be funded from its first minute.
///      - `fund` pulls the encrypted amount with `confidentialTransferFrom` (the funder first makes
///        this contract a cSKIRM operator) and adds what *actually arrived*: ERC-7984 moves 0 instead
///        of reverting on a short balance, so an unfunded contribution silently adds 0.
///      - The split is fixed by the owner (`setSplits`, basis points per place, best first, summing to
///        at most 10000), not posted with the payout: the operator chooses who placed where, never how
///        much a place is worth. The default mirrors the off-chain season split
///        (packages/shared DEFAULTS.season.splitBps).
///      - `payout(season, winners)` (operator, once per season) pays place i
///            share_i = floor(pot / 10000) * splits[i]          (pot = the season's pool + the carry)
///        by confidential transfer. FHE division only takes a plaintext divisor, so the pot is divided
///        once into one basis point (`unit`) and every share is a plaintext multiple of it: one
///        division per payout and a scalar multiply per place, which keeps ten places inside the
///        per-transaction HCU limit. share_i <= pot * splits[i] / 10000, so the shares never exceed
///        the pot. A zero address in `winners` is a place whose player has no linked wallet: its
///        share is not paid. Whatever no place takes (unlinked or empty places, splits under 10000,
///        the pot % 10000 dust, under 0.01 cSKIRM) is the carry, added to the next season paid out,
///        so nothing is ever stranded.
///      - Guards: a season is paid once (`AlreadyPaid`), and the same address cannot hold two places
///        in one payout (`DuplicateWinner`). Contributions to a paid season revert.
///      - No public reveal of the pool. The splits are public, so a public pool total would give away
///        every prize (prize_i = pool * split_i), which defeats the point of paying confidentially,
///        and a total revealed during the season would also let anyone diff two reveals around a
///        contribution and learn its amount. What the public sees: how many contributions a season
///        took, that a payout happened, and which addresses placed (the standings are public on the
///        leaderboard anyway). One inherent limit: a winner knows its own prize and the public split,
///        so it can work out the pot; amounts stay hidden from everyone who did not place.
///      ACL: the pool and the carry are readable by this contract only; each contribution total by
///      its funder; each prize by its winner (the token grants it on transfer).
contract SeasonPrizes is ZamaEthereumConfig, Ownable2Step {
    /// @notice Basis points in a whole pool.
    uint16 public constant BPS = 10_000;
    /// @notice Most paid places (bounds the payout's FHE work under the per-transaction HCU limit).
    uint8 public constant MAX_PLACES = 10;

    /// @notice Public season record.
    /// @param paid True once `payout` ran (the season then takes no more contributions).
    /// @param contributions Contributions so far (the count is public, amounts are not).
    /// @param winners Places paid at payout (nonzero addresses).
    /// @param paidAt Payout timestamp (0 before).
    struct Season {
        bool paid;
        uint32 contributions;
        uint8 winners;
        uint64 paidAt;
    }

    /// @notice The cSKIRM token prizes are paid in.
    IERC7984 public immutable credits;
    /// @notice The game server signer that posts the final standings.
    address public operator;

    uint16[] private _splits;
    mapping(uint256 season => Season) private _seasons;
    mapping(uint256 season => euint64) private _pool;
    mapping(uint256 season => mapping(address funder => euint64)) private _contribution;
    mapping(uint256 season => mapping(address winner => euint64)) private _prize;
    mapping(uint256 season => address[]) private _winners;
    /// @dev What earlier payouts left unpaid; rolls into the next payout.
    euint64 private _carry;

    /// @notice `funder` added to `season`'s pool. `totalHandle` is its contribution total (only it can decrypt).
    event Funded(uint256 indexed season, address indexed funder, uint32 contributions, bytes32 totalHandle);
    /// @notice `winner` (place `place`, 1-based) was paid. `prizeHandle` is the amount (only it can decrypt).
    event PrizePaid(uint256 indexed season, address indexed winner, uint8 place, bytes32 prizeHandle);
    /// @notice `season` was paid out to `winners` places.
    event SeasonPaid(uint256 indexed season, uint8 winners);
    event OperatorSet(address indexed operator);
    event SplitsSet(uint16[] splits);

    error ZeroAddress();
    error NotOperator(address caller);
    error InvalidSeason();
    error InvalidSplits();
    error AlreadyPaid(uint256 season);
    error TooManyWinners(uint256 count, uint256 places);
    error DuplicateWinner(address winner);

    modifier onlyOperator() {
        if (msg.sender != operator) revert NotOperator(msg.sender);
        _;
    }

    /// @param credits_ The cSKIRM token.
    /// @param operator_ The game server signer.
    /// @param splits_ Basis points per place, best first (1..MAX_PLACES entries, summing to at most 10000).
    constructor(IERC7984 credits_, address operator_, uint16[] memory splits_) Ownable(msg.sender) {
        if (address(credits_) == address(0) || operator_ == address(0)) revert ZeroAddress();
        credits = credits_;
        operator = operator_;
        _setSplits(splits_);
        _carry = FHE.asEuint64(0);
        FHE.allowThis(_carry);
        emit OperatorSet(operator_);
    }

    /// @notice Changes the game server signer.
    function setOperator(address operator_) external onlyOwner {
        if (operator_ == address(0)) revert ZeroAddress();
        operator = operator_;
        emit OperatorSet(operator_);
    }

    /// @notice Changes the split for payouts from now on.
    function setSplits(uint16[] calldata splits_) external onlyOwner {
        _setSplits(splits_);
    }

    /// @notice Adds encrypted cSKIRM to `season`'s pool. Only what actually arrived counts (a short
    ///         balance adds 0).
    /// @dev The caller must have made this contract a cSKIRM operator (`setOperator` on the token).
    /// @param season The season number (nonzero, not yet paid).
    /// @param encryptedAmount Encrypted amount (input for this contract and the caller).
    /// @param inputProof Proof attached to the encrypted input.
    function fund(uint256 season, externalEuint64 encryptedAmount, bytes calldata inputProof) external {
        if (season == 0) revert InvalidSeason();
        Season storage s = _seasons[season];
        if (s.paid) revert AlreadyPaid(season);

        euint64 amount = FHE.fromExternal(encryptedAmount, inputProof);
        FHE.allowTransient(amount, address(credits));
        // Reverts only without operator approval (public anyway); a short balance moves 0.
        euint64 received = credits.confidentialTransferFrom(msg.sender, address(this), amount);

        euint64 pool = _pool[season];
        pool = FHE.isInitialized(pool) ? FHE.add(pool, received) : received;
        FHE.allowThis(pool);
        _pool[season] = pool;

        euint64 mine = _contribution[season][msg.sender];
        mine = FHE.isInitialized(mine) ? FHE.add(mine, received) : received;
        FHE.allowThis(mine);
        FHE.allow(mine, msg.sender);
        _contribution[season][msg.sender] = mine;

        s.contributions++;
        emit Funded(season, msg.sender, s.contributions, euint64.unwrap(mine));
    }

    /// @notice Pays `season` out to its final standings: place i gets `splits[i]` of the pot (pool +
    ///         carry) by confidential transfer. Once per season.
    /// @param season The season number.
    /// @param winners Final standings, best first (at most `splits.length`); address(0) for a place
    ///        whose player has no linked wallet (its share is carried).
    function payout(uint256 season, address[] calldata winners) external onlyOperator {
        if (season == 0) revert InvalidSeason();
        Season storage s = _seasons[season];
        if (s.paid) revert AlreadyPaid(season);
        uint256 places = _splits.length;
        if (winners.length > places) revert TooManyWinners(winners.length, places);
        for (uint256 i = 0; i < winners.length; i++) {
            if (winners[i] == address(0)) continue;
            for (uint256 j = 0; j < i; j++) if (winners[j] == winners[i]) revert DuplicateWinner(winners[i]);
        }
        s.paid = true;
        s.paidAt = uint64(block.timestamp);

        euint64 pool = _pool[season];
        euint64 pot = FHE.isInitialized(pool) ? FHE.add(pool, _carry) : _carry;
        // One basis point of the pot; every share is a plaintext multiple of it.
        euint64 unit = FHE.div(pot, uint64(BPS));
        uint64 paidBps;
        uint8 count;
        for (uint256 i = 0; i < winners.length; i++) {
            if (winners[i] == address(0)) continue;
            paidBps += _pay(season, winners[i], i, unit);
            count++;
        }
        // The contract holds the whole pot, so every transfer moves its full share and what is left
        // is pot - unit * paidBps (>= the pot % 10000 dust, since paidBps <= 10000).
        _carry = FHE.sub(pot, FHE.mul(unit, paidBps));
        FHE.allowThis(_carry);
        s.winners = count;
        emit SeasonPaid(season, count);
    }

    /// @notice The public season record.
    function getSeason(uint256 season) external view returns (Season memory) {
        return _seasons[season];
    }

    /// @notice The split, basis points per place, best first.
    function splits() external view returns (uint16[] memory) {
        return _splits;
    }

    /// @notice The addresses paid for `season`, best first (empty before payout).
    function winnersOf(uint256 season) external view returns (address[] memory) {
        return _winners[season];
    }

    /// @notice `funder`'s contribution total to `season` (bytes32(0) if none). Only it can decrypt it.
    function contributionOf(uint256 season, address funder) external view returns (bytes32) {
        return euint64.unwrap(_contribution[season][funder]);
    }

    /// @notice `winner`'s prize for `season` (bytes32(0) if it was not paid). Only it can decrypt it.
    function prizeOf(uint256 season, address winner) external view returns (bytes32) {
        return euint64.unwrap(_prize[season][winner]);
    }

    /// @notice The encrypted pool handle (bytes32(0) before the first contribution); this contract only.
    function poolHandle(uint256 season) external view returns (bytes32) {
        return euint64.unwrap(_pool[season]);
    }

    /// @dev Pays place `i` (0-based) its share, `unit * splits[i]`; returns the basis points paid.
    function _pay(uint256 season, address w, uint256 i, euint64 unit) private returns (uint64 bps) {
        bps = _splits[i];
        euint64 share = FHE.mul(unit, bps);
        FHE.allowTransient(share, address(credits));
        // The token grants this contract and the winner access to the amount sent.
        euint64 sent = credits.confidentialTransfer(w, share);
        _prize[season][w] = sent;
        _winners[season].push(w);
        emit PrizePaid(season, w, uint8(i + 1), euint64.unwrap(sent));
    }

    function _setSplits(uint16[] memory splits_) private {
        uint256 n = splits_.length;
        if (n == 0 || n > MAX_PLACES) revert InvalidSplits();
        uint256 sum;
        for (uint256 i = 0; i < n; i++) sum += splits_[i];
        if (sum > BPS) revert InvalidSplits();
        _splits = splits_;
        emit SplitsSet(splits_);
    }
}
