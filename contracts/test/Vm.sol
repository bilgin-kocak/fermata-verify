// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.39;

/// @dev The few Foundry cheatcodes the tests use, declared here so the tests need no library.
/// Signatures as in forge-std's Vm.sol.
interface Vm {
    struct Log {
        bytes32[] topics;
        bytes data;
        address emitter;
    }

    function prank(address sender) external;
    function warp(uint256 timestamp) external;
    function deal(address account, uint256 balance) external;
    function recordLogs() external;
    function getRecordedLogs() external returns (Log[] memory logs);
    function expectRevert(bytes4 selector) external;
    function load(address target, bytes32 slot) external view returns (bytes32 data);
}

Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
