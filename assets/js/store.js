/* REAP Store connection for the website: live products and the customer chat assistant.
   Does nothing unless window.REAP_STORE.api is set (assets/js/store-config.js). */
(function () {
  "use strict";
  var cfg = window.REAP_STORE || {};
  var API = String(cfg.api || "").replace(/\/+$/, "");
  cfg.api = API; window.REAP_STORE = cfg;
  /** Turns a server path like /uploads/x.jpg into a full address. */
  cfg.url = function (p) { return p && p.charAt(0) === "/" ? API + p : p; };
  if (!API) return;

  function getJson(path) {
    return fetch(API + path, { headers: { Accept: "application/json" } }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); });
  }
  function postJson(path, body) {
    return fetch(API + path, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) { var e = new Error(d.error || "Request failed"); e.status = r.status; throw e; } return d; }); });
  }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  var cap = function (s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; };

  /* ---------------------------------------------------------------- live products */
  var AVAIL = { seasonal: "Seasonal", preorder: "Pre-order", coming_soon: "Coming soon", out_of_stock: "Out of stock" };
  function priceText(p) { return p.price === null || p.price === undefined ? "Price on request" : p.currency + " " + Number(p.price).toFixed(2) + " / " + p.unit; }
  function productCard(p, mode) {
    var link = mode === "home";
    var card = el(link ? "a" : "article", "farm-card" + (link ? " farm-card--link" : ""));
    if (link) card.href = "farm-products.html"; else card.setAttribute("data-cat", p.category);
    var pic = el("div", "farm-card__pic"); var img = el("img"); img.loading = "lazy"; img.alt = p.name; if (p.image) img.src = cfg.url(p.image); pic.appendChild(img); card.appendChild(pic);
    var body = el("div", "farm-card__body");
    if (AVAIL[p.availability] && !link) { var tag = el("span", "farm-tag", AVAIL[p.availability]); body.appendChild(tag); }
    body.appendChild(el("h3", "", p.name));
    body.appendChild(el("p", "farm-card__meta", link ? cap(p.category) + " · per " + p.unit : "Per " + p.unit + " · " + cap(p.category)));
    if (!link) {
      if (p.description) body.appendChild(el("p", "farm-card__desc", p.description));
      var row = el("div", "farm-card__row"); row.appendChild(el("span", "farm-card__price", priceText(p)));
      var btn = el("button", "btn-sm", ""); btn.type = "button";
      if (p.availability === "coming_soon" || p.availability === "out_of_stock") { btn.textContent = AVAIL[p.availability]; btn.disabled = true; btn.className += " ghost"; }
      else { btn.textContent = "Add to order request"; btn.setAttribute("data-add", String(p.id)); btn.setAttribute("data-name", p.name); btn.setAttribute("data-unit", p.unit); btn.setAttribute("data-img", p.image ? cfg.url(p.image) : ""); }
      row.appendChild(btn); body.appendChild(row);
    }
    card.appendChild(body); return card;
  }
  function loadProducts() {
    var grid = document.getElementById("product-grid"); var strip = document.querySelector(".farm-strip .farm-grid");
    if (!grid && !strip) return;
    getJson("/api/public/products").then(function (r) {
      var list = r.products || [];
      if (grid) {
        var chips = document.querySelector(".farm-chips"); var cats = [];
        list.forEach(function (p) { if (cats.indexOf(p.category) < 0) cats.push(p.category); });
        if (chips) { chips.textContent = ""; [["all", "All"]].concat(cats.map(function (c) { return [c, cap(c)]; })).forEach(function (c, i) { var b = el("button", "farm-chip" + (i === 0 ? " is-on" : ""), c[1]); b.type = "button"; b.setAttribute("data-filter", c[0]); b.setAttribute("aria-pressed", i === 0 ? "true" : "false"); chips.appendChild(b); }); }
        grid.textContent = "";
        if (!list.length) { grid.appendChild(el("div", "farm-card farm-card--more", "Products are being updated. Please check back soon or contact us.")); return; }
        list.forEach(function (p) { grid.appendChild(productCard(p, "page")); });
        var more = el("div", "farm-card farm-card--more"); var inner = el("div"); inner.appendChild(el("strong", "", "More to come")); inner.appendChild(document.createElement("br")); inner.appendChild(document.createTextNode("New products appear here as REAP's farm and programmes grow.")); more.appendChild(inner); grid.appendChild(more);
      }
      if (strip) {
        var feat = list.filter(function (p) { return p.featured; }); var show = (feat.length >= 3 ? feat : list).slice(0, 4);
        if (show.length) { strip.textContent = ""; show.forEach(function (p) { strip.appendChild(productCard(p, "home")); }); }
      }
    }).catch(function () { /* keep the products already written in the page */ });
  }

  /* ---------------------------------------------------------------- chat widget */
  var KEY = "reap.chat.v1";
  var chat = { id: "", msgs: [], busy: false };
  try { var saved = JSON.parse(sessionStorage.getItem(KEY) || "null"); if (saved && saved.id) { chat.id = saved.id; chat.msgs = saved.msgs || []; } } catch (e) { /* no storage */ }
  function persist() { try { sessionStorage.setItem(KEY, JSON.stringify({ id: chat.id, msgs: chat.msgs.slice(-30) })); } catch (e) { /* ignore */ } }

  function formatInto(node, text) {
    // Plain text with **bold**, built without innerHTML.
    String(text).split(/(\*\*[^*]+\*\*)/g).forEach(function (part) {
      if (/^\*\*[^*]+\*\*$/.test(part)) node.appendChild(el("strong", "", part.slice(2, -2))); else if (part) node.appendChild(document.createTextNode(part));
    });
  }

  function buildWidget(conf) {
    var open = false;
    var launcher = el("button", "chat-launcher"); launcher.type = "button"; launcher.setAttribute("aria-label", "Chat with the REAP assistant"); launcher.setAttribute("aria-expanded", "false");
    launcher.appendChild(el("span", "chat-launcher__icon", "\u{1F4AC}")); launcher.appendChild(el("span", "chat-launcher__text", "Chat with us"));
    var panel = el("section", "chat-panel"); panel.hidden = true; panel.setAttribute("role", "dialog"); panel.setAttribute("aria-label", "REAP assistant");
    var head = el("div", "chat-head"); var ht = el("div", "chat-head__t"); ht.appendChild(el("strong", "", "REAP assistant")); ht.appendChild(el("span", "", "AI assistant. It can make mistakes, so confirm important details with REAP."));
    var close = el("button", "chat-x", "\u00d7"); close.type = "button"; close.setAttribute("aria-label", "Close chat"); head.appendChild(ht); head.appendChild(close);
    var msgs = el("div", "chat-msgs"); msgs.setAttribute("aria-live", "polite");
    var chips = el("div", "chat-chips");
    var form = el("form", "chat-form"); var input = el("textarea"); input.rows = 1; input.maxLength = 1000; input.placeholder = "Type your message…"; input.setAttribute("aria-label", "Your message");
    var send = el("button", "chat-send", "Send"); send.type = "submit"; form.appendChild(input); form.appendChild(send);
    var foot = el("div", "chat-foot");
    if (conf.whatsapp_number) { var wa = el("a", "", "Prefer a person? Message us on WhatsApp"); wa.href = "https://wa.me/" + String(conf.whatsapp_number).replace(/\D/g, ""); wa.target = "_blank"; wa.rel = "noopener"; foot.appendChild(wa); }
    panel.appendChild(head); panel.appendChild(msgs); panel.appendChild(chips); panel.appendChild(form); panel.appendChild(foot);
    document.body.appendChild(launcher); document.body.appendChild(panel);

    function draw() {
      msgs.textContent = "";
      var first = el("div", "chat-b chat-b--bot"); formatInto(first, conf.bot_greeting || "Hi! How can I help?"); msgs.appendChild(first);
      chat.msgs.forEach(function (m) { var b = el("div", "chat-b " + (m.role === "user" ? "chat-b--user" : "chat-b--bot")); formatInto(b, m.content); msgs.appendChild(b); });
      if (chat.busy) msgs.appendChild(el("div", "chat-b chat-b--bot chat-b--typing", "Typing…"));
      msgs.scrollTop = msgs.scrollHeight;
      chips.hidden = chat.msgs.length > 0; send.disabled = chat.busy;
    }
    ["What do you sell?", "How do I order?", "Track my order", "How do I pay?"].forEach(function (q) { var c = el("button", "chat-chip", q); c.type = "button"; c.addEventListener("click", function () { submit(q); }); chips.appendChild(c); });

    function submit(text) {
      text = String(text || "").trim(); if (!text || chat.busy) return;
      chat.msgs.push({ role: "user", content: text }); chat.busy = true; input.value = ""; draw(); persist();
      postJson("/api/chat", { message: text, conversation_id: chat.id || undefined }).then(function (r) { chat.id = r.conversation_id || chat.id; chat.msgs.push({ role: "assistant", content: r.reply }); })
        .catch(function (e) { chat.msgs.push({ role: "assistant", content: e.status ? e.message : "I couldn't reach the assistant. Please try again, or message us on WhatsApp." }); })
        .then(function () { chat.busy = false; draw(); persist(); input.focus(); });
    }
    form.addEventListener("submit", function (e) { e.preventDefault(); submit(input.value); });
    input.addEventListener("keydown", function (e) { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(input.value); } });
    function toggle(force) {
      open = typeof force === "boolean" ? force : !open; panel.hidden = !open; launcher.hidden = open && window.innerWidth < 640; launcher.setAttribute("aria-expanded", String(open));
      if (open) { draw(); setTimeout(function () { input.focus(); }, 50); } else launcher.focus();
    }
    launcher.addEventListener("click", function () { toggle(true); }); close.addEventListener("click", function () { toggle(false); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && open) toggle(false); });
    window.REAP_CHAT = { open: function () { toggle(true); }, ask: function (q) { toggle(true); submit(q); } };
  }

  function start() {
    loadProducts();
    getJson("/api/public/config").then(function (conf) { if (conf.chat_enabled) buildWidget(conf); }).catch(function () { /* no chat if the server is unreachable */ });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
