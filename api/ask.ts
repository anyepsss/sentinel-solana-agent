import { handleAsk } from "../src/handlers";

export default async function handler(req: any, res: any) {
  try {
    const question = String(req.body?.question || req.query?.q || "");
    if (!question) return res.status(400).json({ error: "question required" });
    res.status(200).json(await handleAsk(question));
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message || e) });
  }
}
