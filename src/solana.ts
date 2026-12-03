// Solana read-only RPC client (no signing, no transactions — reads only).
//
// Implemented over raw JSON-RPC fetch with multi-endpoint failover.
// @solana/web3.js v1 is installed in this project (devDependency) and used
// by the test suite to cross-validate address parsing, but it is kept out
// of the serverless runtime bundle: web3.js v1 pulls rpc-websockets ->
// uuid@14 (ESM-only), which crashes Vercel's CommonJS function runtime with
// ERR_REQUIRE_ESM (verified live 2026-12-02). Raw JSON-RPC has zero deps
// and identical read semantics for the three methods Sentinel needs.
//
// Public endpoints rate-limit aggressively (getTokenLargestAccounts
// especially), so every call walks a failover list with backoff. Verified
// live on 2026-12-02: api.mainnet-beta.solana.com and
// solana-rpc.publicnode.com answer getHealth/getAccountInfo/getTokenSupply;
// getTokenLargestAccounts is method-rate-limited on mainnet-beta (429) and
// blocked on publicnode, so holder concentration degrades gracefully to
// "unavailable" when every endpoint refuses — it is never guessed.

import { sleep } from "./util";

const RPCS = [
  process.env.SOLANA_RPC_URL || "",
  "https://api.mainnet-beta.solana.com",
  "https://solana-rpc.publicnode.com",
  // OnFinality public tier: rate-limited in bursts but serves
  // getTokenLargestAccounts when its window allows (probed 2026-12-03).
  "https://solana.api.onfinality.io/public",
].filter(Boolean);

export interface MintFacts {
  mintAuthority: string | null | undefined;
  freezeAuthority: string | null | undefined;
  supplyUi: number | null;
  decimals: number | null;
  isToken2022: boolean;
  topHolderPct: number | null;
  top10HolderPct: number | null;
  holderNote: string | null;
  rpcUsed: string | null;
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

// Base58 decode; a valid Solana pubkey decodes to exactly 32 bytes.
export function base58Decode(s: string): Uint8Array | null {
  if (!s || s.length < 32 || s.length > 44) return null;
  const bytes: number[] = [0];
  for (const ch of s) {
    const v = B58.indexOf(ch);
    if (v < 0) return null;
    let carry = v;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let leading = 0;
  while (leading < s.length && s[leading] === "1") leading++;
  const out = new Uint8Array(leading + bytes.length);
  for (let i = 0; i < bytes.length; i++) out[leading + i] = bytes[bytes.length - 1 - i];
  return out;
}

export function isValidMint(s: string): boolean {
  const d = base58Decode(s);
  return d !== null && d.length === 32;
}

async function rpcCall(
  rpc: string,
  method: string,
  params: unknown[]
): Promise<any> {
  const res = await fetch(rpc, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) throw new Error(`RPC ${res.status}`);
  const j: any = await res.json();
  if (j.error) throw new Error(`RPC error ${j.error.code}: ${j.error.message}`);
  return j.result;
}

async function withFailover<T>(
  method: string,
  params: unknown[],
  attemptsPerRpc = 2
): Promise<{ value: T; rpc: string } | null> {
  // Race all endpoints concurrently; first success wins. Public RPCs
  // rate-limit per method, so parallel attempts beat sequential failover.
  const attempt = async (rpc: string): Promise<{ value: T; rpc: string }> => {
    let lastErr: Error | null = null;
    for (let i = 0; i < attemptsPerRpc; i++) {
      try {
        const value = (await rpcCall(rpc, method, params)) as T;
        return { value, rpc };
      } catch (e: any) {
        lastErr = e;
        const rateLimited = /429|rate|too many/i.test(String(e?.message || e));
        if (rateLimited && i < attemptsPerRpc - 1) await sleep(1200 * (i + 1));
        else break;
      }
    }
    throw lastErr || new Error("rpc failed");
  };
  try {
    return await Promise.any(RPCS.map(attempt));
  } catch {
    return null;
  }
}

export async function mintFacts(mint: string): Promise<MintFacts> {
  const out: MintFacts = {
    mintAuthority: undefined,
    freezeAuthority: undefined,
    supplyUi: null,
    decimals: null,
    isToken2022: false,
    topHolderPct: null,
    top10HolderPct: null,
    holderNote: null,
    rpcUsed: null,
  };

  const info = await withFailover<any>("getAccountInfo", [
    mint,
    { encoding: "jsonParsed" },
  ]);
  if (info) {
    out.rpcUsed = info.rpc;
    const v = info.value?.value;
    if (v) {
      out.isToken2022 =
        String(v.owner) === "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
      const parsed = v.data?.parsed?.info;
      if (parsed) {
        out.mintAuthority = parsed.mintAuthority ?? null;
        out.freezeAuthority = parsed.freezeAuthority ?? null;
        out.decimals = parsed.decimals ?? null;
        if (parsed.supply && out.decimals !== null) {
          out.supplyUi = Number(parsed.supply) / 10 ** out.decimals;
        }
      }
    }
  }

  const largest = await withFailover<any>(
    "getTokenLargestAccounts",
    [mint],
    2
  );
  const accounts: any[] = largest?.value?.value || [];
  if (accounts.length) {
    if (out.supplyUi && out.supplyUi > 0) {
      const amounts = accounts
        .map((a) => a.uiAmount || 0)
        .sort((a: number, b: number) => b - a);
      out.topHolderPct = (amounts[0] / out.supplyUi) * 100;
      out.top10HolderPct =
        (amounts.slice(0, 10).reduce((s: number, x: number) => s + x, 0) /
          out.supplyUi) *
        100;
      if (!out.rpcUsed && largest) out.rpcUsed = largest.rpc;
    } else {
      out.holderNote = "supply unknown; concentration not computed";
    }
  } else {
    out.holderNote =
      "holder concentration unavailable: public RPCs rate-limit getTokenLargestAccounts";
  }
  return out;
}
