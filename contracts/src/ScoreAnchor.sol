// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.39;

/// @title ScoreAnchor
/// @notice Records, in an event, that a publisher committed to a published run file.
/// @dev No owner, no upgrade path, no storage, and it holds no value: `anchor` is not payable.
/// Anyone can anchor; the publisher is whoever sends the transaction. The root is the SHA-256 of
/// the run file in RFC 8785 canonical form (docs/ANCHOR.md), and `uri` says where that file is
/// served. The contract does not check either: a reader recomputes the root from the file.
contract ScoreAnchor {
    /// @notice A publisher committed to the run file whose root is `root`.
    event Anchored(address indexed publisher, bytes32 indexed root, string uri, uint256 timestamp);

    /// @notice A zero root commits to nothing, so it is refused.
    error EmptyRoot();

    /// @notice Emit `Anchored(msg.sender, root, uri, block.timestamp)`.
    function anchor(bytes32 root, string calldata uri) external {
        if (root == bytes32(0)) revert EmptyRoot();
        emit Anchored(msg.sender, root, uri, block.timestamp);
    }
}
