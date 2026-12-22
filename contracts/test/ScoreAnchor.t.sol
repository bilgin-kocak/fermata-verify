// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.39;

import {ScoreAnchor} from "../src/ScoreAnchor.sol";
import {Vm, vm} from "./Vm.sol";

contract ScoreAnchorTest {
    ScoreAnchor internal anchors;

    bytes32 internal constant ROOT = sha256("a run file");
    // keccak256("Anchored(address,bytes32,string,uint256)"), as buyer/src/anchor.ts filters logs on it.
    bytes32 internal constant ANCHORED_TOPIC = 0x53102cde77b0a0c50f5ffdae9955983ef17cff9e7a5ca374ef82fc0ccefc98f2;

    function setUp() public {
        anchors = new ScoreAnchor();
    }

    function anchorAndReadLog(address publisher, bytes32 root, string memory uri, uint256 time)
        internal
        returns (Vm.Log memory)
    {
        vm.warp(time);
        vm.recordLogs();
        vm.prank(publisher);
        anchors.anchor(root, uri);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        require(logs.length == 1, "one log per anchor");
        return logs[0];
    }

    function test_emits_the_publisher_root_uri_and_time() public {
        address publisher = address(0xA11CE);
        Vm.Log memory log = anchorAndReadLog(publisher, ROOT, "urn:fermata-verify:run:testnet-m4-2", 1_800_000_000);
        require(log.emitter == address(anchors), "emitted by the contract");
        require(log.topics.length == 3, "two indexed fields");
        require(log.topics[0] == ANCHORED_TOPIC, "event signature");
        require(log.topics[1] == bytes32(uint256(uint160(publisher))), "publisher is msg.sender");
        require(log.topics[2] == ROOT, "root");
        (string memory uri, uint256 timestamp) = abi.decode(log.data, (string, uint256));
        require(keccak256(bytes(uri)) == keccak256("urn:fermata-verify:run:testnet-m4-2"), "uri");
        require(timestamp == 1_800_000_000, "block timestamp");
    }

    function test_the_event_and_function_are_the_ones_the_tool_uses() public pure {
        require(ScoreAnchor.Anchored.selector == ANCHORED_TOPIC, "event topic");
        require(ScoreAnchor.anchor.selector == bytes4(0x1a8512ea), "anchor(bytes32,string)");
    }

    function test_refuses_a_zero_root() public {
        vm.expectRevert(ScoreAnchor.EmptyRoot.selector);
        anchors.anchor(bytes32(0), "urn:x");
    }

    function test_takes_no_value() public {
        vm.deal(address(this), 1 ether);
        (bool ok,) = address(anchors).call{value: 1}(abi.encodeCall(ScoreAnchor.anchor, (ROOT, "urn:x")));
        require(!ok, "anchor is not payable");
        (ok,) = address(anchors).call{value: 1}("");
        require(!ok, "no receive or fallback");
        require(address(anchors).balance == 0, "holds nothing");
    }

    function test_has_no_owner_and_keeps_nothing() public {
        anchors.anchor(ROOT, "urn:x");
        for (uint256 slot = 0; slot < 4; slot++) {
            require(vm.load(address(anchors), bytes32(slot)) == bytes32(0), "no storage");
        }
        // Anyone can anchor, and the same root again is a new event.
        vm.prank(address(0xB0B));
        anchors.anchor(ROOT, "urn:x");
    }

    function testFuzz_any_publisher_root_and_uri(address publisher, bytes32 root, string calldata uri, uint64 time)
        public
    {
        if (root == bytes32(0) || time == 0) return;
        Vm.Log memory log = anchorAndReadLog(publisher, root, uri, time);
        require(log.topics[1] == bytes32(uint256(uint160(publisher))), "publisher");
        require(log.topics[2] == root, "root");
        (string memory got, uint256 timestamp) = abi.decode(log.data, (string, uint256));
        require(keccak256(bytes(got)) == keccak256(bytes(uri)) && timestamp == time, "data");
    }
}
