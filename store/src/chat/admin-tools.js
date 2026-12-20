import { randomId } from "../security.js";
import { now } from "../db.js";
import * as products from "../products.js";
import * as orders from "../orders.js";
import * as enquiries from "../enquiries.js";
import { uploadExists } from "../images.js";
import { UserError } from "../errors.js";

const obj = (properties, required = []) => ({ type: "object", properties, required });
const str = (description) => ({ type: "string", description });
const productFields = {
  name: str("Product name"), category: str("crops, livestock, fish, other..."), unit: str("Selling unit, e.g. head, bunch, kg, tray"),
  price: { type: ["number", "null"], description: "Price per unit, null = price on request" }, currency: { type: "string", enum: ["USD", "LRD"] },
  description: str("Short description"), availability: { type: "string", enum: products.AVAILABILITY },
  stock_qty: { type: ["integer", "null"], description: "Units in stock, null = not counted" }, visible: { type: "boolean" }, featured: { type: "boolean" },
  image: { type: ["string", "null"], description: "Path from an attached photo, e.g. /uploads/<name>.jpg" },
};

/** kind "read": runs at once and returns information. kind "write": only PREPARES a change that the owner must confirm. */
export const adminTools = [
  { name: "get_store_overview", kind: "read", description: "Counts of products, orders by status, payments to check, new messages, low stock.", input_schema: obj({}) },
  { name: "list_products", kind: "read", description: "List or search products.", input_schema: obj({ query: str("Search words"), include_removed: { type: "boolean" }, availability: { type: "string", enum: products.AVAILABILITY } }) },
  { name: "get_product", kind: "read", description: "Details of one product.", input_schema: obj({ product_id: { type: "integer" } }, ["product_id"]) },
  { name: "list_orders", kind: "read", description: "Recent orders (no customer contact details).", input_schema: obj({ status: { type: "string", enum: orders.STATUSES }, payment_status: { type: "string", enum: orders.PAYMENT_STATUSES }, limit: { type: "integer" } }) },
  { name: "get_order", kind: "read", description: "One order's items, status and history (no customer contact details).", input_schema: obj({ order_ref: str("e.g. OR-2026-0001") }, ["order_ref"]) },
  { name: "list_enquiries", kind: "read", description: "Customer messages waiting (topics and times only; the owner reads them on the Messages page).", input_schema: obj({ status: { type: "string", enum: ["new", "done"] } }) },
  { name: "sales_summary", kind: "read", description: "Orders, paid revenue and best sellers for the last N days.", input_schema: obj({ days: { type: "integer" } }) },
  { name: "create_product", kind: "write", description: "Add a new product.", input_schema: obj(productFields, ["name", "unit"]) },
  { name: "update_product", kind: "write", description: "Change a product. Send only the fields to change.", input_schema: obj({ product_id: { type: "integer" }, ...productFields }, ["product_id"]) },
  { name: "remove_product", kind: "write", description: "Remove a product from the store (it can be restored).", input_schema: obj({ product_id: { type: "integer" } }, ["product_id"]) },
  { name: "restore_product", kind: "write", description: "Bring back a removed product.", input_schema: obj({ product_id: { type: "integer" } }, ["product_id"]) },
  { name: "update_order_status", kind: "write", description: "Move an order forward.", input_schema: obj({ order_ref: str("Order reference"), status: { type: "string", enum: ["confirmed", "preparing", "ready", "dispatched", "delivered"] }, note: str("Optional note") }, ["order_ref", "status"]) },
  { name: "cancel_order", kind: "write", description: "Cancel an order.", input_schema: obj({ order_ref: str("Order reference"), reason: str("Why") }, ["order_ref"]) },
  { name: "set_order_total", kind: "write", description: "Set the agreed total of an order (needed when items have no price).", input_schema: obj({ order_ref: str("Order reference"), amount: { type: "number" }, currency: { type: "string", enum: ["USD", "LRD"] } }, ["order_ref", "amount", "currency"]) },
  { name: "confirm_payment", kind: "write", description: "Mark a payment as received (only after the owner has seen the money).", input_schema: obj({ order_ref: str("Order reference"), amount: { type: "number" }, note: str("Optional note") }, ["order_ref"]) },
  { name: "reject_payment", kind: "write", description: "Reject a payment reference the customer sent.", input_schema: obj({ order_ref: str("Order reference"), reason: str("Why") }, ["order_ref", "reason"]) },
  { name: "resolve_enquiry", kind: "write", description: "Mark a customer message as handled.", input_schema: obj({ enquiry_id: { type: "integer" } }, ["enquiry_id"]) },
];
const BY_NAME = Object.fromEntries(adminTools.map((t) => [t.name, t]));
export const adminToolNames = adminTools.map((t) => t.name);
const PENDING_TTL_MS = 30 * 60 * 1000;

/** Checks the model's tool input against the tool's schema (types, enums, required). Returns clean input or throws. */
export function validateToolInput(tool, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new UserError("The tool input must be an object.");
  const props = tool.input_schema.properties || {}; const out = {};
  for (const [k, v] of Object.entries(input)) {
    const sch = props[k]; if (!sch) throw new UserError(`Unknown field "${k}" for ${tool.name}.`);
    const types = Array.isArray(sch.type) ? sch.type : [sch.type];
    const ok = (t) => (t === "null" ? v === null : t === "integer" ? Number.isInteger(v) : t === "number" ? typeof v === "number" && Number.isFinite(v) : t === "string" ? typeof v === "string" : t === "boolean" ? typeof v === "boolean" : false);
    if (!types.some(ok)) throw new UserError(`Field "${k}" has the wrong type for ${tool.name}.`);
    if (sch.enum && !sch.enum.includes(v)) throw new UserError(`Field "${k}" must be one of: ${sch.enum.join(", ")}.`);
    out[k] = v;
  }
  for (const r of tool.input_schema.required || []) if (!(r in out)) throw new UserError(`Missing "${r}" for ${tool.name}.`);
  return out;
}

function checkImage(dataDir, image) { if (image && !uploadExists(dataDir, image)) throw new UserError("That photo path isn't valid. Use the path from an attached photo."); }

function describePending(db, dataDir, tool, input) {
  switch (tool) {
    case "create_product": { products.validateProduct(input, { dataDir }); checkImage(dataDir, input.image); const p = input; return `Add product "${p.name}" (${p.category || "other"}): ${p.price == null ? "price on request" : `${p.currency || "USD"} ${p.price} per ${p.unit}`}, ${p.availability || "available"}${p.stock_qty != null ? `, ${p.stock_qty} in stock` : ""}${p.image ? ", with photo" : ""}.`; }
    case "update_product": { const { product_id, ...rest } = input; const cur = products.getProduct(db, product_id); products.validateProduct(rest, { partial: true, dataDir }); checkImage(dataDir, rest.image); const ch = Object.entries(rest).map(([k, v]) => `${k}: ${cur[k] ?? "none"} → ${v ?? "none"}`).join("; "); return `Change "${cur.name}" (#${cur.id}): ${ch || "nothing"}.`; }
    case "remove_product": { const p = products.getProduct(db, input.product_id); if (p.archived) throw new UserError("That product is already removed."); return `Remove "${p.name}" (#${p.id}) from the store. You can restore it later.`; }
    case "restore_product": { const p = products.getProduct(db, input.product_id); if (!p.archived) throw new UserError("That product is not removed."); return `Restore "${p.name}" (#${p.id}) to the store.`; }
    case "update_order_status": { const o = orders.getOrder(db, input.order_ref); if (!orders.canMove(o.status, input.status)) throw new UserError(`Order ${o.ref} is ${o.status} and can't move to ${input.status}.`); return `Move order ${o.ref} (${o.customer_name}) from ${o.status} to ${input.status}.`; }
    case "cancel_order": { const o = orders.getOrder(db, input.order_ref); if (!orders.canMove(o.status, "cancelled")) throw new UserError(`Order ${o.ref} is ${o.status} and can't be cancelled.`); return `Cancel order ${o.ref} for ${o.customer_name}${input.reason ? `: ${input.reason}` : ""}.${o.payment_status === "paid" ? " It is already paid, so a refund will be marked as due." : ""}`; }
    case "set_order_total": { const o = orders.getOrder(db, input.order_ref); return `Set the total of order ${o.ref} (${o.customer_name}) to ${input.amount} ${input.currency}.`; }
    case "confirm_payment": { const o = orders.getOrder(db, input.order_ref); if (o.payment_status === "paid") throw new UserError("That order is already paid."); return `Mark order ${o.ref} (${o.customer_name}) as PAID${input.amount ? `: ${input.amount}` : o.payment_amount ? `: ${o.payment_amount}` : ""}. Reference from customer: ${o.payment_reference || "none"}. Only confirm if you have seen the money.`; }
    case "reject_payment": { const o = orders.getOrder(db, input.order_ref); return `Reject the payment on order ${o.ref} (${o.customer_name}): ${input.reason}. The order goes back to "awaiting payment".`; }
    case "resolve_enquiry": return `Mark customer message #${input.enquiry_id} as handled.`;
    default: throw new UserError("Unknown action.");
  }
}

export function createPending(db, dataDir, conversationId, tool, input) {
  const summary = describePending(db, dataDir, tool, input); // validates the request and the target before anything is stored
  const id = randomId(12);
  db.prepare("INSERT INTO pending_actions (id, conversation_id, tool, input_json, summary, created_at) VALUES (?,?,?,?,?,?)").run(id, conversationId, tool, JSON.stringify(input), summary, now());
  return { id, tool, summary };
}

export function listPending(db, conversationId) {
  const cutoff = new Date(Date.now() - PENDING_TTL_MS).toISOString();
  db.prepare("UPDATE pending_actions SET status = 'expired', resolved_at = ? WHERE status = 'pending' AND created_at < ?").run(now(), cutoff);
  return db.prepare("SELECT id, tool, summary, created_at FROM pending_actions WHERE conversation_id = ? AND status = 'pending' ORDER BY created_at").all(conversationId);
}

/** Runs an approved change. Called only from the admin API after a real button press. */
export function resolvePending(db, dataDir, id, approve, { actor = "admin (approved)" } = {}) {
  const a = db.prepare("SELECT * FROM pending_actions WHERE id = ?").get(String(id));
  if (!a) throw new UserError("That request was not found.", 404, "not_found");
  if (a.status !== "pending") throw new UserError(`That request was already ${a.status}.`, 409, "conflict");
  if (Date.now() - Date.parse(a.created_at) > PENDING_TTL_MS) { db.prepare("UPDATE pending_actions SET status = 'expired', resolved_at = ? WHERE id = ?").run(now(), a.id); throw new UserError("That request expired. Ask the assistant again.", 410, "expired"); }
  if (!approve) { db.prepare("UPDATE pending_actions SET status = 'cancelled', resolved_at = ? WHERE id = ?").run(now(), a.id); return { status: "cancelled" }; }
  const input = JSON.parse(a.input_json);
  switch (a.tool) {
    case "create_product": products.createProduct(db, dataDir, input, actor); break;
    case "update_product": { const { product_id, ...rest } = input; products.updateProduct(db, dataDir, product_id, rest, actor); break; }
    case "remove_product": products.archiveProduct(db, input.product_id, actor); break;
    case "restore_product": products.restoreProduct(db, input.product_id, actor); break;
    case "update_order_status": orders.setStatus(db, input.order_ref, input.status, { actor, note: input.note || "" }); break;
    case "cancel_order": orders.setStatus(db, input.order_ref, "cancelled", { actor, note: input.reason || "" }); break;
    case "set_order_total": orders.setAgreedTotal(db, input.order_ref, { [input.currency]: input.amount }, { actor }); break;
    case "confirm_payment": orders.confirmPayment(db, input.order_ref, { amount: input.amount, note: input.note || "" }, { actor }); break;
    case "reject_payment": orders.rejectPayment(db, input.order_ref, input.reason, { actor }); break;
    case "resolve_enquiry": enquiries.setEnquiryStatus(db, input.enquiry_id, "done", actor); break;
    default: throw new UserError("Unknown action.");
  }
  db.prepare("UPDATE pending_actions SET status = 'done', resolved_at = ?, result_json = ? WHERE id = ?").run(now(), JSON.stringify({ ok: true }), a.id);
  return { status: "done", summary: a.summary };
}

const slim = (p) => ({ id: p.id, name: p.name, category: p.category, unit: p.unit, price: p.price, currency: p.currency, availability: p.availability, stock_qty: p.stock_qty, visible: p.visible, featured: p.featured, removed: p.archived, has_photo: !!p.image, description: p.description });
/** Orders as the AI sees them: no names, phone numbers, addresses, notes or payment references. */
const slimOrder = (o) => ({ ref: o.ref, status: o.status, payment_status: o.payment_status, delivery: o.delivery_method, items: o.items.map((i) => `${i.quantity} ${i.unit} ${i.name}`), totals: o.totals, needs_quote: o.needs_quote, payment_method: o.payment_method, has_payment_reference: !!o.payment_reference, source: o.source, created_at: o.created_at });

/** Runs one tool call from the model. Writes only prepare a pending change. Returns the data the model sees. */
export function runAdminTool(name, rawInput, ctx) {
  const tool = BY_NAME[name];
  if (!tool) throw new UserError(`Unknown tool: ${name}`);
  const input = validateToolInput(tool, rawInput);
  const { db, dataDir } = ctx;
  if (tool.kind === "write") {
    const p = createPending(db, dataDir, ctx.conversationId, name, input);
    ctx.pending.push(p);
    return { prepared: true, summary: p.summary, note: "NOT done yet. The owner must press Confirm in the chat." };
  }
  switch (name) {
    case "get_store_overview": return orders.overview(db);
    case "list_products": return { products: products.listAdmin(db, { q: input.query, archived: !!input.include_removed, availability: input.availability }).slice(0, 40).map(slim) };
    case "get_product": return slim(products.getProduct(db, input.product_id));
    case "list_orders": return { orders: orders.listOrders(db, { status: input.status, payment_status: input.payment_status, limit: Math.min(input.limit || 15, 30) }).map(slimOrder) };
    case "get_order": { const o = orders.getOrder(db, input.order_ref); return { ...slimOrder(o), history: o.events.slice(-10).map((e) => ({ at: e.at, actor: e.actor, type: e.type })) }; }
    case "list_enquiries": return { messages: enquiries.listEnquiries(db, { status: input.status || "", limit: 30 }).map((e) => ({ id: e.id, topic: e.topic, source: e.source, status: e.status, created_at: e.created_at })) };
    case "sales_summary": return orders.salesSummary(db, input.days || 30);
    default: throw new UserError(`Unknown tool: ${name}`);
  }
}
