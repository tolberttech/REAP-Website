import { now, audit, tx } from "./db.js";
import { UserError, notFound } from "./errors.js";
import { recordManualCount } from "./portal/stock.js";
import { UPLOAD_PATH_RE, uploadExists, deleteUpload } from "./images.js";

export const AVAILABILITY = ["available", "seasonal", "preorder", "coming_soon", "out_of_stock"];
export const ORDERABLE = ["available", "seasonal", "preorder"];
export const CURRENCIES = ["USD", "LRD"];

const slugify = (s) => String(s).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "product";

function uniqueSlug(db, name, exceptId = 0) {
  const base = slugify(name); let slug = base, n = 2;
  while (db.prepare("SELECT id FROM products WHERE slug = ? AND id != ?").get(slug, exceptId)) slug = `${base}-${n++}`;
  return slug;
}

const str = (v, max, label, { required = false, min = 0 } = {}) => {
  if (v === undefined || v === null) v = "";
  if (typeof v !== "string") throw new UserError(`${label} must be text.`);
  v = v.trim().replace(/\s+/g, " ");
  if (required && v.length < Math.max(min, 1)) throw new UserError(`${label} is required.`);
  if (v.length > max) throw new UserError(`${label} must be ${max} characters or fewer.`);
  return v;
};
const multiline = (v, max, label) => {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") throw new UserError(`${label} must be text.`);
  v = v.trim();
  if (v.length > max) throw new UserError(`${label} must be ${max} characters or fewer.`);
  return v;
};

/** Validates a full or partial product. `partial` skips required fields. */
export function validateProduct(input, { partial = false, dataDir } = {}) {
  const out = {}; const has = (k) => input[k] !== undefined;
  if (!partial || has("name")) out.name = str(input.name, 80, "Name", { required: true, min: 2 });
  if (!partial || has("category")) out.category = str(input.category ?? "other", 30, "Category").toLowerCase() || "other";
  if (!partial || has("unit")) out.unit = str(input.unit ?? "each", 20, "Unit", { required: true });
  if (has("price")) {
    if (input.price === null || input.price === "") out.price = null;
    else { const p = Number(input.price); if (!Number.isFinite(p) || p < 0 || p > 10_000_000) throw new UserError("Price must be a number from 0 up."); out.price = Math.round(p * 100) / 100; }
  } else if (!partial) out.price = null;
  if (!partial || has("currency")) { const c = String(input.currency ?? "USD").toUpperCase(); if (!CURRENCIES.includes(c)) throw new UserError("Currency must be USD or LRD."); out.currency = c; }
  if (!partial || has("description")) out.description = multiline(input.description, 1000, "Description");
  if (!partial || has("availability")) { const a = input.availability ?? "available"; if (!AVAILABILITY.includes(a)) throw new UserError(`Availability must be one of: ${AVAILABILITY.join(", ")}.`); out.availability = a; }
  if (has("stock_qty")) {
    if (input.stock_qty === null || input.stock_qty === "") out.stock_qty = null;
    else { const q = Number(input.stock_qty); if (!Number.isInteger(q) || q < 0 || q > 1_000_000) throw new UserError("Stock must be a whole number from 0 up, or empty."); out.stock_qty = q; }
  } else if (!partial) out.stock_qty = null;
  if (has("visible")) out.visible = input.visible ? 1 : 0; else if (!partial) out.visible = 1;
  if (has("featured")) out.featured = input.featured ? 1 : 0; else if (!partial) out.featured = 0;
  if (has("sort_order")) { const s = Number(input.sort_order); if (!Number.isInteger(s) || s < -9999 || s > 9999) throw new UserError("Sort order must be a whole number."); out.sort_order = s; }
  if (has("image")) {
    if (input.image === null || input.image === "") out.image = null;
    else {
      if (!UPLOAD_PATH_RE.test(input.image) || (dataDir && !uploadExists(dataDir, input.image))) throw new UserError("That photo was not found. Upload it again.");
      out.image = input.image;
    }
  } else if (!partial) out.image = null;
  return out;
}

export const productShape = (r) => r && ({
  id: r.id, slug: r.slug, name: r.name, category: r.category, unit: r.unit, price: r.price, currency: r.currency,
  description: r.description, availability: r.availability, stock_qty: r.stock_qty, image: r.image,
  visible: !!r.visible, featured: !!r.featured, sort_order: r.sort_order, archived: !!r.archived_at, created_at: r.created_at, updated_at: r.updated_at,
});

/** Customer-facing view: no exact stock counts. */
export const publicProduct = (r) => ({
  id: r.id, slug: r.slug, name: r.name, category: r.category, unit: r.unit, price: r.price, currency: r.currency,
  description: r.description, availability: (r.stock_qty === 0 ? "out_of_stock" : r.availability), image: r.image, featured: !!r.featured,
});

export function listPublic(db) {
  return db.prepare("SELECT * FROM products WHERE archived_at IS NULL AND visible = 1 ORDER BY featured DESC, sort_order ASC, id ASC").all().map(publicProduct);
}

export function listAdmin(db, { q = "", archived = false, availability = "", limit = 200 } = {}) {
  const where = [archived ? "archived_at IS NOT NULL" : "archived_at IS NULL"]; const args = [];
  if (q) { where.push("(name LIKE ? OR category LIKE ? OR description LIKE ?)"); const like = `%${String(q).slice(0, 60)}%`; args.push(like, like, like); }
  if (availability) { where.push("availability = ?"); args.push(availability); }
  return db.prepare(`SELECT * FROM products WHERE ${where.join(" AND ")} ORDER BY sort_order ASC, id ASC LIMIT ?`).all(...args, Math.min(limit, 500)).map(productShape);
}

export function getProduct(db, id) {
  const r = db.prepare("SELECT * FROM products WHERE id = ?").get(Number(id));
  if (!r) throw notFound("Product not found.");
  return productShape(r);
}

export function createProduct(db, dataDir, input, actor = "admin") {
  const v = validateProduct(input, { dataDir });
  const t = now();
  const maxSort = db.prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM products").get().m;
  const res = db.prepare(`INSERT INTO products (name, slug, category, unit, price, currency, description, availability, stock_qty, image, visible, featured, sort_order, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(v.name, uniqueSlug(db, v.name), v.category, v.unit, v.price, v.currency, v.description, v.availability, v.stock_qty, v.image, v.visible, v.featured, v.sort_order ?? maxSort + 1, t, t);
  const id = Number(res.lastInsertRowid);
  audit(db, actor, "create", "product", id, { name: v.name });
  return getProduct(db, id);
}

export function updateProduct(db, dataDir, id, input, actor = "admin") {
  const before = getProduct(db, id);
  const v = validateProduct(input, { partial: true, dataDir });
  if (!Object.keys(v).length) throw new UserError("Nothing to change.");
  if (v.stock_qty === 0 && v.availability === undefined && before.availability !== "coming_soon") v.availability = "out_of_stock";
  const sets = Object.keys(v).map((k) => `${k} = ?`);
  const vals = Object.values(v);
  if (v.name && v.name !== before.name) { sets.push("slug = ?"); vals.push(uniqueSlug(db, v.name, before.id)); }
  sets.push("updated_at = ?"); vals.push(now());
  tx(db, () => { db.prepare(`UPDATE products SET ${sets.join(", ")} WHERE id = ?`).run(...vals, before.id); if (v.stock_qty !== undefined && v.stock_qty !== before.stock_qty) recordManualCount(db, before.id, v.stock_qty); });
  if (v.image !== undefined && before.image && before.image !== v.image) deleteUpload(dataDir, before.image);
  const after = getProduct(db, id);
  const diff = {}; for (const k of Object.keys(v)) if (before[k] !== after[k]) diff[k] = [before[k], after[k]];
  audit(db, actor, "update", "product", id, diff);
  return after;
}

export function archiveProduct(db, id, actor = "admin") {
  const p = getProduct(db, id);
  if (p.archived) throw new UserError("That product is already removed.");
  db.prepare("UPDATE products SET archived_at = ?, updated_at = ? WHERE id = ?").run(now(), now(), p.id);
  audit(db, actor, "archive", "product", id, { name: p.name });
  return getProduct(db, id);
}
export function restoreProduct(db, id, actor = "admin") {
  const p = getProduct(db, id);
  if (!p.archived) throw new UserError("That product is not removed.");
  db.prepare("UPDATE products SET archived_at = NULL, updated_at = ? WHERE id = ?").run(now(), p.id);
  audit(db, actor, "restore", "product", id, { name: p.name });
  return getProduct(db, id);
}
export function destroyProduct(db, dataDir, id, actor = "admin") {
  const p = getProduct(db, id);
  if (!p.archived) throw new UserError("Remove the product first, then you can delete it forever.");
  db.prepare("DELETE FROM products WHERE id = ?").run(p.id);
  if (p.image) deleteUpload(dataDir, p.image);
  audit(db, actor, "delete_forever", "product", id, { name: p.name });
  return { deleted: true };
}

/** Moves stock by `delta` (negative to take). Returns false if it would go below zero. Call inside a transaction. */
export function adjustStock(db, id, delta) {
  const r = db.prepare("SELECT stock_qty, availability FROM products WHERE id = ?").get(id);
  if (!r || r.stock_qty === null) return true;
  const next = r.stock_qty + delta;
  if (next < 0) return false;
  const avail = next === 0 && ["available", "seasonal", "preorder"].includes(r.availability) ? "out_of_stock" : (r.stock_qty === 0 && next > 0 && r.availability === "out_of_stock" ? "available" : r.availability);
  db.prepare("UPDATE products SET stock_qty = ?, availability = ?, updated_at = ? WHERE id = ?").run(next, avail, now(), id);
  return true;
}
export { tx };
