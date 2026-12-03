// Local dev server (Node http, zero extra deps). On Vercel, the same
// handlers run as serverless functions under /api and public/ is static.

import * as http from "http";
import * as fs from "fs";
import * as path from "path";
import { handleAsk, handleDigest, handleFeed, handleRisk } from "./handlers";

const PORT = Number(process.env.PORT || 3000);

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  const s = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(s);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://localhost:${PORT}`);
    if (url.pathname === "/api/feed") return sendJson(res, 200, await handleFeed());
    if (url.pathname === "/api/digest") return sendJson(res, 200, await handleDigest());
    if (url.pathname === "/api/risk") {
      const mint = url.searchParams.get("mint") || "";
      if (!mint) return sendJson(res, 400, { error: "mint query param required" });
      return sendJson(res, 200, await handleRisk(mint));
    }
    if (url.pathname === "/api/ask" && req.method === "GET") {
      const q = url.searchParams.get("q") || "";
      if (!q) return sendJson(res, 400, { error: "q required" });
      return sendJson(res, 200, await handleAsk(q));
    }
    if (url.pathname === "/api/ask" && req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
      if (!body.question) return sendJson(res, 400, { error: "question required" });
      return sendJson(res, 200, await handleAsk(String(body.question)));
    }
    // static
    const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    const candidates = [
      path.join(process.cwd(), "public", file),
      path.join(__dirname, "..", "public", file),
      path.join(__dirname, "..", "..", "public", file),
      path.join(__dirname, "..", "..", "..", "public", file),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) {
        const type = c.endsWith(".html") ? "text/html" : "text/plain";
        res.writeHead(200, { "Content-Type": type });
        return res.end(fs.readFileSync(c));
      }
    }
    return sendJson(res, 404, { error: "not found" });
  } catch (e: any) {
    return sendJson(res, 500, { error: String(e?.message || e) });
  }
});

server.listen(PORT, () => {
  console.log(`Sentinel dev server on http://localhost:${PORT}`);
});
