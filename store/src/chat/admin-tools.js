import { randomId } from "../security.js";
import { now, audit } from "../db.js";
import * as products from "../products.js";
import * as orders from "../orders.js";
import * as enquiries from "../enquiries.js";
import { uploadExists } from "../images.js";
import { UserError } from "../errors.js";

const obj = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const str = (description) => ({ type: "string", description });
const productFields = {
  name: str("Product name"), category: str("Category, e.g. crops, livestock, fish, other"), unit: str("Selling unit, e.g. head, bunch, kg, tray"),
  price: { type: ["number", "null"], description: "Price per unit, or null for 'price on request'" }, currency: { type: "string", enum: ["USD", "LRD"] },
  description: str("Short description (up to 1000 characters)"),
  availability: { type: "string", enum: products.AVAILABILITY }, stock_qty: { type: ["integer", "null"], description: "Units in stock, or null to not track stock" },
  visible: { type: "boolean", description: "Show on the website" }, featured: { type: "boolean", description: "Show first / on the home page" },
  image: { type: ["string", "null"], description: "Photo path from an attached photo, like /uploads/<name>.jpg, or null to remove" },
};

export const adminTools = [
  { name: "get_store_overview", description: "Counts of products, orders by status, payments waiting to be checked, new customer messages and low stock.", input_schema: obj({}) },
  { name: "list_products", description: "List or search products.", input_schema: obj({ query: str("Search words"), include_removed: { type: "boolean" }, availability: { type: "string", enum: products.AVAILABILITY } }) },
  { name: "get_product", description: "Full details of one product.", input_schema: obj({ product_id: { type: "integer" } }, ["product_id"]) },
  { name: "create_product", description: "Add a new product to the store. Happens immediately.", input_schema: obj(productFields, ["name", "unit"]) },
  { name: "update_product", description: "Change a product (price, availability, stock, description, photo, visibility...). Only send the fields to change. Happens immediately.", input_schema: obj({ product_id: { type: "integer" }, ...productFields }, ["product_id"]) },
  { name: "remove_product", description: "PROPOSE removing a product from the store (it can be restored later). The owner must approve with a button.", input_schema: obj({ product_id: { type: "integer" } }, ["product_id"]) },
  { name: "restore_product", description: "Bring back a removed product. Happens immediately.", input_schema: obj({ product_id: { type: "integer" } }, ["product_id"]) },
  { name: "list_orders", description: "List recent orders, optionally filtered.", input_schema: obj({ status: { type: "string", enum: orders.STATUSES }, payment_status: { type: "string", enum: orders.PAYMENT_STATUSES }, search: str("Order ref, customer name or phone"), limit: { type: "integer", minimum: 1, maximum: 50 } }) },
  { name: "get_order", description: "Full details and history of one order.", input_schema: obj({ order_ref: str("e.g. OR-2026-0001") }, ["order_ref"]) },
  { name: "update_order_status", description: "Move an order forward (confirmed, preparing, ready, dispatched, delivered). Happens immediately. For cancelling, use cancel_order.", input_schema: obj({ order_ref: str("Order reference"), status: { type: "string", enum: ["confirmed", "preparing", "ready", "dispatched", "delivered"] }, note: str("Optional note") }, ["order_ref", "status"]) },
  { name: "cancel_order", description: "PROPOSE cancelling an order. The owner must approve with a button.", input_schema: obj({ order_ref: str("Order reference"), reason: str("Why") }, ["order_ref"]) },
  { name: "set_order_total", description: "PROPOSE setting the agreed total of an order (needed when items have no price). The owner must approve with a button.", input_schema: obj({ order_ref: str("Order reference"), amount: { type: "number" }, currency: { type: "string", enum: ["USD", "LRD"] } }, ["order_ref", "amount", "currency"]) },
  { name: "confirm_payment", description: "PROPOSE marking a payment as received. The owner must approve with a button, after checking the money really arrived.", input_schema: obj({ order_ref: str("Order reference"), amount: { type: "number" }, note: str("Optional note") }, ["order_ref"]) },
  { name: "reject_payment", description: "PROPOSE rejecting a payment reference the customer sent (money not found). The owner must approve with a button.", input_schema: obj({ order_ref: str("Order reference"), reason: str("Why it was rejected") }, ["order_ref", "reason"]) },
  { name: "list_enquiries", description: "Customer messages and follow-up requests.", input_schema: obj({ status: { type: "string", enum: ["new", "done"] } }) },
  { name: "resolve_enquiry", description: "Mark a customer message as handled.", input_schema: obj({ enquiry_id: { type: "integer" } }, ["enquiry_id"]) },
  { name: "sales_summary", description: "Orders, paid revenue and best sellers for the last N days.", input_schema: obj({ days: { type: "integer", minimum: 1, maximum: 365 } }) },
];

const PENDING_TOOLS = new Set(["remove_product", "cancel_order", "set_order_total", "confirm_payment", "reject_payment"]);
const PENDING_TTL_MS = 30 * 60 * 1000;

function describePending(db, tool, input) {
  switch (tool) {
    case "remove_product": { const p = products.getProduct(db, input.product_id); if (p.archived) throw new UserError("That product is already removed."); return `Remove "${p.name}" (#${p.id}) from the store. You can restore it later.`; }
    case "cancel_order": { const o = orders.getOrder(db, input.order_ref); if (!orders.canMove(o.status, "cancelled")) throw new UserError(`Order ${o.ref} is ${o.status} and can't be cancelled.`); return `Cancel order ${o.ref} for ${o.customer_name}${input.reason ? `: ${input.reason}` : ""}.${o.payment_status === "paid" ? " It is already paid, so a refund will be marked as due." : ""}`; }
    case "set_order_total": { const o = orders.getOrder(db, input.order_ref); return `Set the total of order ${o.ref} (${o.customer_name}) to ${input.amount} ${input.currency}.`; }
    case "confirm_payment": { const o = orders.getOrder(db, input.order_ref); if (o.payment_status === "paid") throw new UserError("That order is already paid."); return `Mark order ${o.ref} (${o.customer_name}) as PAID${input.amount ? `: ${input.amount}` : o.payment_amount ? `: ${o.payment_amount}` : ""}. Reference from customer: ${o.payment_reference || "none"}.`; }
    case "reject_payment": { const o = orders.getOrder(db, input.order_ref); return `Reject the payment on order ${o.ref} (${o.customer_name}): ${input.reason}. The order goes back to "awaiting payment".`; }
    default: throw new UserError("Unknown action.");
  }
}

export function createPending(db, conversationId, tool, input) {
  const summary = describePending(db, tool, input); // also validates the target exists
  const id = randomId(12);
  db.prepare("INSERT INTO pending_actions (id, conversation_id, tool, input_json, summary, created_at) VALUES (?,?,?,?,?,?)").run(id, conversationId, tool, JSON.stringify(input), summary, now());
  return { id, tool, summary };
}

export function listPending(db, conversationId) {
  const cutoff = new Date(Date.now() - PENDING_TTL_MS).toISOString();
  db.prepare("UPDATE pending_actions SET status = 'expired', resolved_at = ? WHERE status = 'pending' AND created_at < ?").run(now(), cutoff);
  return db.prepare("SELECT id, tool, summary, created_at FROM pending_actions WHERE conversation_id = ? AND status = 'pending' ORDER BY created_at").all(conversationId);
}

/** Runs an approved action. Called only from the admin API after a real button press. */
export function resolvePending(db, id, approve, { actor = "admin (approved)" } = {}) {
  const a = db.prepare("SELECT * FROM pending_actions WHERE id = ?").get(String(id));
  if (!a) throw new UserError("That request was not found.", 404, "not_found");
  if (a.status !== "pending") throw new UserError(`That request was already ${a.status}.`, 409, "conflict");
  if (Date.now() - Date.parse(a.created_at) > PENDING_TTL_MS) { db.prepare("UPDATE pending_actions SET status = 'expired', resolved_at = ? WHERE id = ?").run(now(), a.id); throw new UserError("That request expired. Ask the assistant again.", 410, "expired"); }
  if (!approve) { db.prepare("UPDATE pending_actions SET status = 'cancelled', resolved_at = ? WHERE id = ?").run(now(), a.id); return { status: "cancelled" }; }
  const input = JSON.parse(a.input_json); let result;
  switch (a.tool) {
    case "remove_product": result = products.archiveProduct(db, input.product_id, actor); break;
    case "cancel_order": result = orders.setStatus(db, input.order_ref, "cancelled", { actor, note: input.reason || "" }); break;
    case "set_order_total": result = orders.setAgreedTotal(db, input.order_ref, { [input.currency]: input.amount }, { actor }); break;
    case "confirm_payment": result = orders.confirmPayment(db, input.order_ref, { amount: input.amount, note: input.note || "" }, { actor }); break;
    case "reject_payment": result = orders.rejectPayment(db, input.order_ref, input.reason, { actor }); break;
    default: throw new UserError("Unknown action.");
  }
  db.prepare("UPDATE pending_actions SET status = 'done', resolved_at = ?, result_json = ? WHERE id = ?").run(now(), JSON.stringify({ ok: true }), a.id);
  return { status: "done", summary: a.summary };
}

const slim = (p) => ({ id: p.id, name: p.name, category: p.category, unit: p.unit, price: p.price, currency: p.currency, availability: p.availability, stock_qty: p.stock_qty, visible: p.visible, featured: p.featured, removed: p.archived, has_photo: !!p.image, description: p.description });
const slimOrder = (o) => ({ ref: o.ref, status: o.status, payment_status: o.payment_status, customer: o.customer_name, phone: o.phone, delivery: o.delivery_method, address: o.address, items: o.items.map((i) => `${i.quantity} ${i.unit} ${i.name}`), totals: o.totals, needs_quote: o.needs_quote, payment_method: o.payment_method, payment_reference: o.payment_reference, notes: o.notes, created_at: o.created_at });

export async function runAdminTool(name, input, ctx) {
  const { db, dataDir } = ctx; const actor = "assistant";
  if (PENDING_TOOLS.has(name)) {
    const p = createPending(db, ctx.conversationId, name, input);
    ctx.pending.push(p);
    return { proposed: true, action_id: p.id, summary: p.summary, note: "Not done yet. The owner must press Confirm in the chat." };
  }
  switch (name) {
    case "get_store_overview": return orders.overview(db);
    case "list_products": return { products: products.listAdmin(db, { q: input.query, archived: !!input.include_removed, availability: input.availability }).slice(0, 50).map(slim) };
    case "get_product": return slim(products.getProduct(db, input.product_id));
    case "create_product": { checkImage(dataDir, input.image); const p = products.createProduct(db, dataDir, input, actor); return { created: slim(p) }; }
    case "update_product": { const { product_id, ...rest } = input; checkImage(dataDir, rest.image); return { updated: slim(products.updateProduct(db, dataDir, product_id, rest, actor)) }; }
    case "restore_product": return { restored: slim(products.restoreProduct(db, input.product_id, actor)) };
    case "list_orders": return { orders: orders.listOrders(db, { status: input.status, payment_status: input.payment_status, q: input.search, limit: input.limit || 20 }).map(slimOrder) };
    case "get_order": { const o = orders.getOrder(db, input.order_ref); return { ...slimOrder(o), history: o.events.slice(-12) }; }
    case "update_order_status": return slimOrder(orders.setStatus(db, input.order_ref, input.status, { actor, note: input.note || "" }));
    case "list_enquiries": return { messages: enquiries.listEnquiries(db, { status: input.status || "", limit: 30 }) };
    case "resolve_enquiry": return enquiries.setEnquiryStatus(db, input.enquiry_id, "done", actor);
    case "sales_summary": return orders.salesSummary(db, input.days || 30);
    default: throw new UserError(`Unknown tool: ${name}`);
  }
}
function checkImage(dataDir, image) { if (image && !uploadExists(dataDir, image)) throw new UserError("That photo path isn't valid. Use the path from an attached photo."); }
export { audit };
