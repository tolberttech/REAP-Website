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
  function postAudio(path, body) {
    return fetch(API + path, { method: "POST", headers: { "Content-Type": "application/json", Accept: "audio/mpeg" }, body: JSON.stringify(body) })
      .then(function (r) {
        if (!r.ok) return r.json().catch(function () { return {}; }).then(function (d) { throw new Error(d.error || "Voice is not available right now."); });
        return r.blob();
      });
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
  /* Questions go to the AI assistant (Grandpa AI), which only answers from facts the store gives it.
     Anything that touches an order or a payment (tracking, paying, contacting the team) is a small form that talks
     straight to the store: the AI never sees order references, phone numbers or payment details. */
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
  var ORDER_STATUS = { received: "Received. REAP is checking availability and price.", confirmed: "Confirmed by REAP.", preparing: "Being prepared.", ready: "Ready.", dispatched: "On the way.", delivered: "Delivered.", cancelled: "Cancelled." };
  var PAY_STATUS = { unpaid: "Not paid yet", awaiting_payment: "Waiting for your payment", pending_confirmation: "Payment sent: REAP is checking it", pay_on_delivery: "Pay in cash on delivery or pick-up", paid: "Paid. Thank you!", refund_due: "A refund is due to you", refunded: "Refunded" };
  function moneyText(t) { var k = Object.keys(t || {}); return k.length ? k.map(function (c) { return c + " " + Number(t[c]).toFixed(2); }).join(" + ") : "to be confirmed"; }

  function buildWidget(conf) {
    var open = false;
    var launcher = el("button", "chat-launcher"); launcher.type = "button"; launcher.setAttribute("aria-label", "Chat with the REAP assistant"); launcher.setAttribute("aria-expanded", "false");
    launcher.appendChild(el("span", "chat-launcher__icon", "\u{1F4AC}")); launcher.appendChild(el("span", "chat-launcher__text", "Chat with us"));
    var panel = el("section", "chat-panel"); panel.hidden = true; panel.setAttribute("role", "dialog"); panel.setAttribute("aria-label", "REAP assistant");
    var head = el("div", "chat-head"); var ht = el("div", "chat-head__t"); ht.appendChild(el("strong", "", "REAP assistant"));
    ht.appendChild(el("span", "", "Powered by Grandpa AI. AI can be wrong, so confirm important details with REAP. Never share passwords or card numbers."));
    var close = el("button", "chat-x", "\u00d7"); close.type = "button"; close.setAttribute("aria-label", "Close chat"); head.appendChild(ht); head.appendChild(close);
    var msgs = el("div", "chat-msgs"); msgs.setAttribute("aria-live", "polite");
    var chips = el("div", "chat-chips");
    var form = el("form", "chat-form"); var input = el("textarea"); input.rows = 1; input.maxLength = 600; input.placeholder = "Ask a question…"; input.setAttribute("aria-label", "Your question");
    var send = el("button", "chat-send", "Send"); send.type = "submit";
    var mic = null;
    if (conf.voice_input && window.MediaRecorder && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      mic = el("button", "chat-mic", "\uD83C\uDFA4"); mic.type = "button"; mic.setAttribute("aria-label", "Speak your question"); mic.title = "Speak your question";
    }
    form.appendChild(input); if (mic) form.appendChild(mic); form.appendChild(send);
    var foot = el("div", "chat-foot");
    if (conf.whatsapp_number) { var wa = el("a", "", "Prefer a person? Message us on WhatsApp"); wa.href = "https://wa.me/" + String(conf.whatsapp_number).replace(/\D/g, ""); wa.target = "_blank"; wa.rel = "noopener"; foot.appendChild(wa); }
    panel.appendChild(head); panel.appendChild(msgs); panel.appendChild(chips); panel.appendChild(form); panel.appendChild(foot);
    document.body.appendChild(launcher); document.body.appendChild(panel);

    var typing = null;
    function scroll() { msgs.scrollTop = msgs.scrollHeight; }
    var voiceOn = !!conf.voice_enabled, player = null, playingBtn = null;
    function stopVoice() { if (player) { player.pause(); player = null; } if (playingBtn) { playingBtn.textContent = "\uD83D\uDD0A Listen"; playingBtn.classList.remove("is-on"); playingBtn = null; } }
    function listenButton(text) {
      var btn = el("button", "chat-listen", "\uD83D\uDD0A Listen"); btn.type = "button"; btn.setAttribute("aria-label", "Listen to this answer");
      var url = null;
      function play() {
        stopVoice(); playingBtn = btn; btn.classList.add("is-on"); btn.textContent = "\u23F9 Stop";
        player = new Audio(url); player.addEventListener("ended", stopVoice); player.addEventListener("error", stopVoice);
        player.play().catch(stopVoice);
      }
      btn.addEventListener("click", function () {
        if (playingBtn === btn) { stopVoice(); return; }
        if (url) { play(); return; }
        stopVoice(); btn.disabled = true; btn.textContent = "Loading\u2026";
        postAudio("/api/public/speak", { text: text, conversation_id: chat.id || undefined })
          .then(function (blob) { url = URL.createObjectURL(blob); btn.disabled = false; play(); })
          .catch(function (e) { btn.disabled = false; btn.textContent = "\uD83D\uDD0A Listen"; btn.title = e.message; bubble("assistant", e.message || "Voice is not available right now."); });
      });
      return btn;
    }
    function bubble(role, text, speak) {
      var b = el("div", "chat-b " + (role === "user" ? "chat-b--user" : "chat-b--bot")); formatInto(b, text);
      if (speak && voiceOn && role !== "user") b.appendChild(listenButton(text));
      msgs.appendChild(b); scroll(); return b;
    }
    function showTyping(on) { if (on && !typing) { typing = el("div", "chat-b chat-b--bot chat-b--typing", "Typing…"); msgs.appendChild(typing); scroll(); } else if (!on && typing) { typing.remove(); typing = null; } }
    function hideChips() { chips.hidden = true; }

    function renderAll() {
      stopVoice(); msgs.textContent = ""; bubble("assistant", conf.bot_greeting || "Hi! How can I help?", !!conf.bot_greeting);
      chat.msgs.forEach(function (m) { bubble(m.role, m.content, m.role === "assistant" && !m.err); });
      chips.hidden = chat.msgs.length > 0;
    }

    /* ----- forms inside the chat ----- */
    function formCard(title, fields, submitLabel, onSubmit) {
      hideChips();
      var card = el("form", "chat-b chat-b--bot chat-card"); card.appendChild(el("strong", "", title));
      var els = {};
      fields.forEach(function (f) {
        var lab = el("label", "chat-card__f"); lab.appendChild(el("span", "", f.label));
        var inp = f.multiline ? el("textarea") : el("input"); if (!f.multiline) inp.type = f.type || "text"; else inp.rows = 3;
        inp.maxLength = f.max || 200; inp.required = !!f.required; if (f.placeholder) inp.placeholder = f.placeholder; if (f.autocomplete) inp.autocomplete = f.autocomplete;
        if (f.inputmode) inp.inputMode = f.inputmode;
        lab.appendChild(inp); card.appendChild(lab); els[f.name] = inp;
      });
      var err = el("p", "chat-card__err"); err.hidden = true; card.appendChild(err);
      var btn = el("button", "chat-card__go", submitLabel); btn.type = "submit"; card.appendChild(btn);
      card.addEventListener("submit", function (e) {
        e.preventDefault(); err.hidden = true; var vals = {}; var ok = true;
        Object.keys(els).forEach(function (k) { vals[k] = els[k].value.trim(); if (els[k].required && !vals[k]) ok = false; });
        if (!ok) { err.textContent = "Please fill in the boxes marked above."; err.hidden = false; return; }
        btn.disabled = true;
        onSubmit(vals).then(function () { card.classList.add("chat-card--done"); Object.keys(els).forEach(function (k) { els[k].disabled = true; }); btn.hidden = true; })
          .catch(function (e2) { err.textContent = e2 && e2.message ? e2.message : "Something went wrong. Please try again."; err.hidden = false; btn.disabled = false; });
      });
      msgs.appendChild(card); scroll(); var first = card.querySelector("input,textarea"); if (first) first.focus();
    }
    var ORDER_FIELDS = [{ name: "ref", label: "Order reference (like OR-2026-0001)", required: true, max: 20, autocomplete: "off" }, { name: "phone", label: "Phone number used on the order", required: true, type: "tel", max: 25, autocomplete: "tel", inputmode: "tel" }];

    function trackFlow() {
      bubble("user", "Track my order");
      formCard("Track my order", ORDER_FIELDS, "Check my order", function (v) {
        return postJson("/api/public/orders/lookup", v).then(function (r) {
          var o = r.order; var lines = ["**Order " + o.ref + "**", ORDER_STATUS[o.status] || o.status, "Payment: " + (PAY_STATUS[o.payment_status] || o.payment_status), ""];
          o.items.forEach(function (i) { lines.push(i.quantity + " " + i.unit + " " + i.name); });
          lines.push("", "Total: " + moneyText(o.totals) + (o.needs_quote ? " (REAP will confirm the price of some items)" : ""));
          bubble("assistant", lines.join("\n"));
        });
      });
    }
    function payFlow() {
      bubble("user", "Pay for my order");
      formCard("Pay for my order", ORDER_FIELDS, "Continue", function (v) {
        return postJson("/api/public/orders/payment/options", v).then(function (r) {
          var pay = r.payment;
          if (!pay.ready) { bubble("assistant", pay.message); return; }
          bubble("assistant", "**Order " + r.order.ref + "**\nAmount to pay: " + moneyText(pay.amount_due) + "\nHow would you like to pay?");
          var row = el("div", "chat-methods");
          pay.methods.forEach(function (m) {
            var b = el("button", "chat-chip", m.label); b.type = "button";
            b.addEventListener("click", function () {
              row.remove(); bubble("user", m.label);
              postJson("/api/public/orders/payment/method", { ref: v.ref, phone: v.phone, method_id: m.id }).then(function () {
                bubble("assistant", "**" + m.label + "**\n" + m.instructions + "\n\nAmount: " + moneyText(pay.amount_due) + "\nPlease use your order reference " + r.order.ref + " as the payment note if you can.");
                if (m.type === "cash") { bubble("assistant", "REAP will mark your order as paid when your cash is received."); return; }
                bubble("assistant", "After you have paid, send me the payment reference (the transaction ID from your message or receipt) here:");
                formCard("Payment reference", [{ name: "reference", label: "Transaction reference / ID", required: true, max: 60, autocomplete: "off" }, { name: "amount", label: "Amount you paid (optional)", type: "number", max: 12, inputmode: "decimal" }], "Send reference", function (p) {
                  return postJson("/api/public/orders/payment/reference", { ref: v.ref, phone: v.phone, method_id: m.id, reference: p.reference, amount: p.amount ? Number(p.amount) : undefined }).then(function (d) {
                    bubble("assistant", d.message + " You can use \u201cTrack my order\u201d any time to see when it is confirmed.");
                  });
                });
              }).catch(function (e) { bubble("assistant", e.message || "Sorry, that didn't work. Please try again."); });
            });
            row.appendChild(b);
          });
          msgs.appendChild(row); scroll();
        });
      });
    }
    function teamFlow() {
      bubble("user", "Ask the team");
      formCard("Message the REAP team", [{ name: "name", label: "Your name", required: true, max: 80, autocomplete: "name" }, { name: "phone", label: "Phone or WhatsApp number", required: true, type: "tel", max: 25, autocomplete: "tel", inputmode: "tel" }, { name: "message", label: "Your message", required: true, multiline: true, max: 1000 }], "Send message", function (v) {
        return postJson("/api/public/enquiries", { name: v.name, phone: v.phone, message: v.message, topic: "Chat" }).then(function () { bubble("assistant", "Thank you. The REAP team has your message and will contact you."); });
      });
    }
    [["Track my order", trackFlow], ["Pay for my order", payFlow], ["Ask the team", teamFlow]].forEach(function (c) { var b = el("button", "chat-chip chat-chip--action", c[0]); b.type = "button"; b.addEventListener("click", c[1]); chips.appendChild(b); });
    var browse = el("a", "chat-chip", "Browse products"); browse.href = (location.pathname.indexOf("/blog/") >= 0 ? "../" : "") + "farm-products.html"; chips.appendChild(browse);
    ["What do you sell?", "How do I order?"].forEach(function (q) { var c = el("button", "chat-chip", q); c.type = "button"; c.addEventListener("click", function () { ask(q); }); chips.appendChild(c); });

    function ask(text) {
      text = String(text || "").trim(); if (!text || chat.busy) return;
      hideChips(); chat.msgs.push({ role: "user", content: text }); bubble("user", text); chat.busy = true; send.disabled = true; input.value = ""; showTyping(true); persist();
      postJson("/api/chat", { message: text, conversation_id: chat.id || undefined }).then(function (r) { chat.id = r.conversation_id || chat.id; chat.msgs.push({ role: "assistant", content: r.reply }); return { text: r.reply, ok: true }; })
        .catch(function (e) { var m = e.status ? e.message : "I couldn't reach the assistant. Please try again, or message us on WhatsApp."; chat.msgs.push({ role: "assistant", content: m, err: true }); return { text: m, ok: false }; })
        .then(function (reply) { chat.busy = false; send.disabled = false; showTyping(false); bubble("assistant", reply.text, reply.ok); persist(); input.focus(); });
    }
    /* ----- spoken questions: record, turn into words, let the visitor check them, then send ----- */
    if (mic) {
      var rec = null, recTimer = null, chunks = [];
      var setMic = function (state, label) { mic.classList.toggle("is-rec", state === "rec"); mic.disabled = state === "busy"; mic.textContent = state === "rec" ? "\u23F9" : state === "busy" ? "\u2026" : "\uD83C\uDFA4"; if (label) input.placeholder = label; };
      var IDLE = input.placeholder;
      var finish = function (type) {
        var blob = new Blob(chunks, { type: type || "audio/webm" }); chunks = []; setMic("busy", "Writing down what you said\u2026");
        fetch(API + "/api/public/transcribe", { method: "POST", headers: { "Content-Type": blob.type || "audio/webm" }, body: blob })
          .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) throw new Error(d.error || "I couldn't understand that. Please type your question."); return d.text; }); })
          .then(function (t) { input.value = t; input.focus(); setMic("idle", "Check your question, then press Send"); })
          .catch(function (e) { setMic("idle", IDLE); bubble("assistant", e.message); });
      };
      mic.addEventListener("click", function () {
        if (rec) { clearTimeout(recTimer); rec.stop(); return; }
        navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
          var types = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"], type = "";
          for (var i = 0; i < types.length; i++) { if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(types[i])) { type = types[i]; break; } }
          rec = type ? new MediaRecorder(stream, { mimeType: type }) : new MediaRecorder(stream); chunks = [];
          rec.addEventListener("dataavailable", function (e) { if (e.data && e.data.size) chunks.push(e.data); });
          rec.addEventListener("stop", function () { var t = rec.mimeType || type; rec = null; stream.getTracks().forEach(function (tr) { tr.stop(); }); finish(t); });
          rec.start(); setMic("rec", "Listening\u2026 press the square to stop");
          recTimer = setTimeout(function () { if (rec) rec.stop(); }, 45000);
        }).catch(function () { bubble("assistant", "I can't use the microphone. Please allow microphone access in your browser, or type your question."); });
      });
    }
    form.addEventListener("submit", function (e) { e.preventDefault(); ask(input.value); if (mic) input.placeholder = "Ask a question\u2026"; });
    input.addEventListener("keydown", function (e) { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(input.value); } });
    function toggle(force) {
      open = typeof force === "boolean" ? force : !open; panel.hidden = !open; launcher.hidden = open && window.innerWidth < 640; launcher.setAttribute("aria-expanded", String(open));
      if (open) { if (!msgs.childNodes.length) renderAll(); setTimeout(function () { input.focus(); }, 50); } else launcher.focus();
    }
    launcher.addEventListener("click", function () { toggle(true); }); close.addEventListener("click", function () { toggle(false); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && open) toggle(false); });
    window.REAP_CHAT = { open: function () { toggle(true); }, ask: function (q) { toggle(true); ask(q); } };
  }

  function start() {
    loadProducts();
    getJson("/api/public/config").then(function (conf) { if (conf.chat_enabled) buildWidget(conf); }).catch(function () { /* no chat if the server is unreachable */ });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
