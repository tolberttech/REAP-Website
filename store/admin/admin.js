"use strict";
/* REAP Store admin panel. Plain JavaScript, no build step.
   All text from the server is inserted with textContent (never as HTML). */

const $app = document.getElementById("app");
const state = { me: null, view: "dashboard", categories: ["crops", "livestock", "fish", "other"], orderFilter: { status: "", payment_status: "", q: "" }, productTab: "active", productQuery: "", pollTimer: null };

/* ---------- tiny DOM helper ---------- */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k in el && !["list", "form", "type"].includes(k)) { try { el[k] = v; } catch { el.setAttribute(k, v); } }
    else el.setAttribute(k, v === true ? "" : v);
  }
  const add = (kid) => { if (kid === null || kid === undefined || kid === false) return; if (Array.isArray(kid)) kid.forEach(add); else el.append(kid instanceof Node ? kid : document.createTextNode(String(kid))); };
  kids.forEach(add);
  return el;
}
/** Text with order references (OR-2026-0001) turned into buttons that open the order. */
/** Records a spoken message and returns its words (or throws). */
function micButton(onText) {
  let rec = null, chunks = [], timer = null;
  const btn = h("button", { class: "btn ghost", type: "button", title: "Speak your message", "aria-label": "Speak your message", text: "🎤" });
  const set = (t, dis) => { btn.textContent = t; btn.disabled = !!dis; };
  btn.addEventListener("click", async () => {
    if (rec) { clearTimeout(timer); rec.stop(); return; }
    if (!window.MediaRecorder || !navigator.mediaDevices) return toast("This browser can't record sound.", true);
    let stream; try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { return toast("Please allow microphone access.", true); }
    const type = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((t) => MediaRecorder.isTypeSupported?.(t)) || "";
    rec = type ? new MediaRecorder(stream, { mimeType: type }) : new MediaRecorder(stream); chunks = [];
    rec.addEventListener("dataavailable", (e) => { if (e.data?.size) chunks.push(e.data); });
    rec.addEventListener("stop", async () => {
      const mime = rec.mimeType || type || "audio/webm"; rec = null; stream.getTracks().forEach((t) => t.stop()); set("…", true);
      try {
        const res = await fetch("/admin/api/transcribe", { method: "POST", headers: { "X-Reap-Admin": "1", "Content-Type": mime }, credentials: "same-origin", body: new Blob(chunks, { type: mime }) });
        const d = await res.json().catch(() => ({})); if (!res.ok) throw new Error(d.error || "I couldn't understand that."); onText(d.text);
      } catch (e) { toast(e.message, true); } finally { set("🎤"); }
    });
    rec.start(); set("⏹"); timer = setTimeout(() => rec?.stop(), 45000);
  });
  return btn;
}
let adminAudio = null, adminAudioBtn = null;
function stopAdminVoice() { if (adminAudio) { adminAudio.pause(); adminAudio = null; } if (adminAudioBtn) { adminAudioBtn.textContent = "🔊 Listen"; adminAudioBtn = null; } }
function listenBtn(text) {
  const btn = h("button", { class: "btn ghost small listen", type: "button", text: "🔊 Listen" }); let url = null;
  const play = () => { stopAdminVoice(); adminAudioBtn = btn; btn.textContent = "⏹ Stop"; adminAudio = new Audio(url); adminAudio.addEventListener("ended", stopAdminVoice); adminAudio.play().catch(stopAdminVoice); };
  btn.addEventListener("click", async () => {
    if (adminAudioBtn === btn) { stopAdminVoice(); return; } if (url) { play(); return; }
    btn.disabled = true; btn.textContent = "Loading…";
    try {
      const res = await fetch("/admin/api/speak", { method: "POST", headers: { "X-Reap-Admin": "1", "Content-Type": "application/json" }, credentials: "same-origin", body: JSON.stringify({ text }) });
      if (!res.ok) { let d = {}; try { d = await res.json(); } catch { /* ignore */ } throw new Error(d.error || "Voice is not available."); }
      url = URL.createObjectURL(await res.blob()); btn.disabled = false; play();
    } catch (e) { btn.disabled = false; btn.textContent = "🔊 Listen"; toast(e.message, true); }
  });
  return btn;
}
function withOrderLinks(text) {
  return String(text).split(/(OR-\d{4}-\d{4})/g).map((part) => (/^OR-\d{4}-\d{4}$/.test(part)
    ? h("button", { class: "reflink", type: "button", onclick: () => orderDialog(part), text: part }) : part));
}
const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };

/* ---------- API ---------- */
async function api(method, path, body, isForm) {
  const opts = { method, headers: { "X-Reap-Admin": "1" }, credentials: "same-origin" };
  if (body !== undefined) { if (isForm) opts.body = body; else { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body); } }
  const res = await fetch("/admin/api" + path, opts);
  let data = {}; try { data = await res.json(); } catch { /* not JSON */ }
  if (res.status === 401 && path !== "/login") { state.me = null; showLogin(); throw new Error(data.error || "Please sign in."); }
  if (!res.ok) { const e = new Error(data.error || "Something went wrong. Please try again."); e.status = res.status; throw e; }
  return data;
}
function toast(msg, isErr) {
  let box = document.getElementById("toasts");
  if (!box) { box = h("div", { id: "toasts", "aria-live": "polite" }); document.body.append(box); }
  const t = h("div", { class: "toast" + (isErr ? " err" : ""), role: "status", text: msg });
  box.append(t); setTimeout(() => t.remove(), isErr ? 5000 : 2800);
}
const fail = (e) => toast(e.message || "Something went wrong.", true);

/* ---------- formatting ---------- */
const money = (totals) => { const e = Object.entries(totals || {}); return e.length ? e.map(([c, v]) => `${c} ${Number(v).toFixed(2)}`).join(" + ") : "—"; };
const price = (p) => (p.price === null || p.price === undefined ? "Price on request" : `${p.currency} ${Number(p.price).toFixed(2)} / ${p.unit}`);
const when = (iso) => { try { return new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }); } catch { return iso; } };
const AVAIL = { available: ["Available", "green"], seasonal: ["Seasonal", "amber"], preorder: ["Pre-order", "blue"], coming_soon: ["Coming soon", ""], out_of_stock: ["Out of stock", "red"] };
const STATUS = { received: ["New", "blue"], confirmed: ["Confirmed", "green"], preparing: ["Preparing", "green"], ready: ["Ready", "green"], dispatched: ["On the way", "green"], delivered: ["Delivered", ""], cancelled: ["Cancelled", "red"] };
const PAY = { unpaid: ["Not paid", ""], awaiting_payment: ["Awaiting payment", "amber"], pending_confirmation: ["Check payment", "amber"], pay_on_delivery: ["Pay on delivery", "blue"], paid: ["Paid", "green"], refund_due: ["Refund due", "red"], refunded: ["Refunded", ""] };
const pill = (map, key) => { const [label, cls] = map[key] || [key, ""]; return h("span", { class: "pill " + cls, text: label }); };
const digits = (s) => String(s || "").replace(/\D/g, "");

/* ---------- dialogs ---------- */
function openDialog(title, body, footer) {
  const dlg = h("dialog");
  const close = () => { dlg.close(); dlg.remove(); };
  dlg.append(h("div", { class: "dh" }, h("h2", { text: title }), h("button", { class: "x", type: "button", "aria-label": "Close", onclick: close, text: "×" })), h("div", { class: "db" }, body));
  if (footer) dlg.append(h("div", { class: "df" }, footer));
  dlg.addEventListener("cancel", () => dlg.remove());
  document.body.append(dlg); dlg.showModal();
  return { dlg, close };
}
function confirmBox(message, label = "Confirm", danger = false) {
  return new Promise((resolve) => {
    const done = (v) => { d.close(); resolve(v); };
    const d = openDialog("Are you sure?", h("p", { text: message }), [h("button", { class: "btn ghost", type: "button", onclick: () => done(false), text: "Cancel" }), h("button", { class: "btn" + (danger ? " danger" : ""), type: "button", onclick: () => done(true), text: label })]);
    d.dlg.addEventListener("close", () => resolve(false));
  });
}

/* ---------- login ---------- */
function showLogin() {
  clearInterval(state.pollTimer);
  const err = h("div", { class: "error hidden", role: "alert" });
  const pw = h("input", { type: "password", autocomplete: "current-password", required: true, autofocus: true });
  const go = async (e) => {
    e.preventDefault(); err.classList.add("hidden");
    try { await api("POST", "/login", { password: pw.value }); await boot(); } catch (x) { err.textContent = x.message; err.classList.remove("hidden"); pw.select(); }
  };
  clear($app).append(h("div", { class: "login" }, h("div", { class: "card" },
    h("div", { class: "brand" }, h("span", { class: "dot", text: "R" }), "REAP Store admin"),
    h("p", { class: "muted", text: "Sign in to manage products, orders and the store assistant." }),
    h("form", { onsubmit: go }, err, h("label", { class: "field" }, "Password", pw), h("button", { class: "btn", type: "submit", style: "width:100%", text: "Sign in" })))));
}

/* ---------- shell ---------- */
const NAV = [["dashboard", "Home", "⌂"], ["products", "Products", "▦"], ["orders", "Orders", "✓"], ["messages", "Messages", "✉"], ["assistant", "Assistant", "✦"], ["settings", "Settings", "⚙"]];
function badges() {
  const o = state.me?.overview || {};
  return { orders: o.orders_new + (o.payments_to_check || 0) || 0, messages: o.enquiries_new || 0 };
}
function buildSide() {
  const b = badges();
  const nav = NAV.map(([id, label, icon]) => h("button", { class: "nav" + (state.view === id ? " on" : ""), type: "button", onclick: () => go(id), "aria-current": state.view === id ? "page" : null },
    h("span", { "aria-hidden": "true", text: icon }), label, (b[id] > 0) && h("span", { class: "badge" + (id === "orders" && state.me.overview.payments_to_check ? " amber" : ""), text: b[id] })));
  document.title = (b.orders + b.messages > 0 ? `(${b.orders + b.messages}) ` : "") + "REAP Store admin";
  return h("nav", { class: "side", "aria-label": "Main" }, h("div", { class: "brand" }, h("span", { class: "dot", text: "R" }), "REAP Store"), nav,
    h("div", { class: "foot" }, h("button", { class: "btn ghost small", type: "button", onclick: logout, text: "Sign out" })));
}
/** Refreshes only the menu (badges, highlighted page), never the page being worked on. */
function updateSide() { const old = document.querySelector(".side"); if (old) old.replaceWith(buildSide()); }
function renderShell() { clear($app).append(h("div", { class: "shell" }, buildSide(), h("main", { class: "main", id: "view" }))); }
async function logout() { try { await api("POST", "/logout"); } catch { /* ignore */ } state.me = null; showLogin(); }
async function refreshOverview() {
  try { state.me.overview = await api("GET", "/overview"); updateSide(); } catch { /* offline or signed out */ }
}
function go(view) { state.view = view; updateSide(); render(); window.scrollTo(0, 0); }
function render() { const v = document.getElementById("view"); clear(v); ({ dashboard, products, orders, messages, assistant, settings }[state.view])(v); }

/* ---------- dashboard ---------- */
async function dashboard(v) {
  v.append(h("div", { class: "head" }, h("h1", { text: "Home" }), h("span", { class: "spacer" }),
    h("button", { class: "btn", type: "button", onclick: () => { go("products"); setTimeout(() => productForm(), 50); }, text: "+ Add product" }),
    h("button", { class: "btn light", type: "button", onclick: () => go("assistant"), text: "Ask the assistant" })));
  try {
    const ov = await api("GET", "/overview"), ord = await api("GET", "/orders?limit=6"), act = await api("GET", "/activity?limit=10");
    state.me.overview = ov; updateSide();
    const tile = (n, label, onclick, attn) => h("button", { class: "tile" + (attn && n > 0 ? " attn" : ""), type: "button", onclick }, h("div", { class: "n", text: n }), h("div", { class: "l", text: label }));
    v.append(h("div", { class: "tiles" },
      tile(ov.orders_new, "New orders", () => { state.orderFilter = { status: "received", payment_status: "", q: "" }; go("orders"); }, true),
      tile(ov.payments_to_check, "Payments to check", () => { state.orderFilter = { status: "", payment_status: "pending_confirmation", q: "" }; go("orders"); }, true),
      tile(ov.enquiries_new, "New messages", () => go("messages"), true),
      tile(ov.products_visible, "Products on the website", () => go("products")),
      tile(ov.low_stock, "Low stock (5 or fewer)", () => go("products"), true),
      tile(ov.refunds_due, "Refunds due", () => { state.orderFilter = { status: "", payment_status: "refund_due", q: "" }; go("orders"); }, true)));
    v.append(h("div", { class: "card" }, h("h2", { text: "Latest orders" }),
      ord.orders.length ? h("div", { class: "list" }, ord.orders.map((o) => orderRow(o))) : h("p", { class: "muted", text: "No orders yet. When a customer orders from the website or the chat, it shows up here." })));
    v.append(h("div", { class: "card" }, h("h2", { text: "Recent activity" }), h("ul", { class: "timeline" }, act.activity.map((a) => h("li", {}, `${a.actor} · ${a.action} ${a.entity} ${a.entity_id}`, h("span", { class: "muted small", text: "  " + when(a.at) }))))));
  } catch (e) { if (e.message !== "Please sign in.") fail(e); }
}

/* ---------- products ---------- */
async function products(v) {
  const list = h("div", { class: "list" });
  const search = h("input", { type: "search", placeholder: "Search products", value: state.productQuery, "aria-label": "Search products", oninput: (e) => { state.productQuery = e.target.value; clearTimeout(products.t); products.t = setTimeout(load, 250); } });
  const tabs = h("div", { class: "tabs", role: "tablist" }, ["active", "removed"].map((t) => h("button", { type: "button", class: state.productTab === t ? "on" : "", onclick: () => { state.productTab = t; render(); }, text: t === "active" ? "In the store" : "Removed" })));
  v.append(h("div", { class: "head" }, h("h1", { text: "Products" }), h("span", { class: "spacer" }), h("button", { class: "btn light", type: "button", onclick: () => countDialog(() => load()), text: "📷 Count from a photo" }), h("button", { class: "btn", type: "button", onclick: () => productForm(), text: "+ Add product" })),
    h("div", { class: "row", style: "margin-bottom:14px" }, tabs, h("div", { class: "grow" }, search)), list);
  async function load() {
    try {
      const r = await api("GET", `/products?archived=${state.productTab === "removed" ? 1 : 0}&q=${encodeURIComponent(state.productQuery)}`);
      state.categories = r.categories;
      clear(list);
      if (!r.products.length) list.append(h("div", { class: "card" }, h("p", { class: "muted", text: state.productTab === "removed" ? "Nothing has been removed." : "No products found. Add your first product with the green button." })));
      r.products.forEach((p) => list.append(productRow(p, load)));
    } catch (e) { fail(e); }
  }
  load();
}
function productRow(p, reload) {
  const thumb = p.image ? h("img", { class: "thumb", src: p.image, alt: "" }) : h("div", { class: "thumb", text: "No photo" });
  const actions = p.archived
    ? [h("button", { class: "btn light small", type: "button", onclick: async () => { try { await api("POST", `/products/${p.id}/restore`); toast("Product restored."); reload(); refreshOverview(); } catch (e) { fail(e); } }, text: "Restore" }),
       h("button", { class: "btn danger small", type: "button", onclick: () => deleteForever(p, reload), text: "Delete forever" })]
    : [h("label", { class: "switch", title: p.visible ? "Showing on the website" : "Hidden from the website" }, h("input", { type: "checkbox", checked: p.visible, "aria-label": `Show ${p.name} on the website`, onchange: async (e) => { try { await api("PATCH", `/products/${p.id}`, { visible: e.target.checked }); toast(e.target.checked ? "Now showing on the website." : "Hidden from the website."); } catch (x) { fail(x); reload(); } } }), h("span", { class: "track" })),
       h("button", { class: "btn light small", type: "button", onclick: () => productForm(p, reload), text: "Edit" }),
       h("button", { class: "btn ghost small", type: "button", onclick: async () => { if (await confirmBox(`Remove "${p.name}" from the store? Customers will no longer see it. You can restore it later.`, "Remove", true)) { try { await api("POST", `/products/${p.id}/archive`); toast("Removed."); reload(); refreshOverview(); } catch (e) { fail(e); } } }, text: "Remove" })];
  return h("div", { class: "item" }, thumb,
    h("div", { class: "grow" }, h("div", { class: "title", text: p.name }), h("div", { class: "meta", text: `${p.category} · ${price(p)}${p.stock_qty !== null ? ` · ${p.stock_qty} in stock` : ""}` }),
      h("div", { class: "row", style: "margin-top:4px" }, pill(AVAIL, p.availability), !p.visible && !p.archived && h("span", { class: "pill", text: "Hidden" }), p.featured && h("span", { class: "pill blue", text: "Featured" }))),
    h("div", { class: "row" }, actions));
}
async function deleteForever(p, reload) {
  const input = h("input", { type: "text", placeholder: p.name, "aria-label": "Type the product name to confirm" });
  const go = h("button", { class: "btn danger", type: "button", disabled: true, text: "Delete forever" });
  input.addEventListener("input", () => { go.disabled = input.value.trim() !== p.name; });
  const d = openDialog("Delete forever?", [h("p", { text: `This permanently deletes "${p.name}" and its photo. It cannot be undone. Orders already placed keep their own copy of the details.` }), h("label", { class: "field" }, `Type "${p.name}" to confirm`, input)],
    [h("button", { class: "btn ghost", type: "button", onclick: () => d.close(), text: "Cancel" }), go]);
  go.addEventListener("click", async () => { try { await api("POST", `/products/${p.id}/delete-forever`, { confirm: true }); d.close(); toast("Deleted."); reload(); } catch (e) { fail(e); } });
}
/** Count things (animals, bags, crops) in photos. The owner checks the number before it is used. */
function countDialog(reload) {
  let total = 0, photos = 0, capped = false;
  const find = h("input", { type: "text", maxLength: 40, placeholder: "One kind of thing, e.g. goat, chicken, rice bag", "aria-label": "What to count" });
  const prod = h("select", { "aria-label": "Product to update" }, h("option", { value: "", text: "Don't link to a product" }));
  const file = h("input", { type: "file", accept: "image/*", class: "hidden" });
  const status = h("p", { class: "muted small", role: "status" }); const stage = h("div", { class: "countstage" });
  const totalIn = h("input", { type: "number", min: "0", step: "1", "aria-label": "Total count", value: "0" });
  const result = h("div", { class: "hidden" });
  const saveBtn = h("button", { class: "btn", type: "button", text: "Save as stock" });
  api("GET", "/products").then((r) => r.products.forEach((x) => prod.append(h("option", { value: x.id, text: `${x.name} (now ${x.stock_qty ?? "not counted"})` })))).catch(() => {});
  const pick = h("button", { class: "btn", type: "button", text: "📷 Choose a photo", onclick: () => { if (!find.value.trim()) { toast("First type what to count.", true); find.focus(); return; } file.click(); } });
  file.addEventListener("change", async () => {
    const f = file.files[0]; file.value = ""; if (!f) return;
    pick.disabled = true; status.textContent = "Counting… this can take up to a minute.";
    try {
      const fd = new FormData(); fd.append("photo", f); fd.append("find", find.value.trim());
      const r = await api("POST", "/count", fd, true);
      const url = URL.createObjectURL(f); const wrap = h("div", { class: "countpic" });
      const img = h("img", { src: url, alt: `Photo with ${r.count} ${r.find} marked` }); wrap.append(img);
      r.boxes.forEach((b, i) => { const box = h("span", { class: "cbox", title: `#${i + 1}` }); box.style.left = (b.left / r.width * 100) + "%"; box.style.top = (b.top / r.height * 100) + "%"; box.style.width = ((b.right - b.left) / r.width * 100) + "%"; box.style.height = ((b.bottom - b.top) / r.height * 100) + "%"; wrap.append(box); });
      stage.append(h("div", { class: "countitem" }, wrap, h("div", { class: "small" }, `Photo ${photos + 1}: found ${r.count}`, r.cost_usd !== null && r.cost_usd !== undefined ? ` (cost US$${Number(r.cost_usd).toFixed(3)})` : "")));
      photos++; total += r.count; capped = capped || r.capped; totalIn.value = String(total); result.classList.remove("hidden"); find.disabled = true;
      status.textContent = r.capped ? "The counter shows at most 24 per photo, so this photo may hold more. Take photos of smaller sections and add them up." : r.count === 0 ? "Nothing found. Try a closer photo, or name it differently (e.g. \"goat\" instead of \"animal\")." : "Check the boxes match what you see, fix the total if needed, then save it.";
    } catch (e) { status.textContent = ""; fail(e); } finally { pick.disabled = false; pick.textContent = "📷 Add another photo"; }
  });
  saveBtn.addEventListener("click", async () => {
    if (!prod.value) { toast("Choose which product this stock is for.", true); return; }
    const n = Number(totalIn.value); if (!Number.isInteger(n) || n < 0) { toast("The total must be a whole number.", true); return; }
    saveBtn.disabled = true; try { await api("PATCH", `/products/${prod.value}`, { stock_qty: n }); toast("Stock saved."); dlg.close(); reload?.(); } catch (e) { fail(e); saveBtn.disabled = false; }
  });
  result.append(h("div", { class: "grid2" }, h("label", { class: "field" }, "Total counted (you can correct it)", totalIn), h("label", { class: "field" }, "Save it as the stock of", prod)), saveBtn);
  const { dlg } = openDialog("Count from a photo", [
    h("p", { class: "muted small", text: "Take a clear photo, type what to count (one kind of thing), and the box marks each one it finds. The count is a helper: check it yourself before saving. Photos are sent to Grandpa AI (processed by Meta) and are not kept. Don't photograph people without their agreement." }),
    h("label", { class: "field" }, "What should I count?", find), h("div", { class: "row" }, pick, file), status, stage, result,
  ]);
}
function productForm(p, reload) {
  const isNew = !p; p = p || { name: "", category: state.categories[0] || "crops", unit: "", price: null, currency: "USD", availability: "available", stock_qty: null, description: "", visible: true, featured: false, image: null };
  let image = p.image;
  const err = h("div", { class: "error hidden", role: "alert" });
  const f = {
    name: h("input", { type: "text", value: p.name, maxLength: 80, required: true }),
    category: h("select", {}, [...new Set([...state.categories, p.category])].map((c) => h("option", { value: c, selected: c === p.category, text: c }))),
    unit: h("input", { type: "text", value: p.unit, maxLength: 20, placeholder: "kg, bunch, tray, each…", required: true }),
    price: h("input", { type: "number", step: "0.01", min: "0", value: p.price ?? "", placeholder: "Leave empty for “price on request”" }),
    currency: h("select", {}, ["USD", "LRD"].map((c) => h("option", { value: c, selected: c === p.currency, text: c }))),
    availability: h("select", {}, Object.entries(AVAIL).map(([k, [l]]) => h("option", { value: k, selected: k === p.availability, text: l }))),
    stock: h("input", { type: "number", step: "1", min: "0", value: p.stock_qty ?? "", placeholder: "Leave empty to not count stock" }),
    description: h("textarea", { maxLength: 1000, value: p.description, placeholder: "A short description customers will see" }),
    visible: h("input", { type: "checkbox", checked: p.visible }), featured: h("input", { type: "checkbox", checked: p.featured }),
  };
  const photoBox = h("div", { class: "photo-drop" });
  const fileInput = h("input", { type: "file", accept: "image/jpeg,image/png,image/webp", class: "hidden", onchange: async (e) => {
    const file = e.target.files[0]; if (!file) return;
    const fd = new FormData(); fd.append("photo", file);
    try { toast("Uploading photo…"); const r = await api("POST", "/uploads", fd, true); image = r.path; drawPhoto(); toast("Photo added."); } catch (x) { fail(x); }
  } });
  function drawPhoto() {
    clear(photoBox).append(image ? h("img", { class: "thumb", src: image, alt: "Product photo" }) : h("div", { class: "thumb", text: "No photo" }),
      h("div", {}, h("button", { class: "btn light small", type: "button", onclick: () => fileInput.click(), text: image ? "Change photo" : "Add photo" }), " ",
        image && h("button", { class: "btn ghost small", type: "button", onclick: () => { image = null; drawPhoto(); }, text: "Remove photo" }),
        h("div", { class: "muted small", style: "margin-top:6px", text: "JPG, PNG or WebP. It is resized and location data is removed." })), fileInput);
  }
  drawPhoto();
  const field = (label, el, hint) => h("label", { class: "field" }, label, el, hint && h("span", { class: "hint", text: hint }));
  const body = h("form", { id: "pform", onsubmit: (e) => e.preventDefault() }, err, photoBox,
    field("Name", f.name), h("div", { class: "grid2" }, field("Category", f.category), field("Selling unit", f.unit)),
    h("div", { class: "grid2" }, field("Price per unit", f.price), field("Currency", f.currency)),
    h("div", { class: "grid2" }, field("Availability", f.availability, "Coming soon and Out of stock can't be ordered."), field("Stock count (optional)", f.stock, "When set, the store stops orders above this number.")),
    field("Description", f.description),
    h("label", { class: "check" }, f.visible, "Show on the website"), h("label", { class: "check" }, f.featured, "Feature (show first and on the home page)"));
  const save = h("button", { class: "btn", type: "submit", form: "pform", text: isNew ? "Add product" : "Save changes" });
  const d = openDialog(isNew ? "Add a product" : "Edit product", body, [h("button", { class: "btn ghost", type: "button", onclick: () => d.close(), text: "Cancel" }), save]);
  body.addEventListener("submit", async () => {
    err.classList.add("hidden"); save.disabled = true;
    const payload = { name: f.name.value, category: f.category.value, unit: f.unit.value, price: f.price.value === "" ? null : Number(f.price.value), currency: f.currency.value,
      availability: f.availability.value, stock_qty: f.stock.value === "" ? null : Number(f.stock.value), description: f.description.value, visible: f.visible.checked, featured: f.featured.checked, image };
    try {
      if (isNew) await api("POST", "/products", payload); else await api("PATCH", `/products/${p.id}`, payload);
      d.close(); toast(isNew ? "Product added." : "Saved."); if (reload) reload(); else if (state.view === "products") render(); refreshOverview();
    } catch (x) { err.textContent = x.message; err.classList.remove("hidden"); save.disabled = false; }
  });
}

/* ---------- orders ---------- */
function orderRow(o) {
  return h("div", { class: "item click", tabindex: 0, role: "button", onclick: () => orderDialog(o.ref), onkeydown: (e) => { if (e.key === "Enter") orderDialog(o.ref); } },
    h("div", { class: "grow" }, h("div", { class: "title", text: `${o.ref} · ${o.customer_name}` }),
      h("div", { class: "meta", text: `${o.items.map((i) => `${i.quantity} ${i.name}`).join(", ").slice(0, 110)} · ${money(o.totals)}${o.needs_quote ? " + price to agree" : ""}` }),
      h("div", { class: "meta", text: `${when(o.created_at)} · via ${o.source}` })),
    h("div", { class: "row" }, pill(STATUS, o.status), pill(PAY, o.payment_status)));
}
async function orders(v) {
  const list = h("div", { class: "list" });
  const sel = (name, opts, label) => h("select", { "aria-label": label, onchange: (e) => { state.orderFilter[name] = e.target.value; load(); } }, opts.map(([val, text]) => h("option", { value: val, selected: state.orderFilter[name] === val, text })));
  const q = h("input", { type: "search", placeholder: "Search ref, name or phone", value: state.orderFilter.q, "aria-label": "Search orders", oninput: (e) => { state.orderFilter.q = e.target.value; clearTimeout(orders.t); orders.t = setTimeout(load, 250); } });
  v.append(h("div", { class: "head" }, h("h1", { text: "Orders" })),
    h("div", { class: "row", style: "margin-bottom:14px" },
      sel("status", [["", "All statuses"], ...Object.entries(STATUS).map(([k, [l]]) => [k, l])], "Filter by order status"),
      sel("payment_status", [["", "All payments"], ...Object.entries(PAY).map(([k, [l]]) => [k, l])], "Filter by payment"), h("div", { class: "grow" }, q)), list);
  async function load() {
    try {
      const f = state.orderFilter; const r = await api("GET", `/orders?status=${f.status}&payment_status=${f.payment_status}&q=${encodeURIComponent(f.q)}&limit=100`);
      clear(list);
      if (!r.orders.length) list.append(h("div", { class: "card" }, h("p", { class: "muted", text: "No orders match." })));
      r.orders.forEach((o) => list.append(orderRow(o)));
    } catch (e) { fail(e); }
  }
  load();
}
async function orderDialog(ref) {
  let o; try { o = (await api("GET", `/orders/${encodeURIComponent(ref)}`)).order; } catch (e) { return fail(e); }
  const body = h("div"); const d = openDialog(`Order ${o.ref}`, body);
  const reload = async () => { try { o = (await api("GET", `/orders/${encodeURIComponent(ref)}`)).order; draw(); refreshOverview(); if (state.view === "orders") render(); } catch (e) { fail(e); } };
  const act = (fn, msg) => async () => { try { await fn(); toast(msg); await reload(); } catch (e) { fail(e); } };
  function draw() {
    clear(body);
    const wa = `https://wa.me/${digits(o.phone)}?text=${encodeURIComponent(`Hello ${o.customer_name}, this is REAP about your order ${o.ref}.`)}`;
    body.append(h("div", { class: "row", style: "margin-bottom:12px" }, pill(STATUS, o.status), pill(PAY, o.payment_status), h("span", { class: "muted small", text: `${when(o.created_at)} · via ${o.source}` })));
    body.append(h("div", { class: "pm" }, h("div", { class: "title", text: o.customer_name }),
      h("div", { text: `${o.phone}${o.email ? " · " + o.email : ""}` }), h("div", { class: "muted", text: `${o.delivery_method === "pickup" ? "Collect at REAP" : "Delivery to: " + (o.address || "—")}${o.needed_when ? " · needed: " + o.needed_when : ""}${o.call_time ? " · best time to call: " + o.call_time : ""}` }),
      o.notes && h("div", { text: "Notes: " + o.notes }), h("div", { style: "margin-top:8px" }, h("a", { class: "btn light small", href: wa, target: "_blank", rel: "noopener", text: "Message on WhatsApp" }))));
    body.append(h("table", { class: "t" }, h("thead", {}, h("tr", {}, ["Item", "Qty", "Price", "Total"].map((x) => h("th", { text: x })))),
      h("tbody", {}, o.items.map((i) => h("tr", {}, h("td", { text: i.name }), h("td", { text: `${i.quantity} ${i.unit}` }), h("td", { text: i.unit_price === null ? "on request" : `${i.currency} ${Number(i.unit_price).toFixed(2)}` }), h("td", { text: i.line_total === null ? "—" : `${i.currency} ${Number(i.line_total).toFixed(2)}` }))))));
    body.append(h("p", { style: "margin:10px 0 16px", class: "title", text: `Total: ${money(o.totals)}${o.needs_quote ? " (some items have no price yet)" : ""}` }));

    if (o.needs_quote && !["cancelled", "delivered"].includes(o.status)) {
      const amt = h("input", { type: "number", step: "0.01", min: "0", placeholder: "Agreed total" }), cur = h("select", {}, ["USD", "LRD"].map((c) => h("option", { value: c, text: c })));
      body.append(h("div", { class: "pm" }, h("h3", { text: "Set the agreed total" }), h("p", { class: "muted small", text: "Some items have no price. Set the final amount to continue." }),
        h("div", { class: "row" }, amt, cur, h("button", { class: "btn small", type: "button", onclick: act(() => api("POST", `/orders/${o.ref}/total`, { amount: Number(amt.value), currency: cur.value }), "Total set."), text: "Set total" }))));
    }
    if (!["delivered", "cancelled"].includes(o.status)) {
      const order = ["received", "confirmed", "preparing", "ready", "dispatched", "delivered"]; const next = order.slice(order.indexOf(o.status) + 1);
      body.append(h("div", { class: "pm" }, h("h3", { text: "Order progress" }),
        o.status === "received" && h("p", { class: "muted small", text: "Confirming reserves stock (if you count it) and lets the customer pay." }),
        h("div", { class: "row" }, next.map((s, i) => h("button", { class: "btn small" + (i === 0 ? "" : " light"), type: "button", onclick: act(() => api("POST", `/orders/${o.ref}/status`, { status: s }), "Updated."), text: i === 0 ? `Mark ${STATUS[s][0].toLowerCase()}` : STATUS[s][0] })),
          h("button", { class: "btn danger small", type: "button", onclick: async () => { if (await confirmBox(`Cancel order ${o.ref}?`, "Cancel order", true)) await act(() => api("POST", `/orders/${o.ref}/status`, { status: "cancelled" }), "Order cancelled.")(); }, text: "Cancel order" }))));
    }
    // payment
    const pay = h("div", { class: "pm" }, h("h3", { text: "Payment" }),
      h("p", { text: `${PAY[o.payment_status]?.[0] || o.payment_status}${o.payment_method ? " · " + o.payment_method : ""}${o.payment_reference ? " · reference: " + o.payment_reference : ""}${o.payment_amount ? " · amount: " + o.payment_amount : ""}` }));
    if (o.payment_status === "pending_confirmation" || (!["paid", "refunded", "refund_due"].includes(o.payment_status) && o.status !== "cancelled" && o.status !== "received")) {
      const amt = h("input", { type: "number", step: "0.01", min: "0", placeholder: "Amount received (optional)", value: o.payment_amount ?? "" }); const note = h("input", { type: "text", placeholder: "Note (optional)" });
      pay.append(h("p", { class: "warn small", text: "Only mark a payment as received after you have seen the money in your mobile money, bank or cash." }), h("div", { class: "row" }, amt, note),
        h("div", { class: "row", style: "margin-top:10px" }, h("button", { class: "btn small", type: "button", onclick: async () => { if (await confirmBox(`Mark order ${o.ref} as PAID?`, "Yes, money received")) await act(() => api("POST", `/orders/${o.ref}/payment/confirm`, { amount: amt.value === "" ? undefined : Number(amt.value), note: note.value }), "Marked as paid.")(); }, text: "Money received: mark paid" }),
          o.payment_status === "pending_confirmation" && h("button", { class: "btn danger small", type: "button", onclick: async () => { const reason = window.prompt("Why is the payment rejected? (the customer is not shown this text)", "Payment not found"); if (reason) await act(() => api("POST", `/orders/${o.ref}/payment/reject`, { reason }), "Payment rejected.")(); }, text: "Not received: reject" })));
    }
    if (o.payment_status === "refund_due") pay.append(h("button", { class: "btn small", type: "button", onclick: act(() => api("POST", `/orders/${o.ref}/refunded`), "Marked refunded."), text: "Refund has been sent" }));
    if (o.status === "received") pay.append(h("p", { class: "muted small", text: "Payment starts after you confirm the order." }));
    body.append(pay);
    body.append(h("h3", { text: "History" }), h("ul", { class: "timeline" }, o.events.map((e) => h("li", {}, `${e.type.replace("status:", "→ ")}${e.detail ? ": " + e.detail : ""} `, h("span", { class: "muted small", text: `${e.actor} · ${when(e.at)}` })))));
  }
  draw();
}

/* ---------- customer messages ---------- */
async function messages(v) {
  v.append(h("div", { class: "head" }, h("h1", { text: "Messages" })));
  const list = h("div", { class: "list" }); v.append(list);
  async function load() {
    try {
      const r = await api("GET", "/enquiries"); clear(list);
      if (!r.enquiries.length) list.append(h("div", { class: "card" }, h("p", { class: "muted", text: "No messages yet. Questions from the website contact form and follow-up requests from the chat assistant appear here." })));
      r.enquiries.forEach((m) => list.append(h("div", { class: "item", style: "align-items:flex-start" }, h("div", { class: "grow" },
        h("div", { class: "title", text: `${m.name}${m.topic ? " · " + m.topic : ""}` }), h("div", { class: "meta", text: `${[m.phone, m.email].filter(Boolean).join(" · ")} · ${when(m.created_at)} · via ${m.source}` }),
        h("p", { style: "margin:8px 0 0", text: m.message })),
        h("div", { class: "row" }, pill({ new: ["New", "blue"], done: ["Done", ""] }, m.status), m.phone && h("a", { class: "btn light small", href: `https://wa.me/${digits(m.phone)}`, target: "_blank", rel: "noopener", text: "WhatsApp" }),
          h("button", { class: "btn small" + (m.status === "done" ? " ghost" : ""), type: "button", onclick: async () => { try { await api("POST", `/enquiries/${m.id}/status`, { status: m.status === "done" ? "new" : "done" }); load(); refreshOverview(); } catch (e) { fail(e); } }, text: m.status === "done" ? "Reopen" : "Mark done" })))));
    } catch (e) { fail(e); }
  }
  load();
}

/* ---------- assistant ---------- */
const chat = { id: sessionStorage.getItem("reap_admin_conv") || "", msgs: [], pending: [], images: [], busy: false };
const SUGGEST = ["What needs my attention today?", "Show new orders", "List all products", "How are sales this month?", "Add a product: "];
async function assistant(v) {
  v.append(h("div", { class: "head" }, h("h1", { text: "Assistant" }), h("span", { class: "muted small", text: "Add or change products, check orders and payments, and more, by chatting." }), h("span", { class: "spacer" }),
    h("button", { class: "btn ghost small", type: "button", onclick: () => { chat.id = ""; chat.msgs = []; chat.pending = []; chat.images = []; sessionStorage.removeItem("reap_admin_conv"); render(); }, text: "New chat" })));
  if (!state.me.chat) { v.append(h("div", { class: "warn", text: "The assistant is switched off because this server has no GRANDPA_API_KEY yet. Everything else in the admin panel works. See the setup guide to add your Grandpa AI key." })); }
  const msgs = h("div", { class: "msgs", "aria-live": "polite" });
  const input = h("textarea", { placeholder: "Message the assistant… e.g. “Add Fresh Pepper, 5 dollars a bag”", rows: 1, "aria-label": "Message", onkeydown: (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } } });
  const attach = h("div", { class: "attach" }); const file = h("input", { type: "file", accept: "image/jpeg,image/png,image/webp", class: "hidden", onchange: upload });
  const sendBtn = h("button", { class: "btn", type: "button", onclick: send, text: "Send" });
  const chips = h("div", { class: "chips" }, SUGGEST.map((s) => h("button", { class: "chip", type: "button", onclick: () => { input.value = s; input.focus(); if (!s.endsWith(": ")) send(); }, text: s })));
  v.append(h("div", { class: "card chat" }, msgs, chips, h("div", { class: "chatbar" }, attach, h("div", { class: "row" }, h("button", { class: "btn ghost", type: "button", title: "Attach a photo", "aria-label": "Attach a photo", onclick: () => file.click(), text: "📷" }), file, state.me.chat ? micButton((t) => { input.value = (input.value ? input.value + " " : "") + t; input.focus(); }) : null, h("div", { class: "grow" }, input), sendBtn))));

  function draw() {
    clear(msgs);
    if (!chat.msgs.length) msgs.append(h("div", { class: "bubble bot", text: "Hi! I can add and edit products, check orders and payments, and report on sales. Attach a photo of a product and I'll help write the listing. Whenever I change something, I prepare it first and you press Confirm, so nothing happens by mistake. (Powered by Grandpa AI.)" }));
    chat.msgs.forEach((m) => { const imgs = [...String(m.content).matchAll(/\[Attached photo: (\/uploads\/[a-f0-9]{32}\.jpg)\]/g)].map((x) => x[1]); const text = String(m.content).replace(/\[Attached photo: [^\]]+\]\n?/g, "").trim();
      msgs.append(h("div", { class: "bubble " + (m.role === "user" ? "user" : m.role === "sys" ? "sys" : "bot") }, imgs.map((src) => h("img", { src, alt: "Attached photo" })), m.role === "user" ? text : withOrderLinks(text), m.role === "assistant" || m.role === "bot" ? (state.me.chat ? listenBtn(text) : null) : null)); });
    chat.pending.forEach((p) => msgs.append(h("div", { class: "action-card" }, h("div", { class: "t", text: "Press Confirm to apply this change" }), h("div", { text: p.summary }),
      h("div", { class: "row", style: "margin-top:10px" }, h("button", { class: "btn small", type: "button", onclick: () => resolve(p, true), text: "Confirm" }), h("button", { class: "btn ghost small", type: "button", onclick: () => resolve(p, false), text: "Cancel" })))));
    if (chat.busy) msgs.append(h("div", { class: "bubble bot muted", text: "Thinking…" }));
    attach.replaceChildren(...chat.images.map((p) => h("div", { class: "thumb", style: "position:relative" }, h("img", { class: "thumb", src: p, alt: "" }), h("button", { class: "x", type: "button", "aria-label": "Remove photo", style: "position:absolute;top:-8px;right:-6px;background:#fff;border-radius:50%;width:22px;height:22px;padding:0;font-size:1rem;box-shadow:0 1px 4px rgba(0,0,0,.3)", onclick: () => { chat.images = chat.images.filter((x) => x !== p); draw(); }, text: "×" }))));
    chips.classList.toggle("hidden", chat.msgs.length > 0);
    msgs.scrollTop = msgs.scrollHeight; sendBtn.disabled = chat.busy || !state.me.chat;
  }
  async function upload(e) {
    const f = e.target.files[0]; e.target.value = ""; if (!f) return;
    const fd = new FormData(); fd.append("photo", f);
    try { toast("Uploading photo…"); const r = await api("POST", "/uploads", fd, true); chat.images.push(r.path); draw(); } catch (x) { fail(x); }
  }
  async function send() {
    const text = input.value.trim(); if ((!text && !chat.images.length) || chat.busy || !state.me.chat) return;
    const images = chat.images.slice(); chat.msgs.push({ role: "user", content: `${images.map((p) => `[Attached photo: ${p}]`).join("\n")}\n${text}`.trim() }); chat.images = []; input.value = ""; chat.busy = true; draw();
    try {
      const r = await api("POST", "/chat", { message: text, conversation_id: chat.id || undefined, images });
      chat.id = r.conversation_id; sessionStorage.setItem("reap_admin_conv", chat.id); chat.msgs.push({ role: "assistant", content: r.reply }); chat.pending = r.pending || [];
      refreshOverview();
    } catch (e) { chat.msgs.push({ role: "sys", content: e.message }); }
    chat.busy = false; draw(); input.focus();
  }
  async function resolve(p, ok) {
    try { const r = await api("POST", `/actions/${p.id}/${ok ? "confirm" : "cancel"}`); chat.pending = chat.pending.filter((x) => x.id !== p.id); chat.msgs.push({ role: "sys", content: ok ? `Done: ${r.summary}` : "Cancelled. Nothing was changed." }); refreshOverview(); }
    catch (e) { chat.pending = chat.pending.filter((x) => x.id !== p.id); chat.msgs.push({ role: "sys", content: e.message }); }
    draw();
  }
  if (chat.id && !chat.msgs.length) { try { const r = await api("GET", `/chat/history?conversation_id=${chat.id}`); chat.msgs = r.messages; chat.pending = r.pending; } catch { /* start fresh */ } }
  draw();
}

/* ---------- settings ---------- */
async function settings(v) {
  let r; try { r = await api("GET", "/settings"); } catch (e) { return fail(e); }
  const s = r.settings;
  const err = h("div", { class: "error hidden", role: "alert" });
  const text = (key, label, hint, multiline, max) => { const el = multiline ? h("textarea", { value: s[key], maxLength: max }) : h("input", { type: "text", value: s[key], maxLength: max }); return [h("label", { class: "field" }, label, el, hint && h("span", { class: "hint", text: hint })), el]; };
  const [nameL, nameE] = text("business_name", "Store / organization name", "", false, 120);
  const [aboutL, aboutE] = text("about", "About REAP (used by the customer chat assistant)", "Facts the chat assistant may share: mission, programs, how to donate. Keep it accurate.", true, 4000);
  const [waL, waE] = text("whatsapp_number", "WhatsApp number", "With country code, e.g. 231778956979. Shown on the website and used by the chat assistant.", false, 20);
  const [emL, emE] = text("contact_email", "Contact email", "Optional", false, 120);
  const [hrL, hrE] = text("hours", "Opening hours", "Optional, e.g. Mon–Sat 8am–5pm", false, 300);
  const [dvL, dvE] = text("delivery_info", "Delivery information", "Areas you deliver to, delivery fees, pick-up details. The chat assistant uses this.", true, 600);
  const catE = h("input", { type: "text", value: s.categories.join(", ") });
  const chatOn = h("input", { type: "checkbox", checked: s.chat_enabled }); const [grL, grE] = text("bot_greeting", "Chat greeting", "", false, 300);
  const persona = h("select", {}, ["business", "farming", "general", "culture", "homework"].map((x) => h("option", { value: x, selected: s.grandpa_persona === x, text: x })));
  const language = h("select", {}, [["english", "English"], ["liberian-english", "Liberian English"], ["kpelle", "Kpelle"], ["vai", "Vai"], ["bassa", "Bassa"]].map(([x, l]) => h("option", { value: x, selected: s.grandpa_language === x, text: l })));
  const voiceOn = h("input", { type: "checkbox", checked: s.voice_enabled });
  const voiceIn = h("input", { type: "checkbox", checked: s.voice_input });
  const voiceName = h("select", {}, [["onyx", "Onyx (man)"], ["cedar", "Cedar (man)"], ["ash", "Ash (man)"], ["ballad", "Ballad (man)"], ["verse", "Verse (man)"], ["marin", "Marin (woman)"], ["coral", "Coral (woman)"], ["sage", "Sage (woman)"], ["shimmer", "Shimmer (woman)"]].map(([x, l]) => h("option", { value: x, selected: s.voice_name === x, text: l })));
  const voiceAccent = h("select", {}, [["light", "Light Liberian accent"], ["full", "Strong Liberian accent"], ["off", "No accent"]].map(([x, l]) => h("option", { value: x, selected: s.voice_accent === x, text: l })));
  const ai = r.ai || {}; const aiResult = h("div", { class: "small muted grow", role: "status" });
  const aiBox = r.chat_available
    ? h("div", { class: "notice" }, "Grandpa AI is connected.", ai.credit_remaining_usd !== null && ai.credit_remaining_usd !== undefined ? ` Credit left: US$${Number(ai.credit_remaining_usd).toFixed(2)}.` : "", ai.requests_left_today !== null && ai.requests_left_today !== undefined ? ` Requests left today: ${ai.requests_left_today}.` : "", ai.last_error ? ` Last problem: ${ai.last_error}.` : "")
    : h("div", { class: "warn", text: "Not connected yet: the server needs a GRANDPA_API_KEY. Until then customers see the order form and WhatsApp instead of the chat." });
  async function testAi() {
    aiResult.textContent = "Testing…";
    try { const t = await api("POST", "/chat/test"); aiResult.textContent = t.message || (t.key_ok ? "Key accepted." : "Key not accepted."); aiResult.className = "small grow " + (t.follows_json ? "" : "muted"); }
    catch (e) { aiResult.textContent = e.message; }
  }
  let methods = s.payment_methods.map((m) => ({ ...m }));
  const mBox = h("div");
  function drawMethods() {
    clear(mBox).append(methods.map((m, i) => h("div", { class: "pm" },
      h("div", { class: "grid2" }, h("label", { class: "field" }, "Name customers see", h("input", { type: "text", value: m.label, maxLength: 60, oninput: (e) => { m.label = e.target.value; } })),
        h("label", { class: "field" }, "Type", h("select", { onchange: (e) => { m.type = e.target.value; } }, [["manual", "Customer pays outside, sends reference"], ["cash", "Cash on delivery / pick-up"]].map(([val, l]) => h("option", { value: val, selected: m.type === val, text: l }))))),
      h("label", { class: "field" }, "Payment instructions customers receive after you confirm their order", h("textarea", { value: m.instructions, maxLength: 800, placeholder: "e.g. Send to Orange Money 077XXXXXXX (name: REAP). Use your order reference as the note.", oninput: (e) => { m.instructions = e.target.value; } })),
      h("div", { class: "row" }, h("label", { class: "check", style: "margin:0" }, h("input", { type: "checkbox", checked: m.enabled, onchange: (e) => { m.enabled = e.target.checked; } }), "Offer this method"), h("span", { class: "muted small", text: `id: ${m.id}` }), h("span", { class: "spacer" }),
        h("button", { class: "btn ghost small", type: "button", onclick: () => { methods.splice(i, 1); drawMethods(); }, text: "Remove" })))),
      h("button", { class: "btn light small", type: "button", onclick: () => { const n = window.prompt("Name of the new payment method (e.g. MTN MoMo)"); if (n) { methods.push({ id: n.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 30) || "method" + methods.length, label: n, type: "manual", instructions: "", enabled: true }); drawMethods(); } }, text: "+ Add payment method" }));
  }
  drawMethods();
  const save = h("button", { class: "btn", type: "button", text: "Save settings", onclick: async () => {
    err.classList.add("hidden"); save.disabled = true;
    try {
      await api("PUT", "/settings", { business_name: nameE.value, about: aboutE.value, whatsapp_number: waE.value, contact_email: emE.value, hours: hrE.value, delivery_info: dvE.value,
        categories: catE.value.split(",").map((x) => x.trim()).filter(Boolean), chat_enabled: chatOn.checked, bot_greeting: grE.value, grandpa_persona: persona.value, grandpa_language: language.value, voice_enabled: voiceOn.checked, voice_input: voiceIn.checked, voice_name: voiceName.value, voice_accent: voiceAccent.value, payment_methods: methods });
      toast("Settings saved.");
    } catch (x) { err.textContent = x.message; err.classList.remove("hidden"); window.scrollTo({ top: 0, behavior: "smooth" }); }
    save.disabled = false;
  } });
  const cur = h("input", { type: "password", autocomplete: "current-password" }), nw = h("input", { type: "password", autocomplete: "new-password" }), nw2 = h("input", { type: "password", autocomplete: "new-password" });
  v.append(h("div", { class: "head" }, h("h1", { text: "Settings" }), h("span", { class: "spacer" }), save), err,
    h("div", { class: "card" }, h("h2", { text: "Business" }), nameL, aboutL, h("div", { class: "grid2" }, waL, emL), h("div", { class: "grid2" }, hrL, h("label", { class: "field" }, "Product categories", catE, h("span", { class: "hint", text: "Comma separated, e.g. crops, livestock, fish, other" }))), dvL),
    h("div", { class: "card" }, h("h2", { text: "How customers pay" }), h("p", { class: "muted small", text: "Payment instructions are shared only after you confirm an order, and only to the customer who placed it. Customers pay outside the website; you confirm the money arrived before marking an order paid." }), mBox),
    h("div", { class: "card" }, h("h2", { text: "Chat assistants (Grandpa AI)" }), aiBox,
      h("label", { class: "check" }, chatOn, "Show the chat assistant on the website"), grL,
      h("div", { class: "grid2" }, h("label", { class: "field" }, "Customer assistant style", persona, h("span", { class: "hint", text: "Business suits a store. Farming is good for crop and animal questions." })),
        h("label", { class: "field" }, "Customer assistant language", language, h("span", { class: "hint", text: "English, Liberian English, Kpelle, Vai or Bassa." }))),
      h("label", { class: "check" }, voiceOn, "Let customers listen to answers (adds a Listen button)"),
      h("p", { class: "muted small", text: "Reading aloud costs about US$0.03 per 1,000 characters (roughly 1 to 3 US cents an answer) and uses your Grandpa AI credit, only when someone presses Listen. Repeats are free." }),
      h("label", { class: "check" }, voiceIn, "Let customers speak their questions (adds a microphone button)"),
      h("p", { class: "muted small", text: "Listening costs about US$0.006 a minute (at least 10 seconds a call, so under a cent a question). The customer sees the words and can fix them before sending. Recordings are sent to Grandpa AI for transcription and are not stored by the store. Browsers only allow the microphone on secure (https) websites." }),
      h("div", { class: "grid2" }, h("label", { class: "field" }, "Voice", voiceName), h("label", { class: "field" }, "Accent", voiceAccent)),
      h("div", { class: "row" }, h("button", { class: "btn light small", type: "button", onclick: testAi, text: "Test the connection" }), aiResult)),
    h("div", { class: "card" }, h("h2", { text: "Change password" }), h("div", { class: "grid3" }, h("label", { class: "field", }, "Current password", cur), h("label", { class: "field" }, "New password (10+ characters)", nw), h("label", { class: "field" }, "Repeat new password", nw2)),
      h("button", { class: "btn light", type: "button", text: "Change password", onclick: async () => { if (nw.value !== nw2.value) return toast("The new passwords don't match.", true); try { await api("POST", "/password", { current: cur.value, next: nw.value }); cur.value = nw.value = nw2.value = ""; toast("Password changed."); } catch (x) { fail(x); } } })));
}

/* ---------- start ---------- */
async function boot() {
  try {
    const me = await api("GET", "/me"); state.me = me;
    const first = location.hash.replace("#", ""); if (["dashboard", "products", "orders", "messages", "assistant", "settings"].includes(first)) state.view = first;
    renderShell(); render();
    clearInterval(state.pollTimer); state.pollTimer = setInterval(refreshOverview, 60000);
  } catch (e) { if (e.status !== 401 && e.message !== "Please sign in.") { clear($app).append(h("p", { class: "boot", text: "Couldn't reach the store server. " + e.message })); } else showLogin(); }
}
boot();
