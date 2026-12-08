// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE} from "@fhevm/solidity/lib/FHE.sol";
import {SecretMissions} from "../SecretMissions.sol";

/// @title SecretMissionsHarness
/// @notice Test-only: SecretMissions with a way to let a test account read a day's N, so the tests
///         can submit metrics just at, under and over it. The real contract never grants this. Not deployed.
contract SecretMissionsHarness is SecretMissions {
    constructor(address operator_) SecretMissions(operator_) {}

    /// @notice Grants `who` ACL on `day`'s encrypted target.
    function allowTargetForTest(uint64 day, address who) external {
        FHE.allow(_targets[day], who);
    }
}
