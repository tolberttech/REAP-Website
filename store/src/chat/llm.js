import crypto from "node:crypto";

/**
 * Connection to the Grandpa AI API (https://libgrandpaai.com/developers.html).
 * It speaks the OpenAI "chat completions" format. It has no tool calling, so the assistants in engine.js
 * ask for actions as plain JSON and the server validates and runs them.
 *
 *  - "grandpa": the real API (needs GRANDPA_API_KEY).
 *  - "mock": deterministic stand-in for tests and demos (CHAT_PROVIDER=mock only).
 *  - "off": chat is unavailable; the rest of the store keeps working.
 */
export class LlmError extends Error {
  constructor(message, { status = 0, code = "", type = "" } = {}) { super(message); this.status = status; this.code = code; this.type = type; }
}

export function createLlm(cfg) {
  if (cfg.chatProvider === "mock") return createMockLlm();
  if (cfg.chatProvider !== "grandpa" || !cfg.grandpaKey) return null;

  const state = { credit_remaining_usd: null, requests_left_today: null, daily_limit: null, last_ok_at: null, last_error: null };
  const recent = []; // timestamps, to stay under the per-key limit of 20 requests a minute
  const headers = () => ({ Authorization: `Bearer ${cfg.grandpaKey}`, Accept: "application/json" });

  function noteHeaders(h) {
    const num = (v) => (v === null || v === "" ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
    const credit = h.get("x-grandpa-credit-remaining"), left = h.get("x-ratelimit-remaining-today"), lim = h.get("x-ratelimit-limit-today");
    if (credit !== null) state.credit_remaining_usd = num(credit);
    if (left !== null) state.requests_left_today = num(left);
    if (lim !== null) state.daily_limit = num(lim);
  }
  function gate() {
    const t = Date.now(); while (recent.length && recent[0] < t - 60_000) recent.shift();
    if (recent.length >= cfg.llmPerMinute) throw new LlmError("busy", { status: 429, code: "local_rate_limit" });
    recent.push(t);
  }

  return {
    kind: "grandpa", state,
    /** One chat completion. `messages` use roles system/user/assistant. Returns { text, finish }. */
    async complete({ messages, maxTokens = 600, temperature = 0.5, persona = "business", language = "english", mode }) {
      gate();
      const body = { model: cfg.grandpaModel, messages, max_tokens: Math.min(maxTokens, mode === "code" ? 8192 : 1500), temperature, grandpa: { persona, language, ...(mode ? { mode } : {}) } };
      let res;
      try {
        res = await fetch(`${cfg.grandpaBaseUrl}/chat/completions`, { method: "POST", headers: { ...headers(), "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
      } catch (e) { state.last_error = "network"; throw new LlmError("network", { code: "network" }); }
      noteHeaders(res.headers);
      let data = {}; try { data = await res.json(); } catch { /* not JSON */ }
      if (!res.ok) {
        const err = data?.error || {};
        state.last_error = err.code || String(res.status);
        throw new LlmError(err.message || `HTTP ${res.status}`, { status: res.status, code: err.code || "", type: err.type || "" });
      }
      state.last_ok_at = new Date().toISOString(); state.last_error = null;
      const choice = data?.choices?.[0];
      return { text: String(choice?.message?.content ?? "").trim(), finish: choice?.finish_reason || "" };
    },
    /** Text to speech (POST /v1/audio/speech). Returns { audio: Buffer, type }. Costs about US$0.03 per 1,000 characters. */
    async speak({ text, voice = "onyx", accent = "light" }) {
      gate();
      let res;
      try {
        res = await fetch(`${cfg.grandpaBaseUrl}/audio/speech`, { method: "POST", headers: { ...headers(), "Content-Type": "application/json", Accept: "audio/mpeg" },
          body: JSON.stringify({ model: "grandpa-voice", input: text, voice, response_format: "mp3", grandpa: { accent } }), signal: AbortSignal.timeout(60_000) });
      } catch { state.last_error = "network"; throw new LlmError("network", { code: "network" }); }
      noteHeaders(res.headers);
      if (!res.ok) {
        let data = {}; try { data = await res.json(); } catch { /* not JSON */ }
        const err = data?.error || {}; state.last_error = err.code || String(res.status);
        throw new LlmError(err.message || `HTTP ${res.status}`, { status: res.status, code: err.code || "", type: err.type || "" });
      }
      const audio = Buffer.from(await res.arrayBuffer());
      if (!audio.length || audio.length > 5_000_000) throw new LlmError("bad audio", { status: 502, code: "bad_audio" });
      return { audio, type: "audio/mpeg" };
    },
    /** Speech to text (POST /v1/audio/transcriptions). About US$0.006 a minute, at least 10 seconds a call. Returns the words. */
    async transcribe({ audio, type, prompt = "" }) {
      gate();
      const ext = /ogg/.test(type) ? "ogg" : /mp4|m4a|aac/.test(type) ? "m4a" : /mpeg|mp3/.test(type) ? "mp3" : /wav/.test(type) ? "wav" : "webm";
      const form = new FormData(); form.append("file", new Blob([audio], { type }), `question.${ext}`); form.append("model", "grandpa-listen"); form.append("response_format", "json");
      if (prompt) form.append("prompt", prompt.slice(0, 500));
      let res;
      try { res = await fetch(`${cfg.grandpaBaseUrl}/audio/transcriptions`, { method: "POST", headers: headers(), body: form, signal: AbortSignal.timeout(60_000) }); }
      catch { state.last_error = "network"; throw new LlmError("network", { code: "network" }); }
      noteHeaders(res.headers);
      let data = {}; try { data = await res.json(); } catch { /* not JSON */ }
      if (!res.ok) { const err = data?.error || {}; state.last_error = err.code || String(res.status); throw new LlmError(err.message || `HTTP ${res.status}`, { status: res.status, code: err.code || "", type: err.type || "" }); }
      return String(data?.text || "").trim();
    },
    /** Find and count one kind of thing in a picture (POST /v1/images/find, Meta's SAM through Grandpa). At most 24 are returned. */
    async findObjects({ image, find }) {
      gate();
      let res;
      try { res = await fetch(`${cfg.grandpaBaseUrl}/images/find`, { method: "POST", headers: { ...headers(), "Content-Type": "application/json" }, body: JSON.stringify({ image, find, masks: false }), signal: AbortSignal.timeout(90_000) }); }
      catch { state.last_error = "network"; throw new LlmError("network", { code: "network" }); }
      noteHeaders(res.headers);
      let data = {}; try { data = await res.json(); } catch { /* not JSON */ }
      if (!res.ok) { const err = data?.error || {}; state.last_error = err.code || String(res.status); throw new LlmError(err.message || `HTTP ${res.status}`, { status: res.status, code: err.code || "", type: err.type || "" }); }
      const objects = (Array.isArray(data.objects) ? data.objects : []).slice(0, 24).map((o) => ({ box: o.box, score: o.score })).filter((o) => o.box && [o.box.left, o.box.top, o.box.right, o.box.bottom].every(Number.isFinite));
      const cost = Number(res.headers.get("x-grandpa-request-cost-usd"));
      return { count: Number.isFinite(data.count) ? data.count : objects.length, objects, cost_usd: Number.isFinite(cost) ? cost : null };
    },
    /** GET /v1/key is free and shows this key's credit or daily limits. Returned as the API sends it. */
    async keyInfo() {
      let res; try { res = await fetch(`${cfg.grandpaBaseUrl}/key`, { headers: headers(), signal: AbortSignal.timeout(20_000) }); } catch { throw new LlmError("network", { code: "network" }); }
      noteHeaders(res.headers);
      let data = {}; try { data = await res.json(); } catch { /* ignore */ }
      if (!res.ok) throw new LlmError(data?.error?.message || `HTTP ${res.status}`, { status: res.status, code: data?.error?.code || "" });
      return data;
    },
  };
}

/** A friendly explanation for visitors or the owner. `audience` is "customer" or "admin". */
export function describeLlmError(e, audience = "customer") {
  const code = e?.code || "", status = e?.status || 0;
  if (code === "local_rate_limit" || code === "rate_limited") return "The assistant is very busy right now. Please try again in a minute.";
  if (code === "credit_used_up") return audience === "admin" ? "The Grandpa AI credit has run out. Add credit to your key (Buy more credit on libgrandpaai.com), then try again." : "The chat assistant is not available right now. Please use the order form or message us on WhatsApp.";
  if (["daily_limit_reached", "key_spend_limit", "insufficient_quota"].includes(code)) return audience === "admin" ? "The Grandpa AI daily limit was reached. It resets at midnight UTC." : "The chat assistant has reached its limit for today. Please use the order form or message us on WhatsApp.";
  if (status === 401 || ["missing_api_key", "invalid_api_key"].includes(code)) return audience === "admin" ? "The Grandpa AI key was not accepted. Check GRANDPA_API_KEY on the server." : "The chat assistant is not available right now. Please use WhatsApp.";
  if (status === 403 || code === "key_paused") return audience === "admin" ? "Grandpa AI has paused this key." : "The chat assistant is not available right now. Please use WhatsApp.";
  if (code === "unavailable" || status === 503) return "Voice is not available right now. You can still read the answer.";
  if (code === "message_too_long" || status === 400) return "That was too long or couldn't be processed. Please shorten it and try again.";
  if (code === "network" || status >= 500) return "I couldn't reach the assistant service. Please try again shortly.";
  return "Something went wrong with the assistant. Please try again.";
}

/**
 * Test stand-in. For the admin protocol it answers like a model that follows it:
 *   user text  "/call <tool> {json}"  ->  {"tool":"<tool>","input":{...}}
 *   after a TOOL RESULT message       ->  "Done. <start of result>"
 *   anything else                     ->  "Mock reply: <text>"
 * It also records what it was sent, so tests can check what the AI is (and is not) shown.
 */
export function createMockLlm() {
  const calls = [];
  return {
    kind: "mock", calls, state: { credit_remaining_usd: null, requests_left_today: null, daily_limit: null, last_ok_at: null, last_error: null },
    rejectImages: false,
    async complete({ messages, ...rest }) {
      calls.push({ messages, ...rest });
      if (this.rejectImages && messages.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === "image_url"))) throw new LlmError("attachments_unsupported", { status: 400, code: "attachments_unsupported" });
      const probe = messages.map((m) => (typeof m.content === "string" ? m.content : "")).join(" ").match(/Reply with ONLY this JSON and nothing else: (\{.*\})/);
      if (probe) return { text: probe[1], finish: "stop" };
      const last = messages[messages.length - 1];
      const text = typeof last.content === "string" ? last.content : last.content.filter((b) => b.type === "text").map((b) => b.text).join(" ");
      if (/^TOOL RESULT/.test(text)) return { text: `Done. ${text.replace(/^TOOL RESULT[^\n]*\n/, "").slice(0, 400)}`, finish: "stop" };
      const m = /^\/call\s+(\w+)\s*(\{.*\})?\s*$/s.exec(text.trim());
      const hasTools = messages.some((x) => x.role === "system" && typeof x.content === "string" && x.content.includes("reply with ONLY one JSON object"));
      if (m && hasTools) { let input = {}; try { input = m[2] ? JSON.parse(m[2]) : {}; } catch { /* empty */ } return { text: JSON.stringify({ tool: m[1], input }), finish: "stop" }; }
      return { text: `Mock reply: ${text.slice(0, 200)}`, finish: "stop" };
    },
    speakCalls: [], listenCalls: [], findCalls: [],
    async findObjects({ image, find }) {
      this.findCalls.push({ find, bytes: image.length, prefix: image.slice(0, 23) });
      const objects = Array.from({ length: find === "many" ? 24 : 3 }, (_, i) => ({ box: { left: 10 + i * 20, top: 20, right: 40 + i * 20, bottom: 60 }, score: 0.9 }));
      return { count: objects.length, objects, cost_usd: 0.004 };
    },
    async transcribe({ audio, type, prompt }) { this.listenCalls.push({ bytes: audio.length, type, prompt }); return "What do you sell?"; },
    async speak({ text, voice, accent }) { this.speakCalls.push({ text, voice, accent }); return { audio: Buffer.from("ID3-mock-audio-" + text.length), type: "audio/mpeg" }; },
    async keyInfo() { return { mock: true }; },
  };
}
export const _id = () => crypto.randomBytes(4).toString("hex");
