# contracts

`ScoreAnchor.sol` (Solidity, built and tested with Arc Foundry: `arc-forge`, `arc-cast`,
`arc-anvil`). It has no owner and no upgrade path. `anchor(bytes32 root, string calldata uri)` emits
`Anchored(address indexed publisher, bytes32 indexed root, string uri, uint256 timestamp)`.
Written in **M7**; nothing is here yet. Deploying to mainnet needs explicit approval.
