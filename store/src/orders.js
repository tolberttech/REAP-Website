import { now, audit, tx } from "./db.js";
import { UserError, notFound } from "./errors.js";
import { normalizePhone, safeEqual } from "./security.js";
import { ORDERABLE, adjustStock } from "./products.js";
import { getSettings } from "./settings.js";
import { notify, nextCode } from "./portal/db.js";
import { recordSale } from "./portal/stock.js";
import { orderMail } from "./mail.js";
import { orderBalance, settleOrder, refundOrder } from "./portal/money.js";

export const STATUSES = ["received", "confirmed", "preparing", "ready", "dispatched", "delivered", "cancelled"];
export const PAYMENT_STATUSES = ["unpaid", "awaiting_payment", "pending_confirmation", "pay_on_delivery", "paid", "refund_due", "refunded"];
const rank = (s) => STATUSES.indexOf(s);

const clean = (v, max, label, { required = false, min = 0 } = {}) => {
  if (v === undefined || v === null) v = "";
  if (typeof v !== "string") throw new UserError(`${label} must be text.`);
  v = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim();
  if (required && v.length < Math.max(1, min)) throw new UserError(`${label} is required.`);
  if (v.length > max) throw new UserError(`${label} must be ${max} characters or fewer.`);
  return v;
};
const money = (n) => Math.round(n * 100) / 100;

export const orderShape = (r, { events = [] } = {}) => r && ({
  id: r.id, ref: r.ref, status: r.status, payment_status: r.payment_status, payment_method: r.payment_method,
  payment_reference: r.payment_reference, payment_amount: r.payment_amount, payment_note: r.payment_note,
  customer_name: r.customer_name, phone: r.phone, email: r.email, customer_type: r.customer_type,
  delivery_method: r.delivery_method, address: r.address, needed_when: r.needed_when, call_time: r.call_time, notes: r.notes,
  items: JSON.parse(r.items_json), totals: JSON.parse(r.totals_json), needs_quote: !!r.needs_quote, source: r.source,
  created_at: r.created_at, updated_at: r.updated_at, confirmed_at: r.confirmed_at, paid_at: r.paid_at, events,
});

/** What a customer may see about their own order. */
export const customerView = (o) => ({
  ref: o.ref, status: o.status, payment_status: o.payment_status, delivery_method: o.delivery_method,
  items: o.items.map((i) => ({ name: i.name, unit: i.unit, quantity: i.quantity, line_total: i.line_total, currency: i.currency })),
  totals: o.totals, needs_quote: o.needs_quote, created_at: o.created_at,
});

function nextRef(db) {
  const year = new Date().getUTCFullYear();
  const name = `order:${year}`;
  db.prepare("INSERT INTO counters (name, value) VALUES (?, 0) ON CONFLICT(name) DO NOTHING").run(name);
  db.prepare("UPDATE counters SET value = value + 1 WHERE name = ?").run(name);
  const n = db.prepare("SELECT value FROM counters WHERE name = ?").get(name).value;
  return `OR-${year}-${String(n).padStart(4, "0")}`;
}

function event(db, orderId, actor, type, detail = "") {
  db.prepare("INSERT INTO order_events (order_id, at, actor, type, detail) VALUES (?,?,?,?,?)").run(orderId, now(), actor, type, String(detail).slice(0, 500));
}
const row = (db, ref) => {
  const r = db.prepare("SELECT * FROM orders WHERE ref = ?").get(String(ref || "").trim().toUpperCase());
  if (!r) throw notFound("Order not found.");
  return r;
};
const eventsFor = (db, id) => db.prepare("SELECT at, actor, type, detail FROM order_events WHERE order_id = ? ORDER BY id").all(id);

export function getOrder(db, ref) { const r = row(db, ref); return orderShape(r, { events: eventsFor(db, r.id) }); }

/** Looks an order up for a customer: the reference and the phone number must both match. */
export function getOrderForCustomer(db, ref, phone) {
  const r = db.prepare("SELECT * FROM orders WHERE ref = ?").get(String(ref || "").trim().toUpperCase());
  const ok = r && normalizePhone(phone).length >= 6 && safeEqual(normalizePhone(phone), r.phone_norm);
  if (!ok) throw new UserError("I couldn't find an order with that reference and phone number. Please check both and try again.", 404, "not_found");
  return orderShape(r);
}

export function createOrder(db, input, { source = "website", conversationId = null, actor = "customer" } = {}) {
  const name = clean(input.customer_name, 80, "Name", { required: true, min: 2 });
  const phone = clean(input.phone, 25, "Phone number", { required: true });
  const phoneNorm = normalizePhone(phone);
  if (phoneNorm.length < 6 || phoneNorm.length > 15) throw new UserError("Please enter a valid phone or WhatsApp number.");
  const email = clean(input.email, 120, "Email");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new UserError("That email address doesn't look right.");
  const delivery = input.delivery_method === "pickup" ? "pickup" : "delivery";
  const address = clean(input.address, 300, "Address");
  if (delivery === "delivery" && !address) throw new UserError("Please add a delivery address or landmark, or choose pick-up.");

  const itemsIn = Array.isArray(input.items) ? input.items : [];
  if (!itemsIn.length) throw new UserError("Your order has no items.");
  if (itemsIn.length > 30) throw new UserError("Please keep an order to 30 different products or fewer.");
  const merged = new Map();
  for (const it of itemsIn) {
    const id = Number(it.product_id ?? it.productId), q = Number(it.quantity ?? it.qty);
    if (!Number.isInteger(id) || id <= 0) throw new UserError("One of the products in your order is not valid.");
    if (!Number.isInteger(q) || q < 1 || q > 999) throw new UserError("Quantities must be whole numbers from 1 to 999.");
    merged.set(id, Math.min(999, (merged.get(id) || 0) + q));
  }

  return tx(db, () => {
    const items = []; const totals = {}; let needsQuote = false;
    for (const [id, qty] of merged) {
      const p = db.prepare("SELECT * FROM products WHERE id = ?").get(id);
      if (!p || p.archived_at || !p.visible) throw new UserError("One of the products in your order is no longer available. Please remove it and try again.", 409, "unavailable");
      if (!ORDERABLE.includes(p.availability) || p.stock_qty === 0) throw new UserError(`${p.name} is not available to order right now.`, 409, "unavailable");
      if (p.stock_qty !== null && qty > p.stock_qty) throw new UserError(`Only ${p.stock_qty} ${p.name} (${p.unit}) available right now.`, 409, "stock");
      const unitPrice = p.price;
      const lineTotal = unitPrice === null ? null : money(unitPrice * qty);
      if (lineTotal === null) needsQuote = true; else totals[p.currency] = money((totals[p.currency] || 0) + lineTotal);
      items.push({ product_id: p.id, name: p.name, unit: p.unit, quantity: qty, unit_price: unitPrice, currency: p.currency, line_total: lineTotal });
    }
    const t = now(); const ref = nextRef(db);
    const res = db.prepare(`INSERT INTO orders (ref, customer_name, phone, phone_norm, email, customer_type, delivery_method, address, needed_when, call_time, notes, items_json, totals_json, needs_quote, source, conversation_id, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      ref, name, phone, phoneNorm, email, clean(input.customer_type, 60, "Customer type"), delivery, address, clean(input.needed_when ?? input.when, 80, "When needed"),
      clean(input.call_time, 60, "Best time to call"), clean(input.notes, 1000, "Notes"), JSON.stringify(items), JSON.stringify(totals), needsQuote ? 1 : 0, source, conversationId, t, t);
    event(db, Number(res.lastInsertRowid), actor, "created", `Order placed via ${source}`);
    audit(db, actor, "create", "order", ref, { source, items: items.length });
    if (!db.prepare("SELECT 1 FROM p_customers WHERE replace(replace(replace(replace(replace(phone,' ',''),'-',''),'+',''),'(',''),')','') = ?").get(phoneNorm)) db.prepare("INSERT INTO p_customers (code, name, phone, email, address, created_at, updated_at, notes) VALUES (?,?,?,?,?,?,?,?)").run(nextCode(db, "CUS"), name, phone, email, address, t, t, `Added from order ${ref}`);
    if (["website", "chat"].includes(source)) notify(db, { roles: ["sales"], text: `New order ${ref} from ${name}`, link: `orders/${ref}` });
    if (["website", "chat"].includes(source)) orderMail(db, row(db, ref), "received");
    return getOrder(db, ref);
  });
}

function reserveStock(db, o) {
  for (const it of JSON.parse(o.items_json)) {
    if (!adjustStock(db, it.product_id, -it.quantity)) throw new UserError(`Not enough stock of ${it.name} to confirm this order. Update the stock first.`, 409, "stock");
    recordSale(db, it.product_id, it.quantity, o.ref);
  }
  db.prepare("UPDATE orders SET stock_reserved = 1 WHERE id = ?").run(o.id);
}
function releaseStock(db, o) {
  if (!o.stock_reserved) return;
  for (const it of JSON.parse(o.items_json)) { adjustStock(db, it.product_id, it.quantity); recordSale(db, it.product_id, it.quantity, o.ref, true); }
  db.prepare("UPDATE orders SET stock_reserved = 0 WHERE id = ?").run(o.id);
}

export function canMove(from, to) {
  if (!STATUSES.includes(to)) return false;
  if (from === "delivered" || from === "cancelled") return false;
  if (to === "cancelled") return true;
  return rank(to) > rank(from);
}

export function setStatus(db, ref, to, { actor = "admin", note = "" } = {}) {
  return tx(db, () => {
    const o = row(db, ref);
    if (!canMove(o.status, to)) throw new UserError(`An order that is "${o.status}" can't be moved to "${to}".`);
    if (rank(to) >= rank("confirmed") && to !== "cancelled" && !o.stock_reserved) {
      if (o.needs_quote) throw new UserError("Set the agreed total first: this order has items without a price.");
      reserveStock(db, o);
    }
    const t = now();
    db.prepare("UPDATE orders SET status = ?, updated_at = ?, confirmed_at = COALESCE(confirmed_at, CASE WHEN ? = 'confirmed' THEN ? END) WHERE id = ?").run(to, t, to, t, o.id);
    if (to === "cancelled") {
      releaseStock(db, o);
      if (o.payment_status === "paid" || Object.values(orderBalance(db, o).paid).some((v) => v > 0)) db.prepare("UPDATE orders SET payment_status = 'refund_due' WHERE id = ?").run(o.id);
    }
    orderMail(db, row(db, ref), to);
    event(db, o.id, actor, `status:${to}`, note);
    audit(db, actor, "status", "order", o.ref, { from: o.status, to, note });
    return getOrder(db, o.ref);
  });
}

/** Sets the agreed total (for orders with unpriced items, or a negotiated price). */
export function setAgreedTotal(db, ref, totals, { actor = "admin" } = {}) {
  const clean = {};
  for (const [cur, v] of Object.entries(totals || {})) {
    const c = String(cur).toUpperCase(); const n = Number(v);
    if (!["USD", "LRD"].includes(c) || !Number.isFinite(n) || n < 0 || n > 100_000_000) throw new UserError("The total must be an amount in USD or LRD.");
    clean[c] = money(n);
  }
  if (!Object.keys(clean).length) throw new UserError("Enter a total amount.");
  const o = row(db, ref);
  if (["delivered", "cancelled"].includes(o.status)) throw new UserError("This order is closed.");
  if (["paid", "refund_due", "refunded"].includes(o.payment_status) || db.prepare("SELECT 1 FROM order_payments WHERE order_id = ? LIMIT 1").get(o.id)) throw new UserError("Money has already been recorded for this order, so its total can't change.", 409, "paid");
  db.prepare("UPDATE orders SET totals_json = ?, needs_quote = 0, updated_at = ? WHERE id = ?").run(JSON.stringify(clean), now(), o.id);
  event(db, o.id, actor, "total_set", JSON.stringify(clean));
  audit(db, actor, "set_total", "order", o.ref, clean);
  return getOrder(db, o.ref);
}

/* ------------------------------ payments ------------------------------ */
const isConfirmed = (o) => rank(o.status) >= rank("confirmed") && o.status !== "cancelled";

/** Payment instructions for a confirmed order. Not available before REAP has confirmed stock, price and delivery. */
export function paymentOptions(db, ref) {
  const o = orderShape(row(db, ref));
  if (o.status === "cancelled") throw new UserError("This order was cancelled.");
  if (!isConfirmed(o)) return { ready: false, message: "REAP is still confirming availability, price and delivery for this order. Payment details are shared once it is confirmed." };
  if (o.needs_quote) return { ready: false, message: "REAP is still agreeing the final price for this order. Payment details are shared once it is set." };
  if (o.payment_status === "paid") return { ready: false, message: "This order is already paid. Thank you!" };
  const methods = getSettings(db).payment_methods.filter((m) => m.enabled).map((m) => ({
    id: m.id, label: m.label, type: m.type, instructions: m.instructions || "REAP will send you the payment details for this method. Please ask the REAP team.",
  }));
  return { ready: true, amount_due: o.totals, payment_status: o.payment_status, methods };
}

function methodOf(db, methodId) {
  const m = getSettings(db).payment_methods.find((x) => x.id === methodId && x.enabled);
  if (!m) throw new UserError("That payment method is not available.");
  return m;
}
function needConfirmed(o) {
  if (!isConfirmed(o)) throw new UserError("Payment can start once REAP has confirmed this order.");
  if (o.needs_quote) throw new UserError("The final price is still being agreed.");
  if (o.payment_status === "paid") throw new UserError("This order is already paid.");
}

export function choosePaymentMethod(db, ref, methodId, { actor = "customer" } = {}) {
  return tx(db, () => {
    const o = row(db, ref); needConfirmed(o);
    const m = methodOf(db, methodId);
    const status = m.type === "cash" ? "pay_on_delivery" : (o.payment_status === "pending_confirmation" ? "pending_confirmation" : "awaiting_payment");
    db.prepare("UPDATE orders SET payment_method = ?, payment_status = ?, updated_at = ? WHERE id = ?").run(m.id, status, now(), o.id);
    event(db, o.id, actor, "payment_method", m.label);
    return getOrder(db, o.ref);
  });
}

/** A customer says they paid. This does NOT mark the order paid: REAP must confirm it. */
export function submitPaymentReference(db, ref, { method_id, reference, amount }, { actor = "customer" } = {}) {
  const refText = clean(reference, 60, "Payment reference", { required: true, min: 3 });
  if (!/^[A-Za-z0-9 ._\-\/#]+$/.test(refText)) throw new UserError("The payment reference can only contain letters, numbers and . _ - / #");
  let amt = null;
  if (amount !== undefined && amount !== null && amount !== "") { amt = Number(amount); if (!Number.isFinite(amt) || amt <= 0 || amt > 100_000_000) throw new UserError("That amount doesn't look right."); amt = money(amt); }
  return tx(db, () => {
    const o = row(db, ref); needConfirmed(o);
    const m = methodOf(db, method_id || o.payment_method);
    if (m.type === "cash") throw new UserError("Cash is paid on delivery or pick-up, so there is no reference to send.");
    db.prepare("UPDATE orders SET payment_method = ?, payment_reference = ?, payment_amount = ?, payment_status = 'pending_confirmation', updated_at = ? WHERE id = ?").run(m.id, refText, amt, now(), o.id);
    event(db, o.id, actor, "payment_reference", `${m.label}: ${refText}${amt ? ` (${amt})` : ""}`);
    audit(db, actor, "payment_reference", "order", o.ref, { method: m.id });
    return getOrder(db, o.ref);
  });
}

export function confirmPayment(db, ref, { amount, note = "" } = {}, { actor = "admin" } = {}) {
  return tx(db, () => {
    const o = row(db, ref);
    if (o.status === "cancelled") throw new UserError("This order was cancelled.");
    if (o.payment_status === "paid") throw new UserError("This order is already marked paid.");
    let amt = o.payment_amount;
    if (amount !== undefined && amount !== null && amount !== "") { amt = Number(amount); if (!Number.isFinite(amt) || amt <= 0) throw new UserError("That amount doesn't look right."); amt = money(amt); }
    const t = now();
    db.prepare("UPDATE orders SET payment_status = 'paid', payment_amount = ?, payment_note = ?, paid_at = ?, updated_at = ? WHERE id = ?").run(amt, clean(note, 300, "Note"), t, t, o.id);
    settleOrder(db, o, actor, amount === undefined || amount === null || amount === "" ? null : amt);
    orderMail(db, row(db, ref), "paid");
    event(db, o.id, actor, "payment_confirmed", note);
    audit(db, actor, "payment_confirmed", "order", o.ref, { amount: amt });
    return getOrder(db, o.ref);
  });
}
export function rejectPayment(db, ref, reason, { actor = "admin" } = {}) {
  return tx(db, () => {
    const o = row(db, ref);
    if (o.payment_status !== "pending_confirmation") throw new UserError("There is no payment waiting to be checked on this order.");
    db.prepare("UPDATE orders SET payment_status = 'awaiting_payment', payment_note = ?, updated_at = ? WHERE id = ?").run(clean(reason, 300, "Reason", { required: true }), now(), o.id);
    event(db, o.id, actor, "payment_rejected", reason);
    audit(db, actor, "payment_rejected", "order", o.ref, { reason });
    return getOrder(db, o.ref);
  });
}
export function markRefunded(db, ref, { actor = "admin" } = {}) {
  return tx(db, () => {
  const o = row(db, ref);
  if (o.payment_status !== "refund_due") throw new UserError("No refund is due on this order.");
  db.prepare("UPDATE orders SET payment_status = 'refunded', updated_at = ? WHERE id = ?").run(now(), o.id);
  refundOrder(db, o, actor);
  event(db, o.id, actor, "refunded", ""); audit(db, actor, "refunded", "order", o.ref, {});
  return getOrder(db, o.ref);
  });
}

/* ------------------------------ lists & reports ------------------------------ */
export function listOrders(db, { status = "", payment_status = "", q = "", limit = 50, offset = 0 } = {}) {
  const where = []; const args = [];
  if (status) { where.push("status = ?"); args.push(status); }
  if (payment_status) { where.push("payment_status = ?"); args.push(payment_status); }
  if (q) { const like = `%${String(q).slice(0, 40)}%`; where.push("(ref LIKE ? OR customer_name LIKE ? OR phone LIKE ?)"); args.push(like, like, like); }
  const sql = `SELECT * FROM orders ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC LIMIT ? OFFSET ?`;
  return db.prepare(sql).all(...args, Math.min(Number(limit) || 50, 200), Math.max(Number(offset) || 0, 0)).map((r) => orderShape(r));
}

export function overview(db) {
  const c = (sql, ...a) => db.prepare(sql).get(...a).n;
  const byStatus = Object.fromEntries(db.prepare("SELECT status, COUNT(*) AS n FROM orders GROUP BY status").all().map((r) => [r.status, r.n]));
  return {
    products_active: c("SELECT COUNT(*) AS n FROM products WHERE archived_at IS NULL"),
    products_visible: c("SELECT COUNT(*) AS n FROM products WHERE archived_at IS NULL AND visible = 1"),
    orders_by_status: byStatus,
    orders_new: byStatus.received || 0,
    payments_to_check: c("SELECT COUNT(*) AS n FROM orders WHERE payment_status = 'pending_confirmation'"),
    refunds_due: c("SELECT COUNT(*) AS n FROM orders WHERE payment_status = 'refund_due'"),
    enquiries_new: c("SELECT COUNT(*) AS n FROM enquiries WHERE status = 'new'"),
    low_stock: c("SELECT COUNT(*) AS n FROM products WHERE archived_at IS NULL AND stock_qty IS NOT NULL AND stock_qty <= 5"),
  };
}

export function salesSummary(db, days = 30) {
  const since = new Date(Date.now() - Math.min(Math.max(Number(days) || 30, 1), 365) * 86400_000).toISOString();
  const paid = db.prepare("SELECT totals_json, payment_amount FROM orders WHERE payment_status = 'paid' AND paid_at >= ?").all(since);
  const revenue = {};
  for (const r of paid) for (const [cur, v] of Object.entries(JSON.parse(r.totals_json))) revenue[cur] = money((revenue[cur] || 0) + v);
  const orders = db.prepare("SELECT COUNT(*) AS n FROM orders WHERE created_at >= ?").get(since).n;
  const delivered = db.prepare("SELECT COUNT(*) AS n FROM orders WHERE status = 'delivered' AND updated_at >= ?").get(since).n;
  const items = {};
  for (const r of db.prepare("SELECT items_json FROM orders WHERE created_at >= ? AND status != 'cancelled'").all(since)) {
    for (const it of JSON.parse(r.items_json)) items[it.name] = (items[it.name] || 0) + it.quantity;
  }
  const top = Object.entries(items).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, quantity]) => ({ name, quantity }));
  return { days: Number(days) || 30, orders_placed: orders, orders_delivered: delivered, paid_orders: paid.length, revenue_paid: revenue, top_products: top };
}
