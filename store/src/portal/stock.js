import { UserError } from "../errors.js";
import { nextCode, notify } from "./db.js";

export const SIGN = { receive: 1, return: 1, adjust_up: 1, sale_return: 1, issue: -1, damage: -1, adjust_down: -1, sale: -1 };
export const SIGNED = `(CASE WHEN kind IN ('receive','return','adjust_up','sale_return') THEN qty ELSE -qty END)`;
const r3 = (n) => Math.round(n * 1000) / 1000;

export function balance(db, itemId) { return r3(db.prepare(`SELECT COALESCE(SUM(${SIGNED}), 0) AS n FROM p_stock_moves WHERE item_id = ?`).get(itemId).n); }

/** Writes one movement. The balance can never go below zero. Call inside a transaction. */
export function postMove(db, move, userId) {
  const item = db.prepare("SELECT * FROM p_items WHERE id = ?").get(move.item_id);
  if (!item || item.archived_at) throw new UserError("That stock item was not found.");
  const delta = SIGN[move.kind] * move.qty, before = balance(db, item.id);
  if (r3(before + delta) < 0) throw new UserError(`Only ${before} ${item.unit} of ${item.name} in stock.`, 409, "stock");
  const t = new Date().toISOString();
  const v = { status: "posted", ...move, code: nextCode(db, "STK"), created_by: userId, updated_by: userId, created_at: t, updated_at: t };
  const k = Object.keys(v).filter((x) => v[x] !== undefined);
  const id = Number(db.prepare(`INSERT INTO p_stock_moves (${k.map((x) => `"${x}"`).join(",")}) VALUES (${k.map(() => "?").join(",")})`).run(...k.map((x) => v[x])).lastInsertRowid);
  syncProduct(db, item);
  const after = balance(db, item.id);
  if (item.min_level !== null && after < item.min_level && before >= item.min_level) notify(db, { roles: ["store", "farm_manager"], text: `${item.name} is low: ${after} ${item.unit} left.`, link: `items/${item.id}` });
  return id;
}

/** A linked website product always shows the store's balance. */
export function syncProduct(db, item) {
  if (!item.product_id) return;
  const n = Math.max(0, Math.floor(balance(db, item.id)));
  const p = db.prepare("SELECT stock_qty, availability FROM products WHERE id = ?").get(item.product_id); if (!p) return;
  const a = n === 0 && ["available", "seasonal", "preorder"].includes(p.availability) ? "out_of_stock" : n > 0 && p.availability === "out_of_stock" ? "available" : p.availability;
  if (n !== p.stock_qty || a !== p.availability) db.prepare("UPDATE products SET stock_qty = ?, availability = ?, updated_at = ? WHERE id = ?").run(n, a, new Date().toISOString(), item.product_id);
}
const linked = (db, productId) => db.prepare("SELECT * FROM p_items WHERE product_id = ? AND archived_at IS NULL").get(productId);

/** An order took (or gave back) stock of a product: record it in the store's ledger too. */
export function recordSale(db, productId, qty, ref, back = false) {
  const item = linked(db, productId); if (!item) return;
  postMove(db, { item_id: item.id, kind: back ? "sale_return" : "sale", qty, date: new Date().toISOString().slice(0, 10), purpose: "sale", notes: `Order ${ref}` }, null);
}
/** Someone typed a new stock number on the product itself: post the difference as a count correction. */
export function recordManualCount(db, productId, newQty) {
  const item = linked(db, productId); if (!item || newQty === null || newQty === undefined) return;
  const diff = r3(newQty - Math.floor(balance(db, item.id))); if (!diff) return;
  postMove(db, { item_id: item.id, kind: diff > 0 ? "adjust_up" : "adjust_down", qty: Math.abs(diff), date: new Date().toISOString().slice(0, 10), notes: "Stock number changed on the product" }, null);
}

/** What is left of each batch with an expiry date, assuming the earliest expiry is used first. */
export function expiring(db) {
  const today = new Date().toISOString().slice(0, 10), out = [];
  for (const it of db.prepare("SELECT * FROM p_items WHERE archived_at IS NULL").all()) {
    const lots = db.prepare("SELECT batch, expiry, location, SUM(qty) AS qty FROM p_stock_moves WHERE item_id = ? AND kind = 'receive' AND expiry IS NOT NULL AND expiry != '' GROUP BY batch, expiry, location HAVING SUM(qty) > 0 ORDER BY expiry DESC").all(it.id);
    if (!lots.length) continue;
    let left = balance(db, it.id); const limit = new Date(Date.now() + (it.expiry_days ?? 30) * 86400_000).toISOString().slice(0, 10);
    for (const l of lots) { const q = Math.min(left, l.qty); left = r3(left - q); if (q > 0 && l.expiry <= limit) out.push({ item_id: it.id, item: it.name, unit: it.unit, batch: l.batch || "", location: l.location || "", expiry: l.expiry, qty: r3(q), expired: l.expiry < today }); }
  }
  return out.sort((a, b) => a.expiry.localeCompare(b.expiry));
}
