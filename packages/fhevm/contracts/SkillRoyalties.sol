// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title SkillRoyalties
/// @author skirm
/// @notice Confidential royalties in cSKIRM for skill writers. When a skill version (bought on the
///         Exchange, won in a sealed SkillAuction, or any other minted skill) helps its holder win a
///         ranked match, its writer earns a royalty. Everyone can see that writer X earned an accrual
///         and that X claimed; only X can decrypt how much.
/// @dev Pool. The pool is whatever cSKIRM this contract holds beyond what it already owes writers:
///      `pool = balanceOf(this) - owed`, computed under FHE. Anything that lands here funds it:
///        - SkillAuction's treasury fee, once the auction owner points its treasury here
///          (`SkillAuction.setFee(royalties, bps)`): every sale on the Exchange tops the pool up;
///        - `fund(amount)`, open to anyone (the amount stays encrypted; who funded is public);
///        - a plain cSKIRM `confidentialTransfer` to this address.
///      Nobody can read the pool or the owed total, the owner included: only this contract holds
///      ACL access to them.
///      Accrual. After a ranked win the operator (the game server) sends one `accrue` per match
///      listing (writer, skillRef, tier) for each equipped skill of the winning crew. Each accrual is
///      the tier's encrypted rate plus an encrypted random bonus in [0, JITTER), drawn from the pool:
///      `granted = pool >= amount ? amount : 0`, chosen with `FHE.select`, so a short pool grants 0
///      with no branch and no revert (nobody learns the pool ran dry). Rates start from public
///      constructor values; the owner can replace them with sealed rates (`setSealedRates`) only it
///      and this contract can read. With the bonus, even public rates never add up to a writer's
///      exact earnings.
///      Claim. The writer calls `claim()`, which moves its whole accrued balance to it by confidential
///      transfer and adds it to its encrypted claimed total. A claim with nothing new moves 0.
contract SkillRoyalties is ZamaEthereumConfig, Ownable2Step {
    /// @notice Accrual tiers by match type: 0 ranked, 1 ranked with both crews sealed on SkirmMatch.
    uint8 public constant TIERS = 2;
    /// @notice Each accrual adds an encrypted random bonus in [0, JITTER) base units (a power of two).
    uint64 public constant JITTER = 1 << 18;
    /// @notice Most accruals per `accrue` call (keeps one call well under the HCU limits).
    uint256 public constant MAX_BATCH = 8;

    /// @notice One accrual in an `accrue` batch.
    /// @param writer The skill writer's linked EVM address.
    /// @param skillRef keccak256("skirm-skill:<skillId>:<version>"), as SkillAuction uses.
    /// @param tier The match type (0 .. TIERS - 1).
    struct Accrual {
        address writer;
        bytes32 skillRef;
        uint8 tier;
    }

    /// @notice A writer's public record: how many accruals and claims it has (transactions are public anyway).
    struct Writer {
        uint32 accruals;
        uint32 claims;
        uint64 lastClaimAt;
    }

    /// @notice The cSKIRM token.
    IERC7984 public immutable credits;
    /// @notice The game server signer that records accruals.
    address public operator;
    /// @notice Whether the per-tier rates are sealed (set from encrypted inputs) or public.
    bool public ratesSealed;
    /// @notice The public rates, while `ratesSealed` is false (zeroed once sealed).
    uint64[TIERS] public publicRates;

    euint64[TIERS] private _rates;
    euint64 private _owed;
    mapping(address writer => Writer) private _writers;
    mapping(address writer => euint64) private _accrued;
    mapping(address writer => euint64) private _claimed;
    mapping(address writer => mapping(bytes32 skillRef => euint64)) private _earned;
    mapping(bytes32 matchKey => bool) private _matchDone;

    /// @notice `from` added cSKIRM to the pool (the amount stays encrypted).
    event Funded(address indexed from, bytes32 amountHandle);
    /// @notice One accrual of a match: `writer` earned an encrypted amount for `skillRef`.
    event Accrued(bytes32 indexed matchKey, address indexed writer, bytes32 indexed skillRef, uint8 tier, bytes32 grantedHandle);
    /// @notice `writer` claimed its accrued royalties (the amount stays encrypted).
    event Claimed(address indexed writer, uint32 claims, bytes32 sentHandle);
    event OperatorSet(address indexed operator);
    event RatesSet(bool isSealed, uint64[TIERS] rates);

    error ZeroAddress();
    error NotOperator(address caller);
    error InvalidMatchKey();
    error AlreadyAccrued(bytes32 matchKey);
    error EmptyBatch();
    error BatchTooLarge(uint256 size);
    error InvalidTier(uint8 tier);
    error NothingToClaim(address writer);

    modifier onlyOperator() {
        if (msg.sender != operator) revert NotOperator(msg.sender);
        _;
    }

    /// @param credits_ The cSKIRM token.
    /// @param operator_ The game server signer.
    /// @param rates_ Public per-win base rates by tier, in cSKIRM base units.
    constructor(IERC7984 credits_, address operator_, uint64[TIERS] memory rates_) Ownable(msg.sender) {
        if (address(credits_) == address(0) || operator_ == address(0)) revert ZeroAddress();
        credits = credits_;
        operator = operator_;
        emit OperatorSet(operator_);
        _setPublicRates(rates_);
    }

    /// @notice Changes the game server signer.
    function setOperator(address operator_) external onlyOwner {
        if (operator_ == address(0)) revert ZeroAddress();
        operator = operator_;
        emit OperatorSet(operator_);
    }

    /// @notice Sets public per-tier rates (base units).
    function setRates(uint64[TIERS] calldata rates_) external onlyOwner {
        _setPublicRates(rates_);
    }

    /// @notice Sets sealed per-tier rates from encrypted inputs: only the owner and this contract can
    ///         read them, so not even the rate is public.
    /// @param encRates One encrypted uint64 per tier, under `inputProof`.
    function setSealedRates(externalEuint64[TIERS] calldata encRates, bytes calldata inputProof) external onlyOwner {
        for (uint256 i = 0; i < TIERS; i++) {
            euint64 r = FHE.fromExternal(encRates[i], inputProof);
            FHE.allowThis(r);
            FHE.allow(r, msg.sender);
            _rates[i] = r;
            publicRates[i] = 0;
        }
        ratesSealed = true;
        emit RatesSet(true, publicRates);
    }

    /// @notice Adds an encrypted amount of the caller's cSKIRM to the pool. The caller must have made
    ///         this contract a cSKIRM operator; a short balance moves 0 (ERC-7984 does not revert).
    function fund(externalEuint64 encAmount, bytes calldata inputProof) external {
        euint64 amount = FHE.fromExternal(encAmount, inputProof);
        FHE.allowTransient(amount, address(credits));
        euint64 moved = credits.confidentialTransferFrom(msg.sender, address(this), amount);
        emit Funded(msg.sender, euint64.unwrap(moved));
    }

    /// @notice Records the royalties of one ranked win: one accrual per equipped skill of the winning
    ///         crew. Each draws its tier's rate plus the random bonus from the pool, or 0 when the pool
    ///         is short (branch-free). Each match key is accrued once.
    /// @param matchKey keccak256 of the off-chain match id (the key SkirmMatch uses).
    /// @param items The accruals (1 .. MAX_BATCH).
    function accrue(bytes32 matchKey, Accrual[] calldata items) external onlyOperator {
        if (matchKey == bytes32(0)) revert InvalidMatchKey();
        if (_matchDone[matchKey]) revert AlreadyAccrued(matchKey);
        uint256 n = items.length;
        if (n == 0) revert EmptyBatch();
        if (n > MAX_BATCH) revert BatchTooLarge(n);
        _matchDone[matchKey] = true;

        // What the pool can still pay: the balance minus what is owed (owed <= balance always holds,
        // since nothing is granted that the balance does not cover).
        euint64 balance = credits.confidentialBalanceOf(address(this));
        euint64 available = FHE.sub(balance, _owed);
        euint64 zero = FHE.asEuint64(0);
        for (uint256 i = 0; i < n; i++) {
            Accrual calldata a = items[i];
            if (a.writer == address(0)) revert ZeroAddress();
            if (a.tier >= TIERS) revert InvalidTier(a.tier);
            euint64 amount = FHE.add(_rates[a.tier], FHE.randEuint64(JITTER));
            ebool covered = FHE.ge(available, amount);
            euint64 granted = FHE.select(covered, amount, zero);
            available = FHE.sub(available, granted);
            _owed = FHE.add(_owed, granted);
            _accrued[a.writer] = _store(FHE.add(_accrued[a.writer], granted), a.writer);
            _earned[a.writer][a.skillRef] = _store(FHE.add(_earned[a.writer][a.skillRef], granted), a.writer);
            FHE.allowThis(granted);
            FHE.allow(granted, a.writer);
            _writers[a.writer].accruals++;
            emit Accrued(matchKey, a.writer, a.skillRef, a.tier, euint64.unwrap(granted));
        }
        FHE.allowThis(_owed);
    }

    /// @notice Pays the caller its whole accrued balance by confidential transfer. A claim with
    ///         nothing accrued since the last one moves 0.
    /// @return sent Handle of the amount transferred (only the caller can decrypt it).
    function claim() external returns (euint64 sent) {
        Writer storage w = _writers[msg.sender];
        if (w.accruals == 0) revert NothingToClaim(msg.sender);
        euint64 due = _accrued[msg.sender];
        FHE.allowTransient(due, address(credits));
        // The pool always covers what is owed, so this moves `due` in full; the returned handle is
        // still what counts.
        sent = credits.confidentialTransfer(msg.sender, due);
        _owed = FHE.sub(_owed, sent);
        FHE.allowThis(_owed);
        _accrued[msg.sender] = _store(FHE.sub(due, sent), msg.sender);
        _claimed[msg.sender] = _store(FHE.add(_claimed[msg.sender], sent), msg.sender);
        FHE.allowThis(sent);
        FHE.allow(sent, msg.sender);
        w.claims++;
        w.lastClaimAt = uint64(block.timestamp);
        emit Claimed(msg.sender, w.claims, euint64.unwrap(sent));
    }

    /// @notice `writer`'s public record (accrual and claim counts).
    function writerOf(address writer) external view returns (Writer memory) {
        return _writers[writer];
    }

    /// @notice `writer`'s encrypted handles: accrued and unclaimed, and claimed in total (zero
    ///         handles before the first accrual / claim). Only `writer` can decrypt them.
    function royaltiesOf(address writer) external view returns (bytes32 accrued, bytes32 claimed) {
        return (euint64.unwrap(_accrued[writer]), euint64.unwrap(_claimed[writer]));
    }

    /// @notice What `skillRef` has earned `writer` in total (encrypted; only `writer` can decrypt it).
    function earnedOf(address writer, bytes32 skillRef) external view returns (bytes32) {
        return euint64.unwrap(_earned[writer][skillRef]);
    }

    /// @notice Whether a match's royalties were recorded.
    function matchAccrued(bytes32 matchKey) external view returns (bool) {
        return _matchDone[matchKey];
    }

    /// @notice The owner's handle of a tier's rate (decryptable by the owner when sealed).
    function rateHandle(uint8 tier) external view returns (bytes32) {
        if (tier >= TIERS) revert InvalidTier(tier);
        return euint64.unwrap(_rates[tier]);
    }

    function _setPublicRates(uint64[TIERS] memory rates_) private {
        for (uint256 i = 0; i < TIERS; i++) {
            euint64 r = FHE.asEuint64(rates_[i]);
            FHE.allowThis(r);
            _rates[i] = r;
            publicRates[i] = rates_[i];
        }
        ratesSealed = false;
        emit RatesSet(false, rates_);
    }

    /// @dev Keeps a writer's handle readable by this contract and the writer only.
    function _store(euint64 v, address writer) private returns (euint64) {
        FHE.allowThis(v);
        FHE.allow(v, writer);
        return v;
    }
}
