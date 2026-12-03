// Grounded Q&A: gather verified facts first (CoinGecko + Solana RPC), then
// answer ONLY from those facts. An LLM (Groq) may phrase the answer, but
// every number it emits is validated against the fact set; on any mismatch
// the deterministic template answer is used instead. The agent never
// invents a price, a holder share, or an authority status.

import { resolveTokenMint } from "./coingecko";
import { riskReport } from "./risk";
import { isValidMint } from "./solana";
import { AskResult, Fact, RiskReport } from "./types";

const GROQ_KEY = process.env.GROQ_API_KEY || "";
const GROQ_MODEL = process.env.GROQ_MODEL || "openai/gpt-oss-120b";

const MINT_RE = /[1-9A-HJ-NP-Za-km-z]{32,44}/;

export function extractMint(question: string): string | null {
  const m = question.match(MINT_RE);
  if (m && isValidMint(m[0])) return m[0];
  return null;
}

function factsToText(facts: Fact[]): string {
  return facts.map((f) => `- ${f.label}: ${f.value} [${f.source}, ${f.ts}]`).join("\n");
}

function templateAnswer(question: string, r: RiskReport): string {
  const lines: string[] = [];
  const name = r.token ? `${r.token.name} (${r.token.symbol})` : r.mint;
  lines.push(
    `Sentinel report for ${name} — risk score ${r.score}/100 (${r.verdict}), data as of ${r.ts}.`
  );
  for (const f of r.facts) lines.push(`• ${f.label}: ${f.value} [${f.source}]`);
  if (r.findings.length) {
    lines.push("Risk findings:");
    for (const f of r.findings) lines.push(`• (+${f.points}) ${f.text}`);
  } else {
    lines.push("No risk findings triggered by the verified facts above.");
  }
  lines.push(
    "Every figure above comes from CoinGecko onchain data or Solana RPC at the stated time. Sentinel does not predict prices."
  );
  void question;
  return lines.join("\n");
}

// Extract numeric tokens (with $/%/K/M/B handling) from text.
export function extractNumbers(text: string): number[] {
  const out: number[] = [];
  const re = /\$?\d[\d,]*\.?\d*\s*(?:%|[KMB]\b)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    let raw = m[0].replace(/[$,]/g, "").trim();
    let mult = 1;
    if (/[KMB]$/.test(raw)) {
      mult = raw.endsWith("K") ? 1e3 : raw.endsWith("M") ? 1e6 : 1e9;
      raw = raw.slice(0, -1);
    }
    raw = raw.replace(/%$/, "");
    const n = parseFloat(raw);
    if (Number.isFinite(n)) out.push(n * mult);
  }
  return out;
}

export function validateNumbers(answer: string, facts: Fact[], extraAllowed: number[]): boolean {
  const allowed = new Set<number>();
  for (const f of facts) {
    for (const n of extractNumbers(f.value)) allowed.add(n);
    for (const n of extractNumbers(f.ts)) allowed.add(n); // citation timestamps
  }
  for (const n of extraAllowed) allowed.add(n);
  // Small integers (counts, list markers) and the score scale are fine.
  for (let i = 0; i <= 10; i++) allowed.add(i);
  allowed.add(100);
  allowed.add(24); // "24h" window references
  // Strip ISO timestamps/dates before checking — they are citations, not claims.
  const cleaned = answer
    .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z?/g, " ")
    .replace(/\d{4}-\d{2}-\d{2}/g, " ");
  const answerNums = extractNumbers(cleaned);
  for (const n of answerNums) {
    let ok = false;
    for (const a of allowed) {
      if (a === n) { ok = true; break; }
      if (a !== 0 && Math.abs(n - a) / Math.abs(a) < 0.02) { ok = true; break; } // rounding
    }
    if (!ok) return false;
  }
  return true;
}

async function llmAnswer(question: string, r: RiskReport): Promise<string | null> {
  if (!GROQ_KEY) return null;
  const prompt = [
    "You are Sentinel, a Solana market-intelligence agent. Answer the user's question using ONLY the verified facts below.",
    "Rules: (1) Every number you write must appear verbatim in the facts. (2) Cite the source in brackets after figures, e.g. [CoinGecko onchain]. (3) If the facts do not answer part of the question, say so plainly. (4) Never predict prices or give financial advice. (5) Be concise.",
    "",
    `Question: ${question}`,
    "",
    "Verified facts:",
    factsToText(r.facts),
    "",
    `Risk score: ${r.score}/100 (${r.verdict}). Findings:`,
    ...r.findings.map((f) => `- (+${f.points}) ${f.text}`),
  ].join("\n");
  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      signal: AbortSignal.timeout(20000),
      headers: {
        Authorization: `Bearer ${GROQ_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: GROQ_MODEL,
        messages: [{ role: "user", content: prompt }],
        max_tokens: 1200,
        temperature: 0.2,
      }),
    });
    if (!res.ok) return null;
    const j: any = await res.json();
    const text = j.choices?.[0]?.message?.content?.trim();
    if (!text) return null;
    const extra = [
      r.score,
      ...(r.topHolderPct ? [r.topHolderPct] : []),
      ...(r.top10HolderPct ? [r.top10HolderPct] : []),
      ...r.findings.flatMap((f) => [f.points, ...extractNumbers(f.text)]),
    ];
    if (!validateNumbers(text, r.facts, extra)) return null;
    return text;
  } catch {
    return null;
  }
}

export async function ask(question: string): Promise<AskResult> {
  const ts = new Date().toISOString();
  // Hard deadline: serverless platforms kill long functions; answer with
  // whatever verified facts exist rather than hanging.
  const deadline = new Promise<AskResult>((resolve) =>
    setTimeout(
      () =>
        resolve({
          question,
          ts,
          answer:
            "Sentinel's data sources are responding slowly right now, so I could not assemble a verified answer within the time budget. Please retry in a few seconds — the feed and risk endpoints cache their data and usually answer immediately after.",
          engine: "template",
          facts: [],
          mint: extractMint(question),
        }),
      25000
    )
  );
  return Promise.race([askInner(question, ts), deadline]);
}

async function askInner(question: string, ts: string): Promise<AskResult> {
  let mint = extractMint(question);
  let resolvedVia: string | null = mint ? "mint address in question" : null;
  if (!mint) {
    // Try to resolve a token name/symbol mentioned in the question.
    const words = question.replace(/[?.,!]/g, " ").split(/\s+/).filter((w) => w.length >= 3);
    const stop = new Set(["the", "what", "is", "are", "how", "risky", "risk", "price", "of", "for", "token", "solana", "tell", "about", "check", "safe", "this", "that", "with", "and"]);
    const candidates = words.filter((w) => !stop.has(w.toLowerCase()));
    for (const c of candidates.slice(0, 3)) {
      const hit = await resolveTokenMint(c);
      if (hit) { mint = hit.mint; resolvedVia = hit.via; break; }
    }
  }
  if (!mint) {
    return {
      question,
      ts,
      answer:
        "I could not identify a Solana token in that question. Ask about a token by symbol (e.g. \"Is BONK risky?\") or paste its mint address, and I will answer from live CoinGecko + Solana RPC facts only.",
      engine: "template",
      facts: [],
      mint: null,
    };
  }
  const report = await riskReport(mint);
  if (resolvedVia) {
    report.facts.unshift({
      label: "Token resolved via",
      value: `${resolvedVia} → ${mint}`,
      source: "Sentinel",
      ts,
    });
  }
  const llm = await llmAnswer(question, report);
  return {
    question,
    ts,
    answer: llm || templateAnswer(question, report),
    engine: llm ? "llm" : "template",
    facts: report.facts,
    mint,
  };
}
