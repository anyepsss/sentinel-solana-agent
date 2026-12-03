// Shared API handlers used by both the local dev server and Vercel functions.

import { runScan } from "./scan";
import { riskReport } from "./risk";
import { ask } from "./qa";
import { buildDigest } from "./digest";
import { ScanResult } from "./types";
import { cached } from "./util";
import * as fs from "fs";
import * as path from "path";

async function scanWithFallback(): Promise<ScanResult> {
  try {
    return await cached("scan", 300_000, runScan);
  } catch (e) {
    // Recorded fallback: a real scan captured earlier, clearly labeled.
    const candidates = [
      path.join(process.cwd(), "data", "sample-feed.json"),
      path.join(__dirname, "..", "data", "sample-feed.json"),
    ];
    for (const c of candidates) {
      try {
        const raw = JSON.parse(fs.readFileSync(c, "utf8"));
        return { ...raw, mode: "recorded" } as ScanResult;
      } catch { /* try next */ }
    }
    throw e;
  }
}

export async function handleFeed(): Promise<unknown> {
  const scan = await scanWithFallback();
  return {
    ts: scan.ts,
    mode: scan.mode,
    poolsScanned: scan.poolsScanned,
    items: scan.items,
    movers: scan.movers,
  };
}

export async function handleRisk(mint: string): Promise<unknown> {
  return cached(`risk:${mint}`, 300_000, () => riskReport(mint));
}

export async function handleAsk(question: string): Promise<unknown> {
  return ask(question);
}

export async function handleDigest(): Promise<unknown> {
  const scan = await scanWithFallback();
  const d = buildDigest(scan);
  return {
    date: d.date,
    ts: d.ts,
    poolsScanned: d.poolsScanned,
    alerts: d.alerts,
    watches: d.watches,
    markdown: d.markdown,
  };
}
