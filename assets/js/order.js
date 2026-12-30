/* REAP Farm & Products: order request list (cart) and order sending.
   No payment is taken online. The list is kept in this browser until it is sent or cleared.

   TWO MODES
   1. Store server connected (assets/js/store-config.js has an "api" address):
      the order is saved in the REAP Store, the customer gets an order reference, and can also
      message REAP on WhatsApp about it. Prices are always set by the server.
   2. Not connected: the order opens in WhatsApp (or email / a form service), as configured below.

   Settings for mode 2 (checked in this order). With none set, the page shows the list to copy.
     endpoint        a form service URL. If main.js has FORM_ENDPOINT set, that is used when empty.
     whatsappNumber  international format, digits only (currently set, so orders go to WhatsApp)
     email           an address that receives orders by the customer's email app            */
(function () {
  "use strict";
  var CONFIG = { endpoint: "", whatsappNumber: "231778956979", email: "" };

  var KEY = "reap.orderRequest.v2";
  var memory = [];

  function load() {
    try {
      var raw = window.localStorage.getItem(KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.filter(function (i) { return i && i.id && i.name && i.qty > 0; }) : [];
    } catch (e) { return memory.slice(); }
  }
  function save(items) {
    memory = items.slice();
    try { window.localStorage.setItem(KEY, JSON.stringify(items)); } catch (e) { /* private mode: keep in memory */ }
  }
  function total(items) { return items.reduce(function (n, i) { return n + i.qty; }, 0); }
  function updateCounts() {
    var n = total(load());
    Array.prototype.forEach.call(document.querySelectorAll("[data-cart-count]"), function (el) { el.textContent = n; });
  }
  function setQty(id, qty, details) {
    var items = load(), pos = -1;
    items.forEach(function (i, n) { if (i.id === id) pos = n; });
    qty = Math.min(qty, 999);
    if (pos >= 0) { if (qty > 0) items[pos].qty = qty; else items.splice(pos, 1); }
    else if (qty > 0 && details) items.push({ id: id, name: details.name, unit: details.unit, img: details.img || "", qty: qty });
    save(items);
  }
  function qtyOf(id) {
    var f = load().filter(function (i) { return i.id === id; })[0];
    return f ? f.qty : 0;
  }
  var storeApi = function () { return (window.REAP_STORE && window.REAP_STORE.api) || ""; };

  /* ---------- products page ---------- */
  document.addEventListener("click", function (e) {
    var add = e.target.closest("[data-add]");
    if (add && !add.disabled) {
      var id = add.getAttribute("data-add");
      var details = { name: add.getAttribute("data-name") || id, unit: add.getAttribute("data-unit") || "each", img: add.getAttribute("data-img") || "" };
      setQty(id, qtyOf(id) + 1, details);
      updateCounts();
      var live = document.getElementById("cart-live");
      if (live) live.textContent = details.name + " added. " + total(load()) + " items in your order request.";
      var old = add.getAttribute("data-label") || add.textContent;
      add.setAttribute("data-label", old);
      add.textContent = "Added \u2713";
      window.setTimeout(function () { add.textContent = old; }, 1200);
    }
    var chip = e.target.closest("[data-filter]");
    if (chip) {
      var f = chip.getAttribute("data-filter");
      Array.prototype.forEach.call(document.querySelectorAll("[data-filter]"), function (c) {
        var on = c === chip; c.classList.toggle("is-on", on); c.setAttribute("aria-pressed", String(on));
      });
      Array.prototype.forEach.call(document.querySelectorAll("#product-grid .farm-card[data-cat]"), function (card) {
        card.hidden = !(f === "all" || card.getAttribute("data-cat") === f);
      });
      var more = document.querySelector("#product-grid .farm-card--more");
      if (more) more.hidden = f !== "all";
    }
  });

  /* ---------- order page ---------- */
  var app = document.getElementById("order-app");
  updateCounts();
  if (!app) return;

  var listEl = document.getElementById("order-items");
  var form = document.getElementById("order-form");
  var statusEl = form.querySelector(".order-status");
  var fallback = document.getElementById("order-fallback");
  var textEl = document.getElementById("order-text");

  function say(msg, kind) { statusEl.textContent = msg; statusEl.className = "order-status" + (kind ? " is-" + kind : ""); }
  function fullUrl(p) { return window.REAP_STORE && window.REAP_STORE.url ? window.REAP_STORE.url(p) : p; }

  function render() {
    var items = load();
    listEl.innerHTML = "";
    if (!items.length) {
      var p = document.createElement("p"); p.className = "order-empty";
      p.innerHTML = 'Your order request is empty. <a href="farm-products.html">Choose products</a>.';
      listEl.appendChild(p);
    }
    items.forEach(function (it) {
      var row = document.createElement("div"); row.className = "order-item";
      var img = document.createElement("img"); img.src = fullUrl(it.img) || ""; img.alt = ""; if (!it.img) img.style.visibility = "hidden"; row.appendChild(img);
      var t = document.createElement("div"); t.className = "order-item__t";
      var b = document.createElement("b"); b.textContent = it.name; t.appendChild(b);
      var s = document.createElement("small"); s.textContent = "Per " + it.unit; t.appendChild(s); row.appendChild(t);
      var q = document.createElement("div"); q.className = "order-qty";
      var minus = document.createElement("button"); minus.type = "button"; minus.textContent = "\u2212"; minus.setAttribute("aria-label", "One less " + it.name);
      var num = document.createElement("span"); num.textContent = it.qty;
      var plus = document.createElement("button"); plus.type = "button"; plus.textContent = "+"; plus.setAttribute("aria-label", "One more " + it.name);
      minus.addEventListener("click", function () { setQty(it.id, it.qty - 1); updateCounts(); render(); });
      plus.addEventListener("click", function () { setQty(it.id, it.qty + 1); updateCounts(); render(); });
      q.appendChild(minus); q.appendChild(num); q.appendChild(plus); row.appendChild(q);
      var rm = document.createElement("button"); rm.type = "button"; rm.className = "order-remove"; rm.textContent = "\u00d7";
      rm.setAttribute("aria-label", "Remove " + it.name);
      rm.addEventListener("click", function () { setQty(it.id, 0); updateCounts(); render(); });
      row.appendChild(rm);
      listEl.appendChild(row);
    });
  }

  document.getElementById("order-clear").addEventListener("click", function () {
    save([]); updateCounts(); render(); fallback.hidden = true; say("");
  });
  document.getElementById("order-copy").addEventListener("click", function () {
    textEl.select();
    var done = function () { say("Order list copied. Paste it into a message to REAP.", "ok"); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(textEl.value).then(done, function () { document.execCommand("copy"); done(); });
    else { document.execCommand("copy"); done(); }
  });

  function field(n) { return (form.elements[n] && form.elements[n].value || "").trim(); }

  function buildMessage(items, ref) {
    var lines = [ref ? "Order request " + ref + " from the REAP website" : "New order request from the REAP website", ""];
    lines.push("Name: " + field("name"));
    lines.push("Phone / WhatsApp: " + field("phone"));
    if (field("email")) lines.push("Email: " + field("email"));
    lines.push("Customer type: " + field("customer_type"));
    lines.push("Delivery or collection: " + form.querySelector('input[name="delivery"]:checked').value);
    if (field("address")) lines.push("Address or landmark: " + field("address"));
    lines.push("Needed: " + field("when"));
    if (field("call_time")) lines.push("Best time to call: " + field("call_time"));
    lines.push("", "Items:");
    items.forEach(function (it) { lines.push("- " + it.qty + " x " + it.name + " (per " + it.unit + ")"); });
    if (field("notes")) lines.push("", "Notes: " + field("notes"));
    return lines.join("\n");
  }

  /* Mode 2: no store server. Send by form service, WhatsApp or email, or show the list to copy. */
  function sendWithoutStore(items) {
    var message = buildMessage(items);
    var endpoint = CONFIG.endpoint || (typeof FORM_ENDPOINT !== "undefined" ? FORM_ENDPOINT : "");
    if (endpoint) {
      var data = new FormData(form);
      data.append("form", "order-request"); data.append("items", message);
      say("Sending\u2026");
      fetch(endpoint, { method: "POST", body: data, headers: { Accept: "application/json" } })
        .then(function (r) { if (!r.ok) throw new Error(r.status); save([]); updateCounts(); render(); form.reset(); say("Thank you. Your order request was sent. The REAP team will contact you to confirm.", "ok"); })
        .catch(function () { say("Sorry, something went wrong. Please try again, or copy your list and contact REAP.", "error"); textEl.value = message; fallback.hidden = false; });
      return;
    }
    if (CONFIG.whatsappNumber) {
      window.open("https://wa.me/" + CONFIG.whatsappNumber.replace(/\D/g, "") + "?text=" + encodeURIComponent(message), "_blank", "noopener");
      say("Your order list is ready in WhatsApp. Press send there to finish.", "ok");
      return;
    }
    if (CONFIG.email) {
      window.location.href = "mailto:" + CONFIG.email + "?subject=" + encodeURIComponent("Order request from the REAP website") + "&body=" + encodeURIComponent(message);
      say("Your order list is ready in your email app. Press send there to finish.", "ok");
      return;
    }
    textEl.value = message; fallback.hidden = false;
    say("Online ordering is not switched on yet, so your request was not sent. Copy your list below and send it to REAP, or contact us.", "error");
  }

  /* Mode 1: store server. The order is saved there and the customer gets a reference. */
  function showDone(order, whatsapp, customerName) {
    var box = document.createElement("div"); box.className = "order-done"; box.setAttribute("role", "status");
    var h = document.createElement("h2"); h.textContent = "Thank you" + (customerName ? ", " + customerName.split(" ")[0] : "") + ". Your order request is in."; box.appendChild(h);
    var p0 = document.createElement("p"); p0.textContent = "Your order reference:"; box.appendChild(p0);
    var ref = document.createElement("div"); ref.className = "order-done__ref"; ref.textContent = order.ref; box.appendChild(ref);
    var totals = Object.keys(order.totals || {}).map(function (c) { return c + " " + Number(order.totals[c]).toFixed(2); }).join(" + ");
    var p1 = document.createElement("p");
    p1.textContent = (totals ? "Estimated total: " + totals + (order.needs_quote ? " plus items priced on confirmation. " : ". ") : (order.needs_quote ? "The price will be confirmed by REAP. " : "")) +
      "REAP will confirm availability, price and delivery with you first. Payment details are shared after that. Keep this reference: with the phone number you used, you can check your order any time.";
    box.appendChild(p1);
    var number = String(whatsapp || CONFIG.whatsappNumber || "").replace(/\D/g, "");
    if (number) {
      var wa = document.createElement("a"); wa.className = "btn"; wa.target = "_blank"; wa.rel = "noopener";
      wa.href = "https://wa.me/" + number + "?text=" + encodeURIComponent("Hello REAP, I just placed order " + order.ref + (customerName ? " (" + customerName + ")" : "") + " on the website.");
      wa.textContent = "Message REAP on WhatsApp"; box.appendChild(wa);
    }
    var tr = document.createElement("a"); tr.className = "btn btn--light"; tr.href = "track-order.html?ref=" + encodeURIComponent(order.ref); tr.textContent = "Track this order"; box.appendChild(tr);
    var back = document.createElement("a"); back.className = "btn btn--light"; back.href = "farm-products.html"; back.textContent = "Back to products"; box.appendChild(back);
    form.hidden = true; app.parentNode.insertBefore(box, app); box.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function sendToStore(items) {
    // Items added while the store server was unreachable use the website's built-in product ids.
    // The server can't price those, so send the whole order by WhatsApp instead of failing.
    var good = items.filter(function (i) { return /^\d+$/.test(i.id); });
    if (good.length !== items.length) { sendWithoutStore(items); return; }
    var name = field("name");
    var body = {
      customer: { name: name, phone: field("phone"), email: field("email"), type: field("customer_type") },
      delivery: { method: form.querySelector('input[name="delivery"]:checked').value.indexOf("Collect") === 0 ? "pickup" : "delivery", address: field("address"), when: field("when"), call_time: field("call_time") },
      notes: field("notes"),
      items: good.map(function (i) { return { product_id: Number(i.id), quantity: i.qty }; })
    };
    say("Sending\u2026");
    fetch(storeApi() + "/api/public/orders", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, status: r.status, data: d }; }); })
      .then(function (res) {
        if (!res.ok) { say(res.data.error || "Sorry, we couldn't send your order. Please try again.", "error"); return; }
        save([]); updateCounts(); render(); showDone(res.data.order, res.data.whatsapp_number, name);
      })
      .catch(function () {
        // The store server could not be reached: fall back to WhatsApp so the customer is never stuck.
        say("We couldn't reach the store just now. Sending your order by WhatsApp instead.", "error");
        sendWithoutStore(items);
      });
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    fallback.hidden = true;
    var items = load();
    var bad = [];
    ["name", "phone"].forEach(function (n) {
      var el = form.elements[n]; var ok = el.value.trim().length >= (n === "phone" ? 6 : 2);
      el.classList.toggle("is-invalid", !ok); if (!ok) bad.push(el);
    });
    if (!items.length) { say("Please add at least one product to your order request.", "error"); return; }
    if (bad.length) { say("Please fill in your name and a phone or WhatsApp number.", "error"); bad[0].focus(); return; }
    if (storeApi()) sendToStore(items); else sendWithoutStore(items);
  });

  render();
})();
