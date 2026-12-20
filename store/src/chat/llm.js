import Anthropic from "@anthropic-ai/sdk";
import crypto from "node:crypto";

/**
 * LLM access for both chat assistants (Anthropic Messages API, manual tool loop lives in engine.js).
 *  - "anthropic": real Claude. Needs ANTHROPIC_API_KEY.
 *  - "mock": deterministic stand-in used by tests and demos. Never used unless CHAT_PROVIDER=mock.
 *  - "off": chat is unavailable; the store keeps working.
 */
export function createLlm(cfg) {
  if (cfg.chatProvider === "mock") return createMockLlm();
  if (cfg.chatProvider !== "anthropic") return null;
  const client = new Anthropic({ maxRetries: 2, timeout: 60_000 });

  return {
    kind: "anthropic",
    /** One Messages API call. Returns the raw message (content blocks, stop_reason, usage). */
    async complete({ model, system, tools, messages, maxTokens, effort }) {
      const params = {
        model,
        max_tokens: maxTokens,
        // The system prompt is stable between turns, so cache it.
        system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
        tools,
        messages,
        output_config: { effort },
      };
      // Claude Opus 5.5: ask the API to re-run a request on a fallback model if a safety classifier declines it.
      if (model.startsWith("claude-opus-5-5")) {
        return client.beta.messages.create({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" });
      }
      return client.messages.create(params);
    },
  };
}

/** Friendly message for API failures, using the SDK's typed errors. */
export function describeLlmError(err) {
  if (err instanceof Anthropic.AuthenticationError) return "The assistant isn't set up correctly yet (API key). Please contact the REAP team.";
  if (err instanceof Anthropic.RateLimitError) return "The assistant is very busy right now. Please try again in a minute.";
  if (err instanceof Anthropic.BadRequestError) return "The assistant couldn't process that request. Please try rephrasing it.";
  if (err instanceof Anthropic.APIConnectionError) return "I couldn't reach the assistant service. Please try again shortly.";
  if (err instanceof Anthropic.APIError) return "The assistant had a problem. Please try again shortly.";
  return "Something went wrong with the assistant. Please try again.";
}

/**
 * Test double. Behaviour:
 *   user text  "/call <tool_name> {json}"   -> asks for that tool
 *   after a tool result                      -> "Done. <first 400 chars of result>"
 *   anything else                            -> "Mock reply: <text>"
 */
export function createMockLlm() {
  const id = () => "toolu_" + crypto.randomBytes(8).toString("hex");
  return {
    kind: "mock",
    async complete({ messages }) {
      const last = messages[messages.length - 1];
      if (last.role === "user" && Array.isArray(last.content) && last.content.some((b) => b.type === "tool_result")) {
        const text = last.content.filter((b) => b.type === "tool_result").map((b) => (typeof b.content === "string" ? b.content : JSON.stringify(b.content))).join(" | ");
        return { stop_reason: "end_turn", content: [{ type: "text", text: `Done. ${text.slice(0, 400)}` }], usage: {} };
      }
      const text = typeof last.content === "string" ? last.content : last.content.filter((b) => b.type === "text").map((b) => b.text).join(" ");
      const m = /^\/call\s+(\w+)\s*(\{.*\})?\s*$/s.exec(text.trim());
      if (m) {
        let input = {}; try { input = m[2] ? JSON.parse(m[2]) : {}; } catch { /* leave empty */ }
        return { stop_reason: "tool_use", content: [{ type: "text", text: "Let me check." }, { type: "tool_use", id: id(), name: m[1], input }], usage: {} };
      }
      return { stop_reason: "end_turn", content: [{ type: "text", text: `Mock reply: ${text.slice(0, 200)}` }], usage: {} };
    },
  };
}
