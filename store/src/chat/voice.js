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

const AUDIO_TYPES = /^audio\/(webm|ogg|mp4|x-m4a|m4a|aac|mpeg|mp3|wav|x-wav|wave)\b/i;
let lday = "", lused = 0;
/** Turns a recorded question into text. Audio is sent straight to the API and never stored or logged. */
export async function listen({ llm, cfg, audio, type, countDaily = true }) {
  if (!Buffer.isBuffer(audio) || audio.length < 800) throw new UserError("I couldn't hear anything. Please hold the microphone button a little longer and try again.", 400, "bad_request");
  if (audio.length > 4_000_000) throw new UserError("That recording is too long. Please keep it under a minute.", 413, "too_large");
  const t = String(type || "").split(";")[0].trim();
  if (!AUDIO_TYPES.test(t)) throw new UserError("That kind of recording isn't supported. Please type your question instead.", 415, "bad_type");
  const today = new Date().toISOString().slice(0, 10); if (lday !== today) { lday = today; lused = 0; }
  if (countDaily && lused >= cfg.listenDailyLimit) throw new UserError("Voice questions are resting for today. Please type your question.", 503, "voice_busy");
  try {
    const text = (await llm.transcribe({ audio, type: t, prompt: "REAP, Bentol City, Montserrado County, Liberia. Farm products, orders, payment." })).replace(/\s+/g, " ").slice(0, 500);
    if (countDaily) lused++;
    if (!text) throw new UserError("I couldn't make out the words. Please try again, a little closer to the microphone, or type your question.", 422, "no_speech");
    return text;
  } catch (e) {
    if (e instanceof LlmError) throw new UserError(describeLlmError(e, "customer").replace("Voice is not available right now. You can still read the answer.", "Voice questions are not available right now. Please type your question."), e.status === 429 ? 429 : 503, "voice_unavailable");
    throw e;
  }
}
