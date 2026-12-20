import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { UserError } from "../errors.js";
import { describeLlmError, LlmError } from "./llm.js";

/** Makes chat text pleasant to listen to: no markdown, links or symbols; capped in length. */
export function speechText(raw, max = 1500) {
  let t = String(raw || "")
    .replace(/\[Attached photo:[^\]]*\]/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[*_`#>~|]+/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/\s*\n+\s*/g, ". ").replace(/\.\s*\./g, ".").replace(/\s+/g, " ").trim();
  if (t.length > max) { t = t.slice(0, max); const i = Math.max(t.lastIndexOf(". "), t.lastIndexOf("? "), t.lastIndexOf("! ")); if (i > max * 0.6) t = t.slice(0, i + 1); }
  return t;
}

let day = "", used = 0;
/** Reads text aloud via the LLM client, caching the audio on disk so repeats cost nothing. */
export async function readAloud({ llm, cfg, text, voice, accent, countDaily = true }) {
  const say = speechText(text);
  if (say.length < 2) throw new UserError("There is nothing to read aloud.", 400, "bad_request");
  const dir = path.join(cfg.dataDir, "voice-cache"); fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, crypto.createHash("sha256").update(`${voice}|${accent}|${say}`).digest("hex") + ".mp3");
  try { return { audio: fs.readFileSync(file), type: "audio/mpeg", cached: true }; } catch { /* not cached yet */ }
  const today = new Date().toISOString().slice(0, 10); if (day !== today) { day = today; used = 0; }
  if (countDaily && used >= cfg.voiceDailyLimit) throw new UserError("Voice is resting for today. You can still read the answer.", 503, "voice_busy");
  try {
    const out = await llm.speak({ text: say, voice, accent });
    if (countDaily) used++;
    fs.writeFileSync(file, out.audio);
    return { ...out, cached: false };
  } catch (e) {
    if (e instanceof LlmError) throw new UserError(describeLlmError(e, "customer"), e.status === 429 ? 429 : 503, "voice_unavailable");
    throw e;
  }
}
/** Removes cached audio older than 14 days. */
export function purgeVoiceCache(dataDir) {
  const dir = path.join(dataDir, "voice-cache"); let names; try { names = fs.readdirSync(dir); } catch { return; }
  for (const n of names) { try { const f = path.join(dir, n); if (Date.now() - fs.statSync(f).mtimeMs > 14 * 86400_000) fs.unlinkSync(f); } catch { /* ignore */ } }
}
