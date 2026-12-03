// Token risk report: CoinGecko market facts + Solana RPC authority/holder
// facts -> deterministic risk score. Every finding cites its fact; unknown
// data scores as "unknown", never as safe.

import { dataSourceLabel, tokenInfo, tokenPools } from "./coingecko";
import { isValidMint, mintFacts } from "./solana";
import { Fact, RiskReport } from "./types";
import { fmtPct, fmtUsd } from "./util";

export async function riskReport(mint: string): Promise<RiskReport> {
  if (!isValidMint(mint)) throw new Error(`Invalid Solana mint address: ${mint}`);
  const ts = new Date().toISOString();
  const src = dataSourceLabel();

  const [token, pools, mf] = await Promise.all([
    tokenInfo(mint),
    tokenPools(mint).catch(() => []),
    mintFacts(mint),
  ]);

  const facts: Fact[] = [];
  const findings: Array<{ points: number; text: string }> = [];
  let score = 0;
  const add = (points: number, text: string) => {
    score += points;
    findings.push({ points, text });
  };

  if (token) {
    facts.push(
      { label: "Token", value: `${token.name || "?"} (${token.symbol || "?"})`, source: src, ts },
      { label: "Price (USD)", value: fmtUsd(token.priceUsd), source: src, ts },
      { label: "FDV", value: fmtUsd(token.fdvUsd), source: src, ts },
      { label: "Total reserve (all pools)", value: fmtUsd(token.totalReserveUsd), source: src, ts },
      { label: "Volume 24h", value: fmtUsd(token.volumeUsd24h), source: src, ts }
    );
  } else {
    findings.push({
      points: 10,
      text: "Token not found in CoinGecko onchain data — no verified market footprint.",
    });
    score += 10;
  }

  const deepest = pools.reduce(
    (a, p) => ((p.reserveUsd || 0) > (a?.reserveUsd || 0) ? p : a),
    pools[0]
  );
  if (deepest) {
    facts.push(
      { label: "Deepest pool", value: `${deepest.name} (${deepest.dex})`, source: src, ts },
      { label: "Deepest pool reserve", value: fmtUsd(deepest.reserveUsd), source: src, ts },
      { label: "Deepest pool change 24h", value: fmtPct(deepest.priceChangePct.h24), source: src, ts }
    );
    if (deepest.createdAt)
      facts.push({ label: "Deepest pool created", value: deepest.createdAt, source: src, ts });
  }

  // Authority checks (RPC)
  const rpcSrc = "Solana RPC";
  if (mf.mintAuthority === undefined) {
    add(5, "Mint authority could not be verified (RPC unavailable) — treated as unknown, not safe.");
  } else if (mf.mintAuthority !== null) {
    add(25, `Mint authority is ACTIVE (${mf.mintAuthority}) — supply can be inflated at any time.`);
    facts.push({ label: "Mint authority", value: mf.mintAuthority, source: rpcSrc, ts });
  } else {
    facts.push({ label: "Mint authority", value: "revoked (null)", source: rpcSrc, ts });
  }

  if (mf.freezeAuthority === undefined) {
    add(5, "Freeze authority could not be verified (RPC unavailable).");
  } else if (mf.freezeAuthority !== null) {
    add(20, `Freeze authority is ACTIVE (${mf.freezeAuthority}) — holder accounts can be frozen.`);
    facts.push({ label: "Freeze authority", value: mf.freezeAuthority, source: rpcSrc, ts });
  } else {
    facts.push({ label: "Freeze authority", value: "revoked (null)", source: rpcSrc, ts });
  }

  if (mf.supplyUi !== null)
    facts.push({
      label: "Supply",
      value: mf.supplyUi.toLocaleString("en-US", { maximumFractionDigits: 0 }),
      source: rpcSrc,
      ts,
    });
  if (mf.isToken2022)
    facts.push({ label: "Token program", value: "Token-2022", source: rpcSrc, ts });

  // Holder concentration
  if (mf.topHolderPct !== null && mf.top10HolderPct !== null) {
    facts.push(
      { label: "Top holder share", value: `${mf.topHolderPct.toFixed(1)}% of supply`, source: rpcSrc, ts },
      { label: "Top 10 holders share", value: `${mf.top10HolderPct.toFixed(1)}% of supply`, source: rpcSrc, ts }
    );
    if (mf.topHolderPct > 50)
      add(20, `Single token account holds ${mf.topHolderPct.toFixed(1)}% of supply — extreme concentration (note: may include pool/LP accounts).`);
    else if (mf.topHolderPct > 20)
      add(10, `Largest holder controls ${mf.topHolderPct.toFixed(1)}% of supply.`);
    if (mf.top10HolderPct > 80)
      add(15, `Top 10 accounts hold ${mf.top10HolderPct.toFixed(1)}% of supply.`);
    else if (mf.top10HolderPct > 60)
      add(8, `Top 10 accounts hold ${mf.top10HolderPct.toFixed(1)}% of supply.`);
  } else if (mf.holderNote) {
    add(5, `Holder concentration unknown: ${mf.holderNote}.`);
  }

  // Liquidity depth
  const reserve = token?.totalReserveUsd ?? deepest?.reserveUsd ?? null;
  if (reserve !== null) {
    if (reserve < 10000) add(15, `Total pool reserve is only ${fmtUsd(reserve)} — exits will move price severely.`);
    else if (reserve < 50000) add(8, `Total pool reserve ${fmtUsd(reserve)} is thin for the valuation.`);
  }

  // Pool age
  if (deepest?.createdAt) {
    const ageH = (Date.parse(ts) - Date.parse(deepest.createdAt)) / 3.6e6;
    if (ageH < 24) add(10, `Deepest pool is only ${ageH.toFixed(1)}h old — no track record.`);
    else if (ageH < 24 * 7) add(4, `Deepest pool is ${(ageH / 24).toFixed(1)} days old.`);
  }

  // FDV vs reserve
  if (token?.fdvUsd && reserve && reserve > 0 && token.fdvUsd / reserve > 100)
    add(5, `FDV/reserve ratio is ${(token.fdvUsd / reserve).toFixed(0)}x — valuation rests on very thin liquidity.`);

  score = Math.min(100, score);
  const verdict =
    score >= 60 ? "CRITICAL" : score >= 35 ? "HIGH" : score >= 15 ? "MEDIUM" : "LOW";

  return {
    mint,
    ts,
    token,
    pools: pools.slice(0, 5),
    mintAuthority: mf.mintAuthority,
    freezeAuthority: mf.freezeAuthority,
    supplyUi: mf.supplyUi,
    decimals: mf.decimals,
    topHolderPct: mf.topHolderPct,
    top10HolderPct: mf.top10HolderPct,
    holderDataNote: mf.holderNote,
    score,
    verdict,
    findings: findings.sort((a, b) => b.points - a.points),
    facts,
  };
}
