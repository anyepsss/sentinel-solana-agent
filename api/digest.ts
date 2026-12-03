import { handleDigest } from "../src/handlers";

export default async function handler(_req: any, res: any) {
  try {
    res.status(200).json(await handleDigest());
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message || e) });
  }
}
