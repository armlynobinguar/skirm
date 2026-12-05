// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, euint128, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title AgentRentals
/// @author skirm
/// @notice One-match agent rentals paid in cSKIRM (ERC-7984) with sealed prices. An owner offers an
///         off-chain agent at an encrypted price per match; a renter pays an encrypted amount. The
///         contract checks `amount >= price` under FHE, pays the owner, refunds the change and, once
///         the one-bit outcome is opened with a KMS proof, emits `Rented`, which the api turns into a
///         one-match pass. Neither the price nor the amount paid is ever public.
/// @dev Design.
///      - `postOffer` stores the price as a ciphertext readable by the owner and this contract only.
///        The fee and the owner's share are computed from it under FHE right away, with the fee terms
///        of that moment, so `rent` does no multiplication.
///      - `rent` pulls the encrypted amount with `confidentialTransferFrom` (the renter first makes
///        this contract a cSKIRM operator). ERC-7984 moves 0 on a short balance instead of reverting,
///        so only what *actually arrived* counts. Then, branch-free:
///            ok     = transferred >= price
///            owner  = ok ? price - fee : 0
///            fee    = ok ? fee : 0
///            refund = ok ? transferred - price : transferred
///        All three are sent in the same transaction (a zero transfer is indistinguishable from any
///        other), so the contract never holds a renter's credits past `rent`.
///      - `ok` is the only value ever opened: `rent` makes it publicly decryptable and `confirm`
///        (anyone) checks the KMS proof, then emits `Rented` (or `RentRefused`). One bit, "the payment
///        covered the price", is inherent to a sale that either happens or does not.
///      ACL: the price, fee and owner share are readable by this contract (and the price by its
///      owner); each payment's amount is readable by the renter; the renter and the owner can each
///      read what was sent to them through their cSKIRM balance.
contract AgentRentals is ZamaEthereumConfig, Ownable2Step {
    /// @notice Highest treasury fee, in basis points of the price (10%).
    uint16 public constant MAX_FEE_BPS = 1000;

    /// @notice A rental's lifecycle. None → Pending (paid, outcome being opened) → Granted or Refused.
    enum PassStatus {
        None,
        Pending,
        Granted,
        Refused
    }

    /// @notice Public offer record (the price is not here: it is a ciphertext).
    /// @param owner Who posted it and gets paid.
    /// @param agentRef Opaque reference to the off-chain agent: keccak256 of "skirm-agent:<agentId>"
    ///        (`agentRefPreimage` in packages/shared/src/sealed-rental.ts).
    /// @param active False once withdrawn; a withdrawn offer cannot be rented.
    /// @param feeBps The fee on the price, fixed when the offer was posted (0 without a treasury).
    /// @param treasury Where the fee goes, fixed when the offer was posted.
    /// @param rentals Rentals granted so far (public: that a rental happened is public).
    struct Offer {
        address owner;
        bytes32 agentRef;
        bool active;
        uint16 feeBps;
        address treasury;
        uint32 rentals;
    }

    /// @notice Public pass record. `passId` is the rental's id from `rent` on.
    struct Pass {
        uint256 offerId;
        address renter;
        PassStatus status;
    }

    /// @dev The sealed side of an offer, readable by this contract (the price also by its owner).
    struct SealedOffer {
        euint64 price;
        euint64 fee;
        euint64 ownerShare;
    }

    /// @notice The cSKIRM token rentals are paid in.
    IERC7984 public immutable credits;
    /// @notice Fee recipient for new offers (address(0) for none).
    address public treasury;
    /// @notice Fee on the price, in basis points, for new offers.
    uint16 public feeBps;
    /// @notice Id the next offer gets (ids start at 1).
    uint256 public nextOfferId = 1;
    /// @notice Id the next rental gets (ids start at 1).
    uint256 public nextPassId = 1;

    mapping(uint256 offerId => Offer) private _offers;
    mapping(uint256 offerId => SealedOffer) private _sealed;
    mapping(uint256 passId => Pass) private _passes;
    /// @dev The "payment covered the price" flag of each rental (publicly decryptable).
    mapping(uint256 passId => ebool) private _ok;
    /// @dev What the renter sent (only the renter and this contract can read it).
    mapping(uint256 passId => euint64) private _paid;

    /// @notice An owner offered an agent for rent at a sealed price. `priceHandle` only it can decrypt.
    event OfferPosted(uint256 indexed offerId, address indexed owner, bytes32 indexed agentRef, bytes32 priceHandle);
    /// @notice The owner withdrew its offer.
    event OfferWithdrawn(uint256 indexed offerId, address indexed owner);
    /// @notice A renter paid for offer `offerId`; `okHandle` (amount >= price) is open for public decryption.
    event RentRequested(uint256 indexed passId, uint256 indexed offerId, address indexed renter, bytes32 okHandle);
    /// @notice The payment covered the price: `renter` holds pass `passId` for one match with the offer's agent.
    event Rented(uint256 indexed passId, uint256 indexed offerId, address indexed renter);
    /// @notice The payment was short: it was refunded in full and no pass was granted.
    event RentRefused(uint256 indexed passId, uint256 indexed offerId, address indexed renter);
    /// @notice The owner changed the fee terms for new offers.
    event FeeSet(address indexed treasury, uint16 feeBps);

    error ZeroAddress();
    error InvalidFee(uint16 feeBps);
    error InvalidAgentRef();
    error UnknownOffer(uint256 offerId);
    error OfferNotActive(uint256 offerId);
    error NotOfferOwner(address caller);
    error OwnerCannotRent();
    error UnknownPass(uint256 passId);
    error PassNotPending(PassStatus status);

    /// @param credits_ The cSKIRM token.
    /// @param treasury_ Fee recipient (address(0) for none).
    /// @param feeBps_ Fee on the price, at most MAX_FEE_BPS (default 0).
    constructor(IERC7984 credits_, address treasury_, uint16 feeBps_) Ownable(msg.sender) {
        if (address(credits_) == address(0)) revert ZeroAddress();
        if (feeBps_ > MAX_FEE_BPS) revert InvalidFee(feeBps_);
        credits = credits_;
        treasury = treasury_;
        feeBps = feeBps_;
        emit FeeSet(treasury_, feeBps_);
    }

    /// @notice Changes the fee terms for offers posted from now on (existing offers keep theirs).
    function setFee(address treasury_, uint16 feeBps_) external onlyOwner {
        if (feeBps_ > MAX_FEE_BPS) revert InvalidFee(feeBps_);
        treasury = treasury_;
        feeBps = feeBps_;
        emit FeeSet(treasury_, feeBps_);
    }

    /// @notice Offers an agent for rent at a sealed price per match.
    /// @param agentRef The off-chain agent (nonzero).
    /// @param encryptedPrice Encrypted price in cSKIRM base units (input for this contract and the caller).
    /// @param inputProof Proof attached to the encrypted input.
    /// @return offerId The new offer's id.
    function postOffer(bytes32 agentRef, externalEuint64 encryptedPrice, bytes calldata inputProof) external returns (uint256 offerId) {
        if (agentRef == bytes32(0)) revert InvalidAgentRef();
        euint64 price = FHE.fromExternal(encryptedPrice, inputProof);
        // No treasury means no fee, whatever feeBps says (nothing would receive it).
        uint16 bps = treasury == address(0) ? 0 : feeBps;
        euint64 fee = FHE.asEuint64(0);
        euint64 ownerShare = price;
        if (bps != 0) {
            // Widened to 128 bits so price * bps cannot wrap; the quotient is below the price.
            fee = FHE.asEuint64(FHE.div(FHE.mul(FHE.asEuint128(price), uint128(bps)), uint128(10_000)));
            ownerShare = FHE.sub(price, fee);
        }
        FHE.allowThis(price);
        FHE.allow(price, msg.sender);
        FHE.allowThis(fee);
        FHE.allowThis(ownerShare);

        offerId = nextOfferId++;
        _offers[offerId] = Offer({owner: msg.sender, agentRef: agentRef, active: true, feeBps: bps, treasury: treasury, rentals: 0});
        _sealed[offerId] = SealedOffer({price: price, fee: fee, ownerShare: ownerShare});
        emit OfferPosted(offerId, msg.sender, agentRef, euint64.unwrap(price));
    }

    /// @notice Withdraws an offer (its owner only). Rentals already paid still confirm.
    function withdrawOffer(uint256 offerId) external {
        Offer storage o = _requireOffer(offerId);
        if (msg.sender != o.owner) revert NotOfferOwner(msg.sender);
        if (!o.active) revert OfferNotActive(offerId);
        o.active = false;
        emit OfferWithdrawn(offerId, msg.sender);
    }

    /// @notice Rents the offer's agent for one match. The amount is pulled, checked against the sealed
    ///         price under FHE, the owner is paid and the change (or everything, if short) refunded.
    /// @dev The caller must have made this contract a cSKIRM operator (`setOperator`). The outcome
    ///      opens with `confirm`.
    /// @param offerId The offer.
    /// @param encryptedAmount Encrypted amount (input for this contract and the caller).
    /// @param inputProof Proof attached to the encrypted input.
    /// @return passId The rental's id.
    function rent(uint256 offerId, externalEuint64 encryptedAmount, bytes calldata inputProof) external returns (uint256 passId) {
        Offer storage o = _requireOffer(offerId);
        if (!o.active) revert OfferNotActive(offerId);
        if (msg.sender == o.owner) revert OwnerCannotRent();

        euint64 amount = FHE.fromExternal(encryptedAmount, inputProof);
        FHE.allowTransient(amount, address(credits));
        // Reverts only without operator approval (public anyway); a short balance moves 0.
        euint64 transferred = credits.confidentialTransferFrom(msg.sender, address(this), amount);

        SealedOffer storage s = _sealed[offerId];
        ebool ok = FHE.ge(transferred, s.price);
        euint64 zero = FHE.asEuint64(0);
        euint64 refund = FHE.select(ok, FHE.sub(transferred, s.price), transferred);
        _send(o.owner, FHE.select(ok, s.ownerShare, zero));
        if (o.feeBps != 0) _send(o.treasury, FHE.select(ok, s.fee, zero));
        _send(msg.sender, refund);

        passId = nextPassId++;
        _passes[passId] = Pass({offerId: offerId, renter: msg.sender, status: PassStatus.Pending});
        FHE.allowThis(ok);
        FHE.makePubliclyDecryptable(ok);
        _ok[passId] = ok;
        FHE.allowThis(transferred);
        FHE.allow(transferred, msg.sender);
        _paid[passId] = transferred;
        emit RentRequested(passId, offerId, msg.sender, ebool.unwrap(ok));
    }

    /// @notice Records a rental's outcome after checking the KMS decryption proof of its `ok` flag:
    ///         `Rented` (the api grants the pass) or `RentRefused`.
    /// @dev Anyone can submit it: the proof binds the value to the handle, so a forged value reverts.
    /// @param passId The rental.
    /// @param abiEncodedClearValue ABI-encoded flag (0 or 1), for `okHandle(passId)`.
    /// @param decryptionProof KMS signatures from the relayer's public decryption.
    function confirm(uint256 passId, bytes calldata abiEncodedClearValue, bytes calldata decryptionProof) external {
        Pass storage p = _passes[passId];
        if (p.status == PassStatus.None) revert UnknownPass(passId);
        if (p.status != PassStatus.Pending) revert PassNotPending(p.status);
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = ebool.unwrap(_ok[passId]);
        FHE.checkSignatures(handles, abiEncodedClearValue, decryptionProof);
        bool ok = abi.decode(abiEncodedClearValue, (uint256)) != 0;
        if (ok) {
            p.status = PassStatus.Granted;
            _offers[p.offerId].rentals++;
            emit Rented(passId, p.offerId, p.renter);
        } else {
            p.status = PassStatus.Refused;
            emit RentRefused(passId, p.offerId, p.renter);
        }
    }

    /// @notice The public offer record.
    function getOffer(uint256 offerId) external view returns (Offer memory) {
        return _offers[offerId];
    }

    /// @notice The public pass record.
    function getPass(uint256 passId) external view returns (Pass memory) {
        return _passes[passId];
    }

    /// @notice The sealed price handle (only the offer's owner and this contract can decrypt it).
    function priceHandle(uint256 offerId) external view returns (bytes32) {
        return euint64.unwrap(_sealed[offerId].price);
    }

    /// @notice The rental's "payment covered the price" handle, publicly decryptable for `confirm`.
    function okHandle(uint256 passId) external view returns (bytes32) {
        return ebool.unwrap(_ok[passId]);
    }

    /// @notice What the renter sent for this rental (only the renter can decrypt it).
    function paidHandle(uint256 passId) external view returns (bytes32) {
        return euint64.unwrap(_paid[passId]);
    }

    function _requireOffer(uint256 offerId) private view returns (Offer storage o) {
        o = _offers[offerId];
        if (o.owner == address(0)) revert UnknownOffer(offerId);
    }

    /// @dev Confidential transfer out of this contract.
    function _send(address to, euint64 amount) private {
        FHE.allowTransient(amount, address(credits));
        credits.confidentialTransfer(to, amount);
    }
}
