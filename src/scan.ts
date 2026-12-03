// Autonomous scan engine: pulls Solana trending + new pools from CoinGecko
// onchain data and runs deterministic anomaly rules. Every feed item carries
// the numbers that triggered it — no LLM involved in detection.

import { newPools, trendingPools, dataSourceLabel } from "./coingecko";
import { Fact, FeedItem, Pool, ScanResult } from "./types";
import { fmtPct, fmtUsd } from "./util";

function baseName(p: Pool): string {
  return (p.name.split("/")[0] || p.name).trim();
}

function poolFacts(p: Pool, ts: string): Fact[] {
  const src = dataSourceLabel();
  const f: Fact[] = [
    { label: "Pool", value: `${p.name} (${p.dex})`, source: src, ts },
    { label: "Price (USD)", value: fmtUsd(p.basePriceUsd), source: src, ts },
    { label: "Reserve (USD)", value: fmtUsd(p.reserveUsd), source: src, ts },
    { label: "Volume 24h", value: fmtUsd(p.volumeUsd.h24), source: src, ts },
    { label: "Change 24h", value: fmtPct(p.priceChangePct.h24), source: src, ts },
  ];
  if (p.createdAt) f.push({ label: "Pool created", value: p.createdAt, source: src, ts });
  return f;
}

export function detectAnomalies(pools: Pool[], ts: string): FeedItem[] {
  const items: FeedItem[] = [];
  const now = Date.parse(ts);

  for (const p of pools) {
    const vol = p.volumeUsd.h24;
    const reserve = p.reserveUsd;
    const chg = p.priceChangePct.h24;
    const ageH = p.createdAt ? (now - Date.parse(p.createdAt)) / 3.6e6 : null;

    // Volume spike vs liquidity depth
    if (vol !== null && reserve !== null && reserve > 0 && vol > 20000) {
      const ratio = vol / reserve;
      if (ratio > 3) {
        items.push({
          id: `vol-${p.address}`,
          ts,
          kind: "volume_spike",
          severity: ratio > 8 ? "alert" : "watch",
          title: `${baseName(p)}: 24h volume is ${ratio.toFixed(1)}x pool reserve`,
          detail: `Volume ${fmtUsd(vol)} against reserve ${fmtUsd(reserve)} on ${p.dex}. Turnover this high vs depth usually means fast money rotating through a thin pool — slippage and exit risk are elevated.`,
          poolAddress: p.address,
          tokenMint: p.baseToken,
          tokenName: baseName(p),
          facts: poolFacts(p, ts),
        });
      }
    }

    // Brand-new pool
    if (ageH !== null && ageH < 24 && reserve !== null && reserve > 5000) {
      items.push({
        id: `new-${p.address}`,
        ts,
        kind: "new_pool",
        severity: ageH < 2 ? "watch" : "info",
        title: `${baseName(p)}: pool created ${ageH.toFixed(1)}h ago`,
        detail: `New ${p.dex} pool with ${fmtUsd(reserve)} reserve and ${fmtUsd(vol)} 24h volume. Fresh pools have no track record — verify mint/freeze authority and holder concentration before trusting the price.`,
        poolAddress: p.address,
        tokenMint: p.baseToken,
        tokenName: baseName(p),
        facts: poolFacts(p, ts),
      });
    }

    // Big mover
    if (chg !== null && Math.abs(chg) > 100 && (vol || 0) > 10000) {
      items.push({
        id: `move-${p.address}`,
        ts,
        kind: "big_mover",
        severity: Math.abs(chg) > 300 ? "alert" : "watch",
        title: `${baseName(p)}: ${fmtPct(chg)} in 24h`,
        detail: `Price ${fmtUsd(p.basePriceUsd)} with ${fmtUsd(vol)} 24h volume and ${fmtUsd(reserve)} reserve. Moves of this size on long-tail pools often reverse violently — check who holds supply.`,
        poolAddress: p.address,
        tokenMint: p.baseToken,
        tokenName: baseName(p),
        facts: poolFacts(p, ts),
      });
    }

    // Thin liquidity vs valuation
    if (
      p.fdvUsd !== null &&
      reserve !== null &&
      reserve > 0 &&
      reserve < 20000 &&
      p.fdvUsd / reserve > 50
    ) {
      items.push({
        id: `thin-${p.address}`,
        ts,
        kind: "liquidity_thin",
        severity: "watch",
        title: `${baseName(p)}: FDV is ${(p.fdvUsd / reserve).toFixed(0)}x the pool reserve`,
        detail: `FDV ${fmtUsd(p.fdvUsd)} rests on only ${fmtUsd(reserve)} of reserve. A single medium sell can move the price hard.`,
        poolAddress: p.address,
        tokenMint: p.baseToken,
        tokenName: baseName(p),
        facts: poolFacts(p, ts),
      });
    }
  }

  // Cross-pool price dislocation for the same base token
  const byToken = new Map<string, Pool[]>();
  for (const p of pools) {
    if (!p.baseToken || p.basePriceUsd === null) continue;
    const arr = byToken.get(p.baseToken) || [];
    arr.push(p);
    byToken.set(p.baseToken, arr);
  }
  for (const [mint, arr] of byToken) {
    if (arr.length < 2) continue;
    const prices = arr.map((p) => p.basePriceUsd as number);
    const lo = Math.min(...prices);
    const hi = Math.max(...prices);
    if (lo > 0 && hi / lo - 1 > 0.05) {
      const ref = arr.reduce((a, b) => ((a.reserveUsd || 0) > (b.reserveUsd || 0) ? a : b));
      items.push({
        id: `disloc-${mint}`,
        ts,
        kind: "price_dislocation",
        severity: "alert",
        title: `${baseName(ref)}: price differs ${((hi / lo - 1) * 100).toFixed(1)}% across pools`,
        detail: `Same token trades at ${fmtUsd(lo)}–${fmtUsd(hi)} across ${arr.length} scanned pools. Dislocation this wide signals a stale or manipulated thin pool — the deepest pool (${ref.dex}, ${fmtUsd(ref.reserveUsd)} reserve) is the reference price.`,
        poolAddress: ref.address,
        tokenMint: mint,
        tokenName: baseName(ref),
        facts: poolFacts(ref, ts),
      });
    }
  }

  const sevRank = { alert: 0, watch: 1, info: 2 } as const;
  items.sort((a, b) => sevRank[a.severity] - sevRank[b.severity]);
  return items;
}

export async function runScan(): Promise<ScanResult> {
  const ts = new Date().toISOString();
  const [trending, fresh] = await Promise.all([trendingPools(2), newPools(1)]);
  const seen = new Set<string>();
  const pools: Pool[] = [];
  for (const p of [...trending, ...fresh]) {
    if (seen.has(p.address)) continue;
    seen.add(p.address);
    pools.push(p);
  }
  const items = detectAnomalies(pools, ts);
  const movers = pools
    .filter((p) => p.priceChangePct.h24 !== null && (p.volumeUsd.h24 || 0) > 10000)
    .sort(
      (a, b) =>
        Math.abs(b.priceChangePct.h24 as number) -
        Math.abs(a.priceChangePct.h24 as number)
    )
    .slice(0, 10)
    .map((p) => ({
      tokenMint: p.baseToken,
      tokenName: baseName(p),
      poolAddress: p.address,
      priceUsd: p.basePriceUsd,
      change24h: p.priceChangePct.h24,
      volume24h: p.volumeUsd.h24,
      reserveUsd: p.reserveUsd,
    }));
  return { ts, mode: "live", poolsScanned: pools.length, items, movers };
}
