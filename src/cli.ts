// CLI: npm run scan | npm run risk -- <mint> | npm run ask -- "<question>" | npm run digest

import { runScan } from "./scan";
import { riskReport } from "./risk";
import { ask } from "./qa";
import { buildDigest } from "./digest";
import * as fs from "fs";
import * as path from "path";

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "scan") {
    const scan = await runScan();
    console.log(`Scan ${scan.ts} (${scan.mode}) — ${scan.poolsScanned} pools, ${scan.items.length} findings`);
    for (const i of scan.items.slice(0, 15)) {
      console.log(`[${i.severity.toUpperCase()}] ${i.title}`);
      console.log(`  ${i.detail}`);
    }
    console.log("\nTop movers:");
    for (const m of scan.movers.slice(0, 5)) {
      console.log(`  ${m.tokenName}: ${m.change24h?.toFixed(1)}% vol $${Math.round(m.volume24h || 0).toLocaleString()}`);
    }
    const out = path.join(process.cwd(), "data", "sample-feed.json");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(scan, null, 2));
    console.log(`\nRecorded scan written to data/sample-feed.json`);
  } else if (cmd === "risk") {
    const mint = rest[0];
    if (!mint) throw new Error("usage: npm run risk -- <mint>");
    const r = await riskReport(mint);
    console.log(JSON.stringify(r, null, 2));
  } else if (cmd === "ask") {
    const q = rest.join(" ");
    if (!q) throw new Error('usage: npm run ask -- "<question>"');
    const a = await ask(q);
    console.log(`Engine: ${a.engine}\n\n${a.answer}`);
  } else if (cmd === "digest") {
    const scan = await runScan();
    const d = buildDigest(scan);
    console.log(d.markdown);
    const out = path.join(process.cwd(), "data", `digest-${d.date}.md`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, d.markdown);
    console.log(`\nDigest written to data/digest-${d.date}.md`);
  } else {
    console.log("Commands: scan | risk <mint> | ask \"<question>\" | digest");
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
