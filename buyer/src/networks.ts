/**
 * Arc network facts used by the buyer.
 *
 * Checked on 2026-12-21 against docs.arc.io (rpc-endpoints, contract-addresses) and
 * developers.circle.com (Gateway supported blockchains, Agent Wallet supported blockchains), and
 * against CHAIN_CONFIGS in @circle-fin/x402-batching 4.0.0. See docs/PORTING_NOTES.md before
 * changing anything here.
 */

export type ChainName = "arcTestnet" | "arc";

export type Address = `0x${string}`;

export interface ArcNetwork {
  /** `SupportedChainName` in @circle-fin/x402-batching. */
  readonly sdkChain: ChainName;
  /** Value for the Circle CLI `--chain` flag. */
  readonly cliChain: "ARC-TESTNET" | "ARC";
  readonly chainId: number;
  /** CAIP-2 id, as used by x402 `network` fields and the Discovery API. */
  readonly caip2: `eip155:${number}`;
  /**
   * RPC from the Arc docs. The SDK's own default for arcTestnet differs
   * (rpc.testnet.arc.network), so we always pass this one explicitly.
   */
  readonly rpcUrl: string;
  readonly explorer: string;
  /** USDC through its ERC-20 interface: 6 decimals. (Native USDC gas uses 18; never mix them.) */
  readonly usdc: Address;
  readonly gatewayWallet: Address;
  readonly gatewayDomain: number;
  /**
   * Circle Gateway API (balances, x402 transfers) and facilitator base. The SDK's constants
   * (GATEWAY_API_TESTNET / GATEWAY_API_MAINNET in @circle-fin/x402-batching 4.0.0) and the
   * facilitator URL in BUILD_PROMPT §3 agree on these hosts.
   */
  readonly gatewayApi: string;
  readonly mainnet: boolean;
}

export const NETWORKS: Readonly<Record<ChainName, ArcNetwork>> = {
  arcTestnet: {
    sdkChain: "arcTestnet",
    cliChain: "ARC-TESTNET",
    chainId: 5042002,
    caip2: "eip155:5042002",
    rpcUrl: "https://rpc.testnet.arc.io",
    explorer: "https://explorer.testnet.arc.io",
    usdc: "0x3600000000000000000000000000000000000000",
    gatewayWallet: "0x0077777d7EBA4688BDeF3E311b846F25870A19B9",
    gatewayDomain: 26,
    gatewayApi: "https://gateway-api-testnet.circle.com",
    mainnet: false,
  },
  arc: {
    sdkChain: "arc",
    cliChain: "ARC",
    chainId: 5042,
    caip2: "eip155:5042",
    rpcUrl: "https://rpc.mainnet.arc.io",
    explorer: "https://explorer.arc.io",
    usdc: "0x3600000000000000000000000000000000000000",
    gatewayWallet: "0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE",
    gatewayDomain: 26,
    gatewayApi: "https://gateway-api.circle.com",
    mainnet: true,
  },
};

export function isChainName(value: string): value is ChainName {
  return Object.hasOwn(NETWORKS, value);
}
