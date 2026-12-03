// CoinGecko onchain data client.
//
// Sentinel's core data source is CoinGecko's onchain (DEX) dataset for Solana:
// trending pools, new pools, token info, token pools, and pool search.
//
// Access strategy (verified live on 2026-12-02):
//  - With COINGECKO_API_KEY set: api.coingecko.com/api/v3/onchain/... with the
//    key header (x-cg-demo-api-key, or x-cg-pro-api-key when COINGECKO_PLAN=pro).
//  - Without a key: the public GeckoTerminal API (api.geckoterminal.com/api/v2),
//    CoinGecko's public onchain API, which serves the same data model. The
//    keyless api.coingecko.com onchain endpoints allow trending/new pools but
//    return 401 for token/search endpoints, so the public API is the reliable
//    keyless path. Setting a key upgrades the same code paths transparently.
//
// Responses are cached in-memory to stay well inside public rate limits.

import { Pool, TokenInfo } from "./types";
import { cached, num, sleep } from "./util";

const CG_KEY = process.env.COINGECKO_API_KEY || "";
const CG_PLAN = (process.env.COINGECKO_PLAN || "").toLowerCase();

function baseUrl(): string {
  return CG_KEY
    ? "https://api.coingecko.com/api/v3/onchain"
    : "https://api.geckoterminal.com/api/v2";
}

function headers(): Record<string, string> {
  const h: Record<string, string> = { Accept: "application/json" };
  if (CG_KEY) {
    h[CG_PLAN === "pro" ? "x-cg-pro-api-key" : "x-cg-demo-api-key"] = CG_KEY;
  }
  return h;
}

export function dataSourceLabel(): string {
  return CG_KEY ? "CoinGecko API (key)" : "CoinGecko onchain (public)";
}

async function getJson(path: string): Promise<any> {
  const url = `${baseUrl()}${path}`;
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        headers: headers(),
        signal: AbortSignal.timeout(4000),
      });
      if (res.status === 429) {
        await sleep(1200 * (attempt + 1));
        continue;
      }
      if (!res.ok) throw new Error(`CoinGecko ${res.status} for ${path}`);
      return await res.json();
    } catch (e) {
      lastErr = e as Error;
      await sleep(500 * (attempt + 1));
    }
  }
  throw lastErr || new Error(`CoinGecko request failed: ${path}`);
}

function relId(rel: any): string {
  const id = rel?.data?.id || "";
  return id.startsWith("solana_") ? id.slice("solana_".length) : id;
}

export function parsePool(raw: any): Pool {
  const a = raw.attributes || {};
  const tx = a.transactions?.h24;
  const txns24h =
    tx && (tx.buys !== undefined || tx.sells !== undefined)
      ? (num(tx.buys) || 0) + (num(tx.sells) || 0)
      : null;
  const vol: Record<string, number | null> = {};
  for (const [k, v] of Object.entries(a.volume_usd || {})) vol[k] = num(v);
  const pc: Record<string, number | null> = {};
  for (const [k, v] of Object.entries(a.price_change_percentage || {}))
    pc[k] = num(v);
  return {
    address: a.address || "",
    name: a.name || "",
    dex: raw.relationships?.dex?.data?.id || "",
    baseToken: relId(raw.relationships?.base_token),
    quoteToken: relId(raw.relationships?.quote_token),
    basePriceUsd: num(a.base_token_price_usd),
    reserveUsd: num(a.reserve_in_usd),
    fdvUsd: num(a.fdv_usd),
    marketCapUsd: num(a.market_cap_usd),
    volumeUsd: vol,
    priceChangePct: pc,
    txns24h,
    createdAt: a.pool_created_at || null,
  };
}

export function parseToken(raw: any): TokenInfo {
  const a = raw.attributes || {};
  return {
    address: a.address || "",
    name: a.name || null,
    symbol: a.symbol || null,
    priceUsd: num(a.price_usd),
    fdvUsd: num(a.fdv_usd),
    marketCapUsd: num(a.market_cap_usd),
    totalReserveUsd: num(a.total_reserve_in_usd),
    volumeUsd24h: num(a.volume_usd?.h24),
    priceChange24h: null, // filled from pools when available
  };
}

export async function trendingPools(pages = 2): Promise<Pool[]> {
  return cached(`trending:${pages}`, 120_000, async () => {
    const out: Pool[] = [];
    for (let p = 1; p <= pages; p++) {
      const j = await getJson(`/networks/solana/trending_pools?page=${p}`);
      for (const raw of j.data || []) out.push(parsePool(raw));
    }
    return out;
  });
}

export async function newPools(pages = 1): Promise<Pool[]> {
  return cached(`newpools:${pages}`, 120_000, async () => {
    const out: Pool[] = [];
    for (let p = 1; p <= pages; p++) {
      const j = await getJson(`/networks/solana/new_pools?page=${p}`);
      for (const raw of j.data || []) out.push(parsePool(raw));
    }
    return out;
  });
}

export async function tokenInfo(mint: string): Promise<TokenInfo | null> {
  return cached(`token:${mint}`, 120_000, async () => {
    try {
      const j = await getJson(`/networks/solana/tokens/${mint}`);
      if (!j.data) return null;
      return parseToken(j.data);
    } catch {
      return null;
    }
  });
}

export async function tokenPools(mint: string): Promise<Pool[]> {
  return cached(`tokenpools:${mint}`, 120_000, async () => {
    const j = await getJson(`/networks/solana/tokens/${mint}/pools?page=1`);
    return (j.data || []).map(parsePool);
  });
}

export async function searchPools(query: string): Promise<Pool[]> {
  const q = encodeURIComponent(query);
  return cached(`search:${q}`, 120_000, async () => {
    const j = await getJson(`/search/pools?query=${q}&network=solana`);
    return (j.data || []).map(parsePool);
  });
}

// Resolve a free-text token reference to a mint.
// Primary path: CoinGecko coin search (authoritative for listed coins) ->
// coin platforms.solana. This avoids clone/scam tokens that reuse a famous
// name with a fake deep pool. Fallback: aggregate pool-search results per
// mint, preferring many pools, deep total reserve, and old pools.
export async function resolveTokenMint(
  query: string
): Promise<{ mint: string; name: string; via: string } | null> {
  const q = query.trim();
  const viaCg = await cached(`cgsearch:${q.toLowerCase()}`, 600_000, async () => {
    try {
      const headers: Record<string, string> = { Accept: "application/json" };
      if (CG_KEY) headers[CG_PLAN === "pro" ? "x-cg-pro-api-key" : "x-cg-demo-api-key"] = CG_KEY;
      const sres = await fetch(
        `https://api.coingecko.com/api/v3/search?query=${encodeURIComponent(q)}`,
        { headers, signal: AbortSignal.timeout(4000) }
      );
      if (!sres.ok) return null;
      const sj: any = await sres.json();
      const coins: any[] = sj.coins || [];
      const exact = coins
        .filter((c) => String(c.symbol).toLowerCase() === q.toLowerCase() || String(c.name).toLowerCase() === q.toLowerCase())
        .sort((a, b) => (a.market_cap_rank ?? 1e9) - (b.market_cap_rank ?? 1e9));
      const pick = exact[0] || null;
      if (!pick) return null;
      const cres = await fetch(
        `https://api.coingecko.com/api/v3/coins/${pick.id}?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false`,
        { headers, signal: AbortSignal.timeout(4000) }
      );
      if (!cres.ok) return null;
      const cj: any = await cres.json();
      const mint = cj.platforms?.solana;
      if (!mint) return null;
      return { mint, name: pick.name, via: "CoinGecko coin search" };
    } catch {
      return null;
    }
  });
  if (viaCg) return viaCg;

  const pools = await searchPools(q);
  if (!pools.length) return null;
  const byMint = new Map<string, Pool[]>();
  for (const p of pools) {
    if (!p.baseToken) continue;
    const arr = byMint.get(p.baseToken) || [];
    arr.push(p);
    byMint.set(p.baseToken, arr);
  }
  let best: { mint: string; name: string; via: string } | null = null;
  let bestScore = -Infinity;
  for (const [mint, arr] of byMint) {
    const totalReserve = arr.reduce((s, p) => s + (p.reserveUsd || 0), 0);
    const oldest = Math.min(
      ...arr.map((p) => (p.createdAt ? Date.parse(p.createdAt) : Date.now()))
    );
    const ageDays = Math.min(365, (Date.now() - oldest) / 864e5);
    const score = arr.length * 10 + Math.log10(totalReserve + 1) * 5 + ageDays / 30;
    if (score > bestScore) {
      bestScore = score;
      best = {
        mint,
        name: (arr[0].name.split("/")[0] || q).trim(),
        via: "CoinGecko pool search (aggregated)",
      };
    }
  }
  return best;
}
