import { test } from "node:test";
import assert from "node:assert";
import * as fs from "fs";
import * as path from "path";
import { parsePool, parseToken, resolveCgConfig } from "../src/coingecko";
import { detectAnomalies } from "../src/scan";
import { extractMint, extractNumbers, validateNumbers } from "../src/qa";
import { buildDigest } from "../src/digest";
import { base58Decode, isValidMint } from "../src/solana";
import { PublicKey } from "@solana/web3.js";

const fx = (name: string) =>
  JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "tests", "fixtures", name), "utf8"));

test("parsePool maps CoinGecko onchain fields", () => {
  const j = fx("trending.json");
  const p = parsePool(j.data[0]);
  assert.ok(p.address.length >= 32);
  assert.ok(p.baseToken.length >= 32);
  assert.ok(p.reserveUsd !== null && p.reserveUsd > 0);
  assert.ok(p.volumeUsd.h24 !== null);
});

test("parseToken maps BONK fixture", () => {
  const j = fx("token-bonk.json");
  const t = parseToken(j.data);
  assert.equal(t.symbol?.toLowerCase(), "bonk");
  assert.ok(t.priceUsd !== null && t.priceUsd > 0);
});

test("detectAnomalies flags volume spike and dislocation deterministically", () => {
  const j = fx("trending.json");
  const pools = j.data.map(parsePool);
  const ts = new Date().toISOString();
  const items = detectAnomalies(pools, ts);
  assert.ok(Array.isArray(items));
  // Synthetic spike: 20x volume/reserve must alert.
  const spike = { ...pools[0], volumeUsd: { h24: (pools[0].reserveUsd || 1000) * 20 }, priceChangePct: { h24: 5 } };
  const items2 = detectAnomalies([spike], ts);
  assert.ok(items2.some((i) => i.kind === "volume_spike" && i.severity === "alert"));
  // Synthetic dislocation: same token, 20% price gap.
  const a = { ...pools[0], basePriceUsd: 1.0 };
  const b = { ...pools[0], address: "OtherPool1111111111111111111111111111111111", basePriceUsd: 1.2 };
  const items3 = detectAnomalies([a, b], ts);
  assert.ok(items3.some((i) => i.kind === "price_dislocation"));
});

test("extractMint finds and validates mint addresses", () => {
  const bonk = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
  assert.equal(extractMint(`is ${bonk} safe?`), bonk);
  assert.equal(extractMint("is BONK safe?"), null);
  assert.ok(isValidMint(bonk));
  assert.ok(!isValidMint("not-a-mint"));
});

test("validateNumbers rejects invented figures, accepts grounded ones", () => {
  const facts = [
    { label: "Price", value: "$0.00000219", source: "CoinGecko onchain", ts: "2026-12-02T00:00:00Z" },
    { label: "Reserve", value: "$1.42M", source: "CoinGecko onchain", ts: "2026-12-02T00:00:00Z" },
  ];
  assert.ok(validateNumbers("Price is $0.00000219 with $1.42M reserve.", facts, []));
  assert.ok(!validateNumbers("Price will hit $5.00 tomorrow, reserve $9.99M.", facts, []));
  assert.deepEqual(extractNumbers("up 115.99% to $1.42M"), [115.99, 1420000]);
});

test("base58Decode agrees with @solana/web3.js PublicKey", () => {
  const samples = [
    "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
    "So11111111111111111111111111111111111111112",
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  ];
  for (const s of samples) {
    const mine = base58Decode(s);
    const ref = new PublicKey(s).toBytes();
    assert.ok(mine !== null);
    assert.deepEqual([...(mine as Uint8Array)], [...ref]);
  }
  assert.equal(base58Decode("0OIl-invalid"), null);
});

test("buildDigest renders markdown from a scan", () => {
  const j = fx("trending.json");
  const pools = j.data.map(parsePool);
  const ts = new Date().toISOString();
  const scan = {
    ts,
    mode: "live" as const,
    poolsScanned: pools.length,
    items: detectAnomalies(pools, ts),
    movers: [],
  };
  const d = buildDigest(scan);
  assert.ok(d.markdown.includes("Sentinel Daily Digest"));
  assert.ok(d.markdown.includes(String(pools.length)));
});

test("resolveCgConfig: keyless uses public GeckoTerminal", () => {
  const c = resolveCgConfig("", "");
  assert.equal(c.onchainBase, "https://api.geckoterminal.com/api/v2");
  assert.equal(c.headerName, null);
});

test("resolveCgConfig: key without plan defaults to Pro (Analyst) host+header", () => {
  const c = resolveCgConfig("CG-TESTKEY", "");
  assert.equal(c.onchainBase, "https://pro-api.coingecko.com/api/v3/onchain");
  assert.equal(c.apiBase, "https://pro-api.coingecko.com/api/v3");
  assert.equal(c.headerName, "x-cg-pro-api-key");
});

test("resolveCgConfig: explicit demo plan uses demo host+header", () => {
  const c = resolveCgConfig("CG-TESTKEY", "demo");
  assert.equal(c.onchainBase, "https://api.coingecko.com/api/v3/onchain");
  assert.equal(c.headerName, "x-cg-demo-api-key");
});
