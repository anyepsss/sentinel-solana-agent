export interface Pool {
  address: string;
  name: string;
  dex: string;
  baseToken: string; // mint address
  quoteToken: string;
  basePriceUsd: number | null;
  reserveUsd: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  volumeUsd: Record<string, number | null>;
  priceChangePct: Record<string, number | null>;
  txns24h: number | null;
  createdAt: string | null;
}

export interface TokenInfo {
  address: string;
  name: string | null;
  symbol: string | null;
  priceUsd: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  totalReserveUsd: number | null;
  volumeUsd24h: number | null;
  priceChange24h: number | null;
}

export type FeedKind =
  | "volume_spike"
  | "new_pool"
  | "price_dislocation"
  | "big_mover"
  | "liquidity_thin";

export interface FeedItem {
  id: string;
  ts: string; // ISO timestamp of the scan
  kind: FeedKind;
  severity: "info" | "watch" | "alert";
  title: string;
  detail: string; // reason with numbers
  poolAddress: string;
  tokenMint: string;
  tokenName: string;
  facts: Fact[];
}

export interface Fact {
  label: string;
  value: string;
  source: string; // e.g. "CoinGecko onchain" | "Solana RPC"
  ts: string;
}

export interface ScanResult {
  ts: string;
  mode: "live" | "recorded";
  poolsScanned: number;
  items: FeedItem[];
  movers: Array<{
    tokenMint: string;
    tokenName: string;
    poolAddress: string;
    priceUsd: number | null;
    change24h: number | null;
    volume24h: number | null;
    reserveUsd: number | null;
  }>;
}

export interface RiskReport {
  mint: string;
  ts: string;
  token: TokenInfo | null;
  pools: Pool[];
  mintAuthority: string | null | undefined; // undefined = unknown
  freezeAuthority: string | null | undefined;
  supplyUi: number | null;
  decimals: number | null;
  topHolderPct: number | null;
  top10HolderPct: number | null;
  holderDataNote: string | null;
  score: number; // 0 (safest) .. 100 (riskiest)
  verdict: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  findings: Array<{ points: number; text: string }>;
  facts: Fact[];
}

export interface AskResult {
  question: string;
  ts: string;
  answer: string;
  engine: "llm" | "template";
  facts: Fact[];
  mint: string | null;
}
