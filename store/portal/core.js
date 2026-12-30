"use strict";
/* REAP Staff Portal: helpers, connection, offline outbox. Plain JavaScript, no build step.
   Text from the server is always inserted as text, never as HTML. */
const $app = document.getElementById("app");
const S = { me: null, cols: {}, opts: {}, online: navigator.onLine };

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v; else if (k === "text") el.textContent = v; else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (["value", "checked", "disabled", "selected", "hidden", "multiple"].includes(k)) el[k] = v; else el.setAttribute(k, v === true ? "" : v);
  }
  const add = (x) => { if (x === null || x === undefined || x === false || x === "") return; if (Array.isArray(x)) x.forEach(add); else el.append(x instanceof Node ? x : String(x)); }; kids.forEach(add); return el;
}
const svg = (tag, props, ...kids) => { const el = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const [k, v] of Object.entries(props || {})) el.setAttribute(k, v); kids.forEach((x) => el.append(x)); return el; };
const ICONS = { home: "M3 11l9-8 9 8M5 10v10h14V10", leaf: "M12 21V9M12 13c-4 0-6-3-6-6 4 0 6 2 6 6zM12 11c0-3 2-5 6-5 0 3-2 5-6 5z", box: "M3 7l9-4 9 4-9 4-9-4zM3 7v10l9 4 9-4V7M12 11v10", cart: "M6 6h15l-2 9H8zM6 6L5 3H2M9 20h.01M18 20h.01", people: "M9 11a3 3 0 100-6 3 3 0 000 6zM3 20c0-4 3-6 6-6s6 2 6 6M16 6a3 3 0 010 5M17 14c3 .5 4 3 4 6", coin: "M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v10M15 9.500c0-1-1.300-1.800-3-1.800s-3 .8-3 1.900 1.300 1.700 3 2.200 3 1.100 3 2.200-1.300 2-3 2-3-.8-3-1.900", badge: "M5 4h14v16H5zM12 12a2 2 0 100-4 2 2 0 000 4zM8.500 17c0-2 1.500-3 3.500-3s3.500 1 3.500 3", page: "M5 3h10l4 4v14H5zM14 3v5h5M8 13h8M8 17h5", gear: "M4 7h10M18 7h2M4 17h2M10 17h10M16 9.500a2.500 2.500 0 100-5 2.500 2.500 0 000 5zM8 19.500a2.500 2.500 0 100-5 2.500 2.500 0 000 5z", check: "M4 12l5 5L20 6", bell: "M6 16V11a6 6 0 1112 0v5l2 2H4zM10 21h4", menu: "M3 6h18M3 12h18M3 18h18", search: "M11 18a7 7 0 100-14 7 7 0 000 14zM20 20l-4-4", chart: "M4 20V4M4 20h16M8 16v-4M12 16V8M16 16v-6", lock: "M6 11h12v9H6zM8 11V8a4 4 0 018 0v3", plus: "M12 5v14M5 12h14", sync: "M4 12a8 8 0 0114-5l2 2M20 12a8 8 0 01-14 5l-2-2M20 4v5h-5M4 20v-5h5" };
const icon = (n) => { const s = svg("svg", { class: "icon", viewBox: "0 0 24 24", "aria-hidden": "true" }); s.append(svg("path", { d: ICONS[n] || ICONS.page })); return s; };
const clear = (el) => { el.replaceChildren(); return el; };
function toast(text, err) { const t = h("div", { class: `toast${err ? " err" : ""}`, role: "status", text }); document.getElementById("toasts").append(t); setTimeout(() => t.remove(), err ? 6500 : 3200); }
const btn = (text, onclick, cls = "", extra = {}) => h("button", { class: `btn ${cls}`, type: "button", onclick, ...extra }, text);
/** Runs a button's work once, disables it meanwhile, and shows any error. */
const busy = (b, fn) => async () => { if (b.disabled) return; b.disabled = true; try { await fn(); } catch (e) { if (e.status !== 401) toast(e.message, true); } finally { b.disabled = false; } };
const work = (text, fn, cls = "") => { const b = btn(text, null, cls); b.addEventListener("click", busy(b, fn)); return b; };

/* ---------- formatting ---------- */
const fmtDate = (d) => { if (!d) return ""; const x = new Date(d.length === 10 ? `${d}T12:00:00` : d); return Number.isNaN(+x) ? d : x.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }); };
const fmtWhen = (d) => `${fmtDate(d)}, ${new Date(d).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
const fmtNum = (n) => (typeof n === "number" ? n.toLocaleString("en-US", { maximumFractionDigits: 2 }) : n ?? "");
const money = (t) => { const e = Object.entries(t || {}); return e.length ? e.map(([c, v]) => `${c} ${Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`).join(" + ") : "–"; };
const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const person = (a) => String(a || "").replace(/ \(#\d+\)$/, "");

/* ---------- small storage on this phone ---------- */
const store = { get(k, d = null) { try { return JSON.parse(localStorage.getItem(`reap.${k}`)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(`reap.${k}`, JSON.stringify(v)); return true; } catch { return false; } }, del(k) { try { localStorage.removeItem(`reap.${k}`); } catch { /* private mode */ } }, wipe() { try { Object.keys(localStorage).filter((k) => k.startsWith("reap.") && !k.startsWith("reap.box.")).forEach((k) => localStorage.removeItem(k)); } catch { /* private mode */ } } };

/* ---------- server ---------- */
class NetError extends Error {}
async function api(method, url, body, { raw = false, type } = {}) {
  let res; const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), body instanceof FormData ? 180000 : 30000);
  try { res = await fetch(`/portal/api${url}`, { method, credentials: "same-origin", signal: ctl.signal, headers: { "X-Reap-Portal": "1", ...(body !== undefined && !(body instanceof FormData) ? { "Content-Type": type || "application/json" } : {}) }, body: body === undefined ? undefined : body instanceof FormData || type ? body : JSON.stringify(body) }); }
  catch { setOnline(false); throw new NetError("No connection. Check your internet and try again."); } finally { clearTimeout(timer); }
  if ([502, 503, 504].includes(res.status)) throw new NetError("The server is not answering. Try again in a moment.");
  setOnline(true); if (raw && res.ok) return res;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || "Something went wrong. Please try again."); e.status = res.status; e.code = data.code; if (res.status === 401 && S.me && !url.startsWith("/login")) { S.me = null; toast("Please sign in again.", true); showLogin(); } throw e; }
  return data;
}
const GET = (u) => api("GET", u), POST = (u, b = {}) => api("POST", u, b), PATCH = (u, b) => api("PATCH", u, b), PUT = (u, b) => api("PUT", u, b);
const qs = (o) => { const p = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== "" && v !== null && v !== undefined)); return p.size ? `?${p}` : ""; };
async function download(url) {
  const res = await api("GET", url, undefined, { raw: true }), name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") || "")?.[1] || "REAP-file", a = h("a", { href: URL.createObjectURL(await res.blob()), download: name });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
/** Lists for drop-downs. Those needed for field forms are remembered for use without internet. */
async function options(id, fresh = false) {
  if (S.opts[id] && !fresh) return S.opts[id];
  try { S.opts[id] = (await GET(`/options/${id}`)).options; if (offlineRefs().includes(id)) store.set(`opt.${id}`, S.opts[id]); }
  catch (e) { const saved = e instanceof NetError && store.get(`opt.${id}`); if (!saved) throw e; return saved; }
  return S.opts[id];
}
const forgetOptions = () => { S.opts = {}; };
const offlineCols = () => Object.values(S.cols).filter((c) => c.offline && c.can.create);
const offlineRefs = () => [...new Set(offlineCols().flatMap((c) => c.fields.flatMap((f) => (f.type === "ref" ? [f.to] : f.type === "user" ? ["users"] : []))))];
async function prepareOffline() { if (!offlineCols().length) return; for (const id of offlineRefs()) try { await options(id, true); } catch { /* next time */ } }

/* ---------- offline outbox: field forms wait here until there is a connection ---------- */
const boxKey = () => `box.${S.me.user.id}`;
const outbox = () => (S.me ? store.get(boxKey(), []) : []);
function queue(entry) { const q = outbox(); q.push({ at: new Date().toISOString(), ...entry }); if (!store.set(boxKey(), q)) throw new Error("This phone has no space left to save the record. Write it on paper for now."); netBadge(); }
let sending = false;
async function flush() {
  if (sending || !S.me || !outbox().length) return; sending = true; let sent = 0;
  try {
    for (const e of outbox()) {
      if (e.error) continue;
      try { await POST(e.url, e.body); } catch (x) { if (x.code === "conflict" && e.url.endsWith("/do/finish")) { /* it had already arrived */ } else { if (x instanceof NetError || [401, 429].includes(x.status) || x.status >= 500) break; store.set(boxKey(), outbox().map((y) => (y.id === e.id ? { ...y, error: x.message } : y))); continue; } }
      store.set(boxKey(), outbox().filter((y) => y.id !== e.id)); sent++;
    }
  } finally { sending = false; netBadge(); }
  if (sent) { toast(`${sent} saved ${sent === 1 ? "record" : "records"} sent.`); if (location.hash === "#/sync" || location.hash === "#/home") route(); }
}
function setOnline(v) { const was = S.online; S.online = v; if (was !== v) { netBadge(); if (v) setTimeout(flush, 300); } }
function netBadge() { const el = document.getElementById("net"); if (!el) return; const n = outbox().length, bad = outbox().filter((e) => e.error).length; el.hidden = S.online && !n; el.textContent = bad ? `${bad} need attention` : !S.online ? (n ? `Offline · ${n} waiting` : "Offline") : `${n} waiting to send`; }
addEventListener("online", () => { S.online = true; netBadge(); flush(); }); addEventListener("offline", () => { S.online = false; netBadge(); }); setInterval(flush, 60000);
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`);

/* ---------- dialogs ---------- */
function dialog(title, body, foot = [], { mini = false, guard = null } = {}) {
  const close = () => { d.close(); d.remove(); }, ask = () => { if (!guard || guard()) close(); };
  const d = h("dialog", { class: mini ? "mini" : "", "aria-label": title }, h("div", { class: "dh" }, h("h2", { text: title }), h("button", { class: "iconbtn", type: "button", "aria-label": "Close", onclick: ask }, "✕")), h("div", { class: "db" }, body), foot.length ? h("div", { class: "df" }, foot) : null);
  d.addEventListener("cancel", (e) => { e.preventDefault(); ask(); }); document.body.append(d); d.showModal(); return { d, close };
}
const confirmBox = (title, text, yes = "Yes", danger = false) => new Promise((done) => { const x = dialog(title, h("p", { text }), [btn("Cancel", () => { x.close(); done(false); }, "ghost"), btn(yes, () => { x.close(); done(true); }, danger ? "danger" : "")], { mini: true }); x.d.addEventListener("close", () => done(false)); });

/* ---------- form fields ---------- */
/** Fields that only matter for some choices stay hidden until then. */
const recv = (v) => v.kind === "receive", issue = (v) => v.kind === "issue", moved = ["birth", "death", "purchase", "sale", "transfer_in", "transfer_out"];
const SHOW = {
  stock_moves: { unit_cost: recv, currency: recv, supplier_id: recv, batch: (v) => recv(v) || v.kind === "damage", expiry: recv, purpose: issue, cycle_id: (v) => issue(v) && v.purpose === "field", group_id: (v) => issue(v) && v.purpose === "livestock", batch_id: (v) => issue(v) && v.purpose === "fish", project_id: (v) => issue(v) && v.purpose === "project", department_id: (v) => issue(v) && ["department", "kitchen"].includes(v.purpose), received_by: (v) => recv(v) || issue(v) || v.kind === "return" },
  livestock_events: { count: (v) => moved.includes(v.kind) || ["vaccination", "treatment", "breeding"].includes(v.kind), qty: (v) => ["feed", "water", "weight", "eggs", "milk", "treatment"].includes(v.kind), unit: (v) => ["feed", "water", "weight", "eggs", "milk", "treatment"].includes(v.kind), product_used: (v) => ["feed", "vaccination", "treatment"].includes(v.kind), next_due: (v) => ["vaccination", "treatment", "vet_visit", "cleaning", "breeding"].includes(v.kind), cost: (v) => v.kind && !["birth", "death", "water", "weight"].includes(v.kind), currency: (v) => !!v.cost },
  fish_events: { count: (v) => ["mortality", "harvest", "sale", "transfer", "loss", "sampling"].includes(v.kind), qty: (v) => ["feed", "harvest", "sale", "sampling"].includes(v.kind), avg_weight: (v) => ["sampling", "harvest"].includes(v.kind), temperature: (v) => v.kind === "water_quality", ph: (v) => v.kind === "water_quality", oxygen: (v) => v.kind === "water_quality" },
  field_activities: { input_used: (v) => ["planting", "fertilizer", "pesticide", "other"].includes(v.kind), input_qty: (v) => !!v.input_used, input_unit: (v) => !!v.input_used, currency: (v) => !!v.cost },
  transactions: { account_id: (v) => v.kind !== "transfer", to_cost_centre_id: (v) => v.kind === "transfer" },
  posts: { event_date: (v) => v.kind === "event", event_place: (v) => v.kind === "event", consent_ok: (v) => v.shows_people },
  beneficiaries: { consent_date: (v) => v.consent === "given", photo_consent: (v) => v.consent === "given" },
};
async function buildForm(colId, fields, values = {}, { onchange } = {}) {
  const root = h("div", { class: "form" }), get = {}, box = {}, show = SHOW[colId] || {};
  const need = [...new Set(fields.filter((f) => !f.system).flatMap((f) => (f.type === "ref" ? [f.to] : f.type === "user" ? ["users"] : f.type === "product" ? ["products"] : f.type === "lines" && !f.receive ? ["items"] : [])))], lists = {};
  await Promise.all(need.map(async (id) => { try { lists[id] = await options(id); } catch (e) { if (e instanceof NetError) lists[id] = []; else if (e.status === 403) lists[id] = []; else throw e; } }));
  const read = () => Object.fromEntries(Object.entries(get).map(([k, g]) => [k, g()]));
  const refresh = () => { const v = read(); for (const [k, fn] of Object.entries(show)) if (box[k]) box[k].hidden = !fn(v); onchange?.(v); };
  for (const f of fields) {
    if (f.system) continue; const id = `f-${newId().slice(0, 8)}`; let v = values[f.name];
    if (v === undefined || v === null) v = values._new === false ? "" : f.default === "today" ? localDay() : f.default === "me" ? S.me.user.id : f.default ?? "";
    let input, wide = ["long", "lines", "image"].includes(f.type);
    if (f.type === "bool") { input = h("input", { type: "checkbox", id, checked: v === true || v === 1 }); get[f.name] = () => input.checked; box[f.name] = h("label", { class: "checkrow full", for: id }, input, h("span", {}, f.label, f.hint && h("span", { class: "hint", text: f.hint }))); input.addEventListener("change", refresh); root.append(box[f.name]); continue; }
    if (f.type === "long") input = h("textarea", { id, maxlength: f.max || 4000, rows: f.max > 5000 ? 12 : 4, value: v });
    else if (["select", "ref", "user", "product"].includes(f.type)) {
      const o = f.type === "select" ? f.options.filter((x) => !x[2] || x[0] === v).map((x) => ({ id: x[0], label: x[1] })) : (lists[f.type === "ref" ? f.to : f.type === "user" ? "users" : "products"] || []).slice();
      if (v !== "" && !o.some((x) => String(x.id) === String(v))) o.unshift({ id: v, label: values._labels?.[f.name] || "Current choice" });
      input = h("select", { id }, h("option", { value: "", text: o.length ? (f.required ? "Choose…" : "None") : "Nothing to choose from yet" }), o.map((x) => h("option", { value: x.id, text: x.label, selected: String(x.id) === String(v) })));
      if (v === "" && f.required && o.length === 1 && f.type === "ref") input.value = o[0].id;
      if (o.length > 25) { const all = [...input.options], find = h("input", { type: "search", placeholder: `Find ${f.label.toLowerCase()}`, "aria-label": `Find ${f.label.toLowerCase()}`, oninput: () => { const t = find.value.toLowerCase(), keep = input.value; input.replaceChildren(...all.filter((x) => !x.value || x.value === keep || x.text.toLowerCase().includes(t))); input.value = keep; if (t && !keep && input.options.length === 2) { input.selectedIndex = 1; refresh(); } } }); input._find = find; }
    } else if (f.type === "lines") { const l = lineEditor(f, Array.isArray(v) ? v : [], lists.items || []); input = l.el; get[f.name] = l.read; }
    else if (f.type === "image") { const p = imagePicker(v || null); input = p.el; get[f.name] = p.read; }
    else input = h("input", { id, type: f.type === "date" ? "date" : f.type === "text" && f.name === "email" ? "email" : "text", inputmode: f.type === "int" ? "numeric" : f.type === "num" ? "decimal" : f.name === "phone" ? "tel" : null, maxlength: f.type === "text" ? f.max || 160 : null, value: v, autocomplete: "off", placeholder: f.type === "order" ? "OR-2027-0001" : null });
    get[f.name] ||= () => input.value; input.addEventListener("input", refresh); input.addEventListener("change", refresh);
    box[f.name] = h("div", { class: `field${wide ? " full" : ""}` }, h(f.type === "lines" || f.type === "image" ? "span" : "label", { class: "lab", for: f.type === "lines" || f.type === "image" ? null : id }, f.label, f.required && h("span", { class: "req", text: " *", "aria-hidden": "true" })), input._find, input, f.hint && h("span", { class: "hint", text: f.hint })); root.append(box[f.name]);
  }
  refresh();
  return { el: root, read, /** Hidden fields are sent empty, so an old choice can't linger. */ values: () => { const v = read(); for (const k of Object.keys(box)) if (box[k].hidden) v[k] = typeof v[k] === "boolean" ? false : null; return v; }, missing: () => { for (const f of fields) { if (!f.required || f.system || box[f.name].hidden) continue; const v = get[f.name](); if (v === "" || v === null || (Array.isArray(v) && !v.length)) { box[f.name].querySelector("input,select,textarea,button")?.focus(); return `${f.label} is required.`; } } return null; } };
}
function lineEditor(f, start, items) {
  const el = h("div"), rows = [];
  if (f.receive) { for (const [i, l] of start.entries()) { const left = Math.round((l.qty - l.received) * 100) / 100; if (left <= 0) continue; const q = h("input", { inputmode: "decimal", value: left }), b = h("input", { maxlength: 60 }), e = h("input", { type: "date" }); rows.push(() => ({ line: i, qty: q.value || 0, batch: b.value, expiry: e.value })); el.append(h("div", { class: "line recv" }, h("div", {}, h("b", { text: l.what }), h("div", { class: "small muted", text: `${left} ${l.unit} still to come` })), h("label", {}, "Arrived", q), h("label", {}, "Batch", b), h("label", {}, "Expiry", e))); } return { el, read: () => rows.map((r) => r()) }; }
  const list = h("div"), add = (l = {}) => {
    const s = h("select", {}, h("option", { value: "", text: "Something else…" }), items.map((x) => h("option", { value: x.id, text: x.label, selected: x.id === l.item_id }))), w = h("input", { maxlength: 160, value: l.item_id ? "" : l.what || "", placeholder: "What to buy" }), q = h("input", { inputmode: "decimal", value: l.qty ?? "" }), u = h("input", { maxlength: 30, value: l.unit || "" }), c = h("input", { inputmode: "decimal", value: l.unit_cost || "" });
    const sync = () => { w.hidden = !!s.value; const it = items.find((x) => String(x.id) === s.value); if (it) u.value = it.unit; u.disabled = !!it; }; s.addEventListener("change", sync);
    const read = () => ({ item_id: s.value ? Number(s.value) : null, what: w.value, qty: q.value, unit: u.value, unit_cost: c.value }), row = h("div", { class: "line" }, h("div", {}, h("label", {}, "Item", s), w), h("label", {}, "Quantity", q), h("label", {}, "Unit", u), h("label", {}, "Unit price", c), h("button", { class: "iconbtn", type: "button", "aria-label": "Remove line", onclick: () => { row.remove(); rows.splice(rows.indexOf(read), 1); el.dispatchEvent(new Event("change")); } }, "✕")); rows.push(read); list.append(row); sync();
  };
  (start.length ? start : [{}]).forEach(add); el.append(list, h("div", { class: "row" }, btn("Add a line", () => add(), "light sm"))); return { el, read: () => rows.map((r) => r()).filter((l) => l.item_id || l.what || l.qty) };
}
function imagePicker(path) {
  const el = h("div", { class: "row" }), file = h("input", { type: "file", accept: "image/*", class: "hidden", "aria-label": "Photo" });
  const draw = () => clear(el).append(...[path && h("img", { class: "thumb", src: path, alt: "" }), btn(path ? "Change photo" : "Add photo", () => file.click(), "light sm"), path && btn("Remove", () => { path = null; draw(); }, "ghost sm"), file].filter(Boolean));
  file.addEventListener("change", async () => { const f = file.files[0]; if (!f) return; try { toast("Uploading photo…"); const d = new FormData(); d.append("photo", await shrink(f)); path = (await api("POST", "/uploads", d)).path; draw(); } catch (e) { toast(e.message, true); } }); draw(); return { el, read: () => path };
}
/** Makes phone photos small before sending, to save data. */
async function shrink(file) {
  if (!/^image\//.test(file.type) || file.size < 500000) return file;
  try { const b = await createImageBitmap(file, { imageOrientation: "from-image" }), k = Math.min(1, 1600 / Math.max(b.width, b.height)), c = h("canvas"); c.width = b.width * k; c.height = b.height * k; c.getContext("2d").drawImage(b, 0, 0, c.width, c.height); const out = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.8)); return out && out.size < file.size ? new File([out], `${file.name.replace(/\.\w+$/, "")}.jpg`, { type: "image/jpeg" }) : file; } catch { return file; }
}
