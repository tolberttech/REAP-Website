/* REAP Farm & Products: order request list (cart) and order sending.
   No payment is taken online. The list is kept in this browser until it is sent or cleared.

   HOW ORDERS REACH REAP
   Fill in ONE of these (checked in this order). With none set, the page shows the order list
   so the customer can copy it, and tells them ordering is not switched on yet.
     endpoint        a form service URL (for example Formspree). If main.js has FORM_ENDPOINT
                     set, that is used when this is empty.
     whatsappNumber  international format, digits only, for example "231XXXXXXXXX"
     email           an address that receives orders by the customer's email app            */
(function () {
  "use strict";
  var CONFIG = { endpoint: "", whatsappNumber: "231778956979", email: "" };

  /* Products that can be ordered. Keep in step with the cards on farm-products.html. */
  var CATALOG = {
    "cabbage": { name: "Cabbage", unit: "head", img: "assets/img/products/cabbage.jpg" },
    "banana-plantain": { name: "Banana & plantain", unit: "bunch", img: "assets/img/products/banana-plantain.jpg" },
    "garden-vegetables": { name: "Garden vegetables", unit: "bundle", img: "assets/img/products/garden-vegetables.jpg" },
    "pigs": { name: "Pigs and pork", unit: "kg", img: "assets/img/products/pigs.jpg" },
    "fish": { name: "Fish", unit: "kg", img: "assets/img/products/fish-ponds.jpg" }
  };

  var KEY = "reap.orderRequest.v1";
  var memory = [];

  function load() {
    try {
      var raw = window.localStorage.getItem(KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.filter(function (i) { return CATALOG[i.id] && i.qty > 0; }) : [];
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
  function setQty(id, qty) {
    var items = load(), pos = -1;
    items.forEach(function (i, n) { if (i.id === id) pos = n; });
    qty = Math.min(qty, 999);
    if (pos >= 0) { if (qty > 0) items[pos].qty = qty; else items.splice(pos, 1); }
    else if (qty > 0) items.push({ id: id, qty: qty });
    save(items);
  }
  function qtyOf(id) {
    var f = load().filter(function (i) { return i.id === id; })[0];
    return f ? f.qty : 0;
  }

  /* ---------- products page ---------- */
  document.addEventListener("click", function (e) {
    var add = e.target.closest("[data-add]");
    if (add) {
      var id = add.getAttribute("data-add");
      if (!CATALOG[id]) return;
      setQty(id, qtyOf(id) + 1);
      updateCounts();
      var live = document.getElementById("cart-live");
      if (live) live.textContent = CATALOG[id].name + " added. " + total(load()) + " items in your order request.";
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

  function render() {
    var items = load();
    listEl.innerHTML = "";
    if (!items.length) {
      var p = document.createElement("p"); p.className = "order-empty";
      p.innerHTML = 'Your order request is empty. <a href="farm-products.html">Choose products</a>.';
      listEl.appendChild(p);
    }
    items.forEach(function (it) {
      var c = CATALOG[it.id];
      var row = document.createElement("div"); row.className = "order-item";
      var img = document.createElement("img"); img.src = c.img; img.alt = ""; row.appendChild(img);
      var t = document.createElement("div"); t.className = "order-item__t";
      var b = document.createElement("b"); b.textContent = c.name; t.appendChild(b);
      var s = document.createElement("small"); s.textContent = "Per " + c.unit; t.appendChild(s); row.appendChild(t);
      var q = document.createElement("div"); q.className = "order-qty";
      var minus = document.createElement("button"); minus.type = "button"; minus.textContent = "\u2212"; minus.setAttribute("aria-label", "One less " + c.name);
      var num = document.createElement("span"); num.textContent = it.qty;
      var plus = document.createElement("button"); plus.type = "button"; plus.textContent = "+"; plus.setAttribute("aria-label", "One more " + c.name);
      minus.addEventListener("click", function () { setQty(it.id, it.qty - 1); updateCounts(); render(); });
      plus.addEventListener("click", function () { setQty(it.id, it.qty + 1); updateCounts(); render(); });
      q.appendChild(minus); q.appendChild(num); q.appendChild(plus); row.appendChild(q);
      var rm = document.createElement("button"); rm.type = "button"; rm.className = "order-remove"; rm.textContent = "\u00d7";
      rm.setAttribute("aria-label", "Remove " + c.name);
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

  function buildMessage(items) {
    var lines = ["New order request from the REAP website", ""];
    lines.push("Name: " + field("name"));
    lines.push("Phone / WhatsApp: " + field("phone"));
    if (field("email")) lines.push("Email: " + field("email"));
    lines.push("Customer type: " + field("customer_type"));
    lines.push("Delivery or collection: " + form.querySelector('input[name="delivery"]:checked').value);
    if (field("address")) lines.push("Address or landmark: " + field("address"));
    lines.push("Needed: " + field("when"));
    if (field("call_time")) lines.push("Best time to call: " + field("call_time"));
    lines.push("", "Items:");
    items.forEach(function (it) { lines.push("- " + it.qty + " x " + CATALOG[it.id].name + " (per " + CATALOG[it.id].unit + ")"); });
    if (field("notes")) lines.push("", "Notes: " + field("notes"));
    return lines.join("\n");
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
  });

  render();
})();
