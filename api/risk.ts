import { handleRisk } from "../src/handlers";

export default async function handler(req: any, res: any) {
  try {
    const mint = String(req.query?.mint || "");
    if (!mint) return res.status(400).json({ error: "mint query param required" });
    res.status(200).json(await handleRisk(mint));
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message || e) });
  }
}
