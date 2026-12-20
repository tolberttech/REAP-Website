import { randomId, sha } from "../security.js";
import { now } from "../db.js";
import { UserError } from "../errors.js";
import { describeLlmError } from "./llm.js";
import { customerTools, runCustomerTool } from "./customer-tools.js";
import { adminTools, runAdminTool, listPending } from "./admin-tools.js";
import { customerSystemPrompt, adminSystemPrompt } from "./prompts.js";
import { getSettings } from "../settings.js";
import { readUploadBase64 } from "../images.js";

const MAX_STEPS = 8;
const HISTORY_LIMIT = 30;

const KINDS = {
  customer: { tools: customerTools, run: runCustomerTool, system: customerSystemPrompt, maxTokens: 4000, effort: "low", maxText: 1000, maxMessages: 60 },
  admin: { tools: adminTools, run: runAdminTool, system: adminSystemPrompt, maxTokens: 8000, effort: "medium", maxText: 4000, maxMessages: 400 },
};

function loadConversation(db, id, kind) {
  if (id) {
    const c = db.prepare("SELECT * FROM chat_conversations WHERE id = ? AND kind = ?").get(String(id), kind);
    if (c) return c;
  }
  const cid = randomId(16);
  db.prepare("INSERT INTO chat_conversations (id, kind, created_at, updated_at) VALUES (?,?,?,?)").run(cid, kind, now(), now());
  return db.prepare("SELECT * FROM chat_conversations WHERE id = ?").get(cid);
}

export function loadHistory(db, conversationId) {
  const rows = db.prepare("SELECT role, content FROM chat_messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?").all(conversationId, HISTORY_LIMIT).reverse();
  while (rows.length && rows[0].role !== "user") rows.shift();
  return rows.map((r) => ({ role: r.role, content: r.content }));
}

const toolResultBlock = (id, payload, isError = false) => ({ type: "tool_result", tool_use_id: id, content: JSON.stringify(payload).slice(0, 8000), ...(isError ? { is_error: true } : {}) });

/**
 * Runs one user turn: stores the message, lets the model call tools (manual loop), stores the final reply.
 * `ctx` carries services (db, dataDir, limiter, ipKey). Returns { conversation_id, reply, pending }.
 */
export async function runTurn({ db, cfg, llm, kind, conversationId, text, imagePaths = [], ctx }) {
  const k = KINDS[kind];
  if (!llm) throw new UserError("The assistant is not available right now.", 503, "chat_unavailable");
  text = String(text || "").trim();
  if (!text && !imagePaths.length) throw new UserError("Please type a message.");
  if (text.length > k.maxText) throw new UserError(`Please keep messages under ${k.maxText} characters.`);

  const conv = loadConversation(db, conversationId, kind);
  const count = db.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE conversation_id = ? AND role = 'user'").get(conv.id).n;
  if (count >= k.maxMessages) throw new UserError("This conversation is getting long. Please start a new chat.", 429, "conversation_full");

  const history = loadHistory(db, conv.id);
  const stored = imagePaths.length ? `${imagePaths.map((p) => `[Attached photo: ${p}]`).join("\n")}\n${text}`.trim() : text;
  db.prepare("INSERT INTO chat_messages (conversation_id, role, content, created_at) VALUES (?,?,?,?)").run(conv.id, "user", stored, now());

  // Photos are shown to the model for this turn only.
  const blocks = [];
  for (const p of imagePaths.slice(0, 3)) { const data = readUploadBase64(ctx.dataDir, p); if (data) blocks.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } }); }
  blocks.push({ type: "text", text: stored });
  const messages = [...history, { role: "user", content: blocks.length > 1 ? blocks : stored }];

  const settings = getSettings(db);
  const system = k.system(settings);
  const model = kind === "admin" ? cfg.adminModel : cfg.customerModel;
  const tctx = { ...ctx, conversationId: conv.id, pending: [] };
  let reply = "";

  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const resp = await llm.complete({ model, system, tools: k.tools, messages, maxTokens: k.maxTokens, effort: k.effort });
      const textOut = resp.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();

      if (resp.stop_reason === "refusal") { reply = "Sorry, I can't help with that request."; break; }
      if (resp.stop_reason !== "tool_use") {
        reply = textOut || "Sorry, I didn't have an answer for that. Could you rephrase?";
        if (resp.stop_reason === "max_tokens") reply += "\n\n(My answer was cut short. Ask me to continue if you need more.)";
        break;
      }
      // Tool use: pass the assistant turn back unchanged, answer every tool call in one user message.
      messages.push({ role: "assistant", content: resp.content });
      const results = [];
      for (const b of resp.content.filter((x) => x.type === "tool_use")) {
        try { results.push(toolResultBlock(b.id, await k.run(b.name, b.input || {}, tctx))); }
        catch (e) {
          if (!(e instanceof UserError)) console.error(`[chat:${kind}] tool ${b.name} failed:`, e);
          results.push(toolResultBlock(b.id, { error: e instanceof UserError ? e.message : "That didn't work. Please try again." }, true));
        }
      }
      messages.push({ role: "user", content: results });
      if (step === MAX_STEPS - 1) reply = "I wasn't able to finish that. Please try again with a simpler request.";
    }
  } catch (e) {
    if (!(e instanceof UserError)) console.error(`[chat:${kind}] model error:`, e?.status || "", e?.message || e);
    reply = e instanceof UserError ? e.message : describeLlmError(e);
  }

  db.prepare("INSERT INTO chat_messages (conversation_id, role, content, created_at) VALUES (?,?,?,?)").run(conv.id, "assistant", reply, now());
  db.prepare("UPDATE chat_conversations SET updated_at = ? WHERE id = ?").run(now(), conv.id);
  return { conversation_id: conv.id, reply, pending: kind === "admin" ? listPending(db, conv.id) : [] };
}

/** Customer chats are not kept forever. */
export function purgeOldChats(db, days = 90) {
  const cut = new Date(Date.now() - days * 86400_000).toISOString();
  const r = db.prepare("DELETE FROM chat_conversations WHERE kind = 'customer' AND updated_at < ?").run(cut);
  db.prepare("UPDATE chat_conversations SET ip_hash = '' WHERE updated_at < ?").run(cut);
  return r.changes;
}

export const customerChatsToday = (db) => db.prepare(
  "SELECT COUNT(*) AS n FROM chat_messages m JOIN chat_conversations c ON c.id = m.conversation_id WHERE c.kind = 'customer' AND m.role = 'user' AND m.created_at > ?"
).get(new Date(Date.now() - 86400_000).toISOString()).n;
export { sha };
