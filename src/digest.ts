// Daily digest generator: turns a scan result into a shareable recap
// (markdown + JSON). Deterministic — the digest reports what the scan saw,
// with the same numbers, so it can be audited against the feed.

import { ScanResult } from "./types";
import { fmtPct, fmtUsd } from "./util";

export interface Digest {
  date: string;
  ts: string;
  poolsScanned: number;
  alerts: number;
  watches: number;
  markdown: string;
  scan: ScanResult;
}

export function buildDigest(scan: ScanResult): Digest {
  const date = scan.ts.slice(0, 10);
  const alerts = scan.items.filter((i) => i.severity === "alert");
  const watches = scan.items.filter((i) => i.severity === "watch");
  const lines: string[] = [];
  lines.push(`# Sentinel Daily Digest — Solana Long Tail (${date})`);
  lines.push("");
  lines.push(
    `Scanned ${scan.poolsScanned} pools at ${scan.ts} (${scan.mode} CoinGecko onchain data). ` +
      `${alerts.length} alerts, ${watches.length} watches, ${scan.items.length} total findings.`
  );
  lines.push("");
  lines.push("## Top movers (24h, volume > $10K)");
  if (!scan.movers.length) lines.push("- No qualifying movers in this scan.");
  for (const m of scan.movers.slice(0, 5)) {
    lines.push(
      `- **${m.tokenName}** ${fmtPct(m.change24h)} — price ${fmtUsd(m.priceUsd)}, volume ${fmtUsd(m.volume24h)}, reserve ${fmtUsd(m.reserveUsd)} (mint \`${m.tokenMint}\`)`
    );
  }
  lines.push("");
  lines.push("## Alerts");
  if (!alerts.length) lines.push("- No alerts in this scan.");
  for (const i of alerts.slice(0, 8)) {
    lines.push(`- **${i.title}** — ${i.detail}`);
  }
  lines.push("");
  lines.push("## Watches");
  if (!watches.length) lines.push("- No watches in this scan.");
  for (const i of watches.slice(0, 8)) {
    lines.push(`- **${i.title}** — ${i.detail}`);
  }
  lines.push("");
  lines.push(
    "_Generated autonomously by Sentinel from CoinGecko onchain data. Figures are as of the scan timestamp; this is market intelligence, not financial advice._"
  );
  return {
    date,
    ts: scan.ts,
    poolsScanned: scan.poolsScanned,
    alerts: alerts.length,
    watches: watches.length,
    markdown: lines.join("\n"),
    scan,
  };
}
