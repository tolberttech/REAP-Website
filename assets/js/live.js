/* Live parts of the website that come from the REAP server: Staff Login, news and events, page text,
   order tracking. Does nothing unless assets/js/store-config.js has an "api" address, so the website never shows dead links. */
(function () {
  "use strict";
  var API = (window.REAP_STORE && window.REAP_STORE.api) || "";
  var root = /\/blog\/[^/]*$/.test(location.pathname) ? "../" : "";
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = text; return e; }
  function link(href, cls, text) { var a = el("a", cls, text); a.href = href; return a; }
  function call(path, body) {
    return fetch(API + "/api" + path, body ? { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) } : { headers: { Accept: "application/json" } })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) { var e = new Error(d.error || "Sorry, something went wrong. Please try again."); e.known = !!d.error; throw e; } return d; }); });
  }
  function why(e) { return e.known ? e.message : "We couldn't reach REAP just now. Please try again, or contact us on WhatsApp."; }
  function day(s) { var d = new Date(s.length === 10 ? s + "T12:00:00" : s); return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }); }
  function paragraphs(box, text) { String(text || "").split(/\n\s*\n/).forEach(function (t) { if (t.trim()) { var p = el("p", "", t.trim()); p.style.whiteSpace = "pre-line"; box.appendChild(p); } }); }
  function money(t) { return Object.keys(t || {}).map(function (c) { return c + " " + Number(t[c]).toFixed(2); }).join(" + "); }

  var story = document.getElementById("story"), track = document.getElementById("track-app");
  if (!API) {
    if (story) { story.textContent = ""; story.appendChild(el("h1", "", "This story isn't available")); story.appendChild(link("blog.html", "", "See all posts")); }
    if (track) { track.textContent = ""; var off = el("div", "order-panel"); off.appendChild(el("h2", "", "Ask REAP about your order")); var offP = el("p", "", "Online order tracking isn't switched on yet. Send us your name and what you ordered, and the team will tell you where it is. "); offP.appendChild(link("contact.html", "", "Contact REAP")); off.appendChild(offP); track.appendChild(off); }
    return;
  }

  /* ---------- Staff Login beside Donate, Track an order in the menu footer ---------- */
  var donate = document.querySelector(".header-donate");
  if (donate) {
    var actions = el("div", "header-actions"); donate.parentNode.insertBefore(actions, donate);
    actions.appendChild(link((window.REAP_STORE.portal || API + "/portal/"), "btn header-staff", "Staff Login")); actions.appendChild(donate);
    document.querySelector(".site-header").classList.add("has-staff");
  }
  var foot = document.querySelector(".site-footer p");
  if (foot) { foot.appendChild(document.createTextNode(" \u00b7 ")); foot.appendChild(link(root + "track-order.html", "", "Track an order")); }
  Array.prototype.forEach.call(document.querySelectorAll("[data-track-link]"), function (e) { e.hidden = false; });

  /* ---------- page text and notice bar ---------- */
  call("/public/texts").then(function (r) {
    var t = r.texts || {}, page = location.pathname.split("/").pop() || "index.html";
    function set(sel, v) { var e = v && document.querySelector(sel); if (e) { e.textContent = v; e.style.whiteSpace = "pre-line"; } }
    if (t.notice) { var bar = el("div", "site-notice", t.notice); bar.setAttribute("role", "note"); var head = document.querySelector(".site-header"); head.parentNode.insertBefore(bar, head); }
    if (page === "index.html") set(".intro", t.home_intro);
    if (page === "farm-products.html") set(".farm-head h1 + p", t.farm_intro);
    if (page === "contact.html") { set(".contact .tagline", t.contact_intro); if (t.contact_details) { var c = el("div", "contact-details"); paragraphs(c, t.contact_details); document.querySelector(".contact .container").appendChild(c); } }
  }).catch(function () { /* the page keeps its own text */ });

  /* ---------- news and events ---------- */
  var KIND = { news: "News", story: "Impact story", event: "Event", notice: "Notice", press: "Press release" };
  function tile(p) {
    var a = link("story.html?id=" + p.id, "post-tile"); if (p.image) { var i = el("img"); i.src = window.REAP_STORE.url ? window.REAP_STORE.url(p.image) : API + p.image; i.alt = ""; i.loading = "lazy"; a.appendChild(i); }
    a.appendChild(el("span", "post-tile__kind", KIND[p.kind] + (p.event_date ? ", " + day(p.event_date) : ""))); a.appendChild(el("h3", "", p.title)); return a;
  }
  var grid = document.querySelector(".post-grid");
  if (grid || document.querySelector("[data-calendar]")) call("/public/posts").then(function (r) {
    var posts = r.posts || [], home = !!document.querySelector(".latest"), n = new Date(), today = n.getFullYear() + "-" + ("0" + (n.getMonth() + 1)).slice(-2) + "-" + ("0" + n.getDate()).slice(-2);
    if (grid) {
      var shown = home ? posts.filter(function (p) { return p.kind !== "event"; }).slice(0, 3) : posts;
      shown.slice().reverse().forEach(function (p) { grid.insertBefore(tile(p), grid.firstChild); });
      if (home && shown.length) while (grid.children.length > 3) grid.removeChild(grid.lastChild);
    }
    var events = posts.filter(function (p) { return p.kind === "event" && p.event_date; }).sort(function (a, b) { return a.event_date < b.event_date ? -1 : 1; });
    if (window.REAP_CALENDAR) window.REAP_CALENDAR(events);
    var cal = document.querySelector("[data-calendar]"), next = events.filter(function (e) { return e.event_date >= today; }).slice(0, 5);
    if (cal && next.length) { var ul = el("ul", "event-list"); next.forEach(function (e) { var li = el("li"); li.appendChild(el("b", "", day(e.event_date))); var d = el("div"); d.appendChild(link("story.html?id=" + e.id, "", e.title)); if (e.event_place) d.appendChild(el("span", "", e.event_place)); li.appendChild(d); ul.appendChild(li); }); cal.appendChild(ul); }
  }).catch(function () { /* the page keeps its own posts */ });

  if (story) call("/public/posts/" + encodeURIComponent(new URLSearchParams(location.search).get("id") || "0")).then(function (r) {
    var p = r.post; story.textContent = ""; document.title = p.title + " | REAP";
    var meta = el("div", "post-meta"); meta.appendChild(el("span", "", KIND[p.kind])); if (p.published_at) meta.appendChild(document.createTextNode(" \u00b7 " + day(p.published_at))); story.appendChild(meta); story.appendChild(el("h1", "", p.title));
    if (p.event_date) story.appendChild(el("p", "story-when", day(p.event_date) + (p.event_place ? ", " + p.event_place : "")));
    if (p.image) { var i = el("img", "story-photo"); i.src = API + p.image; i.alt = ""; story.appendChild(i); }
    var b = el("div", "post-body"); paragraphs(b, p.body); story.appendChild(b);
  }).catch(function (e) { story.textContent = ""; story.appendChild(el("h1", "", "This story isn't available")); story.appendChild(el("p", "", why(e))); });

  /* ---------- partners who agreed to be named ---------- */
  var partners = document.getElementById("partner-list");
  if (partners) call("/public/partners").then(function (r) {
    var ul = partners.querySelector("ul"), TYPE = { donor: "Donor", partner: "Partner", government: "Government", church: "Church", individual: "Individual" };
    (r.partners || []).forEach(function (p) { var li = el("li"); li.appendChild(el("b", "", p.name)); li.appendChild(el("span", "", TYPE[p.kind] || "")); ul.appendChild(li); });
    partners.hidden = !(r.partners || []).length;
  }).catch(function () { /* the page stands without the list */ });

  /* ---------- order tracking and payment reference ---------- */
  if (!track) return;
  var STEPS = [["received", "Request received"], ["confirmed", "Confirmed by REAP"], ["preparing", "Being prepared"], ["ready", "Ready"], ["dispatched", "On the way"], ["delivered", "Delivered"]];
  var PAY = { unpaid: "Not paid yet", awaiting_payment: "Waiting for your payment", pending_confirmation: "REAP is checking your payment", pay_on_delivery: "You pay when you receive it", paid: "Paid", refund_due: "REAP will pay you back", refunded: "Paid back" };
  var form = document.getElementById("track-form"), say = form.querySelector(".order-status"), out = document.getElementById("track-result"), who;
  function show(o) {
    out.textContent = ""; var box = el("div", "order-panel"); box.appendChild(el("h2", "", "Order " + o.ref)); out.appendChild(box);
    if (o.status === "cancelled") box.appendChild(el("p", "", "This order was cancelled. Contact REAP if that's a surprise."));
    else { var steps = STEPS.filter(function (s) { return !(o.delivery_method === "pickup" && s[0] === "dispatched"); }), at = steps.map(function (s) { return s[0]; }).indexOf(o.status), ol = el("ol", "track-steps"); steps.forEach(function (s, i) { var li = el("li", i < at || o.status === "delivered" ? "is-done" : i === at ? "is-now" : "", o.delivery_method === "pickup" && s[0] === "ready" ? "Ready to collect" : o.delivery_method === "pickup" && s[0] === "delivered" ? "Collected" : s[1]); if (i === at) li.setAttribute("aria-current", "step"); ol.appendChild(li); }); box.appendChild(ol); }
    var ul = el("ul", "track-items"); o.items.forEach(function (i) { ul.appendChild(el("li", "", i.quantity + " \u00d7 " + i.name + " (" + i.unit + ")")); }); box.appendChild(ul);
    box.appendChild(el("p", "", "Total: " + (o.needs_quote ? "REAP will confirm the price" : money(o.totals)))); box.appendChild(el("p", "", "Payment: " + (PAY[o.payment_status] || o.payment_status)));
    if (o.status !== "cancelled" && ["unpaid", "awaiting_payment"].indexOf(o.payment_status) >= 0) call("/public/orders/payment/options", who).then(function (r) { pay(r.payment); }).catch(function () { /* status is still shown */ });
  }
  function pay(p) {
    var box = el("div", "order-panel"); box.appendChild(el("h2", "", "Pay for this order")); out.appendChild(box); if (!p.ready) { box.appendChild(el("p", "", p.message)); return; }
    box.appendChild(el("p", "", "Pay " + money(p.amount_due) + " in one of these ways. REAP confirms every payment itself."));
    p.methods.forEach(function (m) {
      var d = el("details", "track-pay"), s = el("summary", "", m.label), msg = el("p", "order-status"); msg.setAttribute("role", "status"); d.appendChild(s); var t = el("p", "", m.instructions); t.style.whiteSpace = "pre-line"; d.appendChild(t);
      function send(b, path, extra) { b.disabled = true; call(path, Object.assign({ method_id: m.id }, who, extra)).then(function (r) { msg.className = "order-status is-ok"; msg.textContent = r.message || "Thank you. REAP has noted how you'll pay."; }).catch(function (e) { msg.className = "order-status is-error"; msg.textContent = why(e); b.disabled = false; }); }
      if (m.type === "cash" || /cash/i.test(m.id)) { var c = el("button", "btn-sm", "I'll pay this way"); c.type = "button"; c.onclick = function () { send(c, "/public/orders/payment/method"); }; d.appendChild(c); }
      else { var f = el("div", "of-field"), lab = el("label", "", "Payment reference or transaction number"), i = el("input"), b = el("button", "btn-sm", "I have paid"); i.id = "ref-" + m.id; i.maxLength = 80; lab.htmlFor = i.id; b.type = "button"; b.onclick = function () { if (!i.value.trim()) { i.focus(); return; } send(b, "/public/orders/payment/reference", { reference: i.value.trim() }); }; f.appendChild(lab); f.appendChild(i); d.appendChild(f); d.appendChild(b); }
      d.appendChild(msg); box.appendChild(d);
    });
  }
  form.addEventListener("submit", function (e) {
    e.preventDefault(); who = { ref: form.elements.ref.value.trim(), phone: form.elements.phone.value.trim() }; out.textContent = ""; if (!who.ref || !who.phone) { say.className = "order-status is-error"; say.textContent = "Enter your order number and the phone number you used."; return; }
    say.className = "order-status"; say.textContent = "Looking\u2026"; call("/public/orders/lookup", who).then(function (r) { say.textContent = ""; show(r.order); }).catch(function (x) { say.className = "order-status is-error"; say.textContent = why(x); });
  });
  var given = new URLSearchParams(location.search).get("ref"); if (given) form.elements.ref.value = given;
})();
