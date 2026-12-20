# REAP Website

Static rebuild of [reapwestafrica.org](https://www.reapwestafrica.org), the website of
Restoration of Educational Advancement Programs (REAP), Bentol City, Liberia.

Plain HTML, CSS and JavaScript — no build step and no dependencies. It can be hosted on
any static host (GitHub Pages, Netlify, Cloudflare Pages, or regular web hosting).

## Preview locally

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000.

## Pages

| Page | File | Original URL |
|---|---|---|
| Home | `index.html` | `/` |
| Founder & History | `founder-history.html` | `/about-5` |
| Mission & Vision | `mission-vision.html` | `/general-4` |
| Core Values & Target | `core-values.html` | `/copy-of-mission-vision` |
| Gallery | `gallery.html` | `/projects-7` |
| PLI Seminars | `pli-seminars.html` | `/pli-seminars` |
| REAP-VTCI | `reap-vtci.html` | `/reap-vtci` |
| VAT-ECDC | `vat-ecdc.html` | `/vat-ecdc` |
| FICM-USA | `ficm-usa.html` | `/who-we-are` |
| Blog | `blog.html` and `blog/*.html` | `/blog`, `/post/*` |
| Farm & Products | `farm-products.html` | new |
| Order request | `order-request.html` | new |
| Contact | `contact.html` | `/contact` |
| Search results | `search.html` | — |

## Files

- `assets/css/style.css` — all styles (colors are defined at the top).
- `assets/js/main.js` — menu, events calendar, gallery viewer, forms and search.
- `assets/js/search-index.js` — page text used by the search box.
- `assets/img/` — photos and logo; `assets/docs/` — PDF documents.

## Farm & Products

Visitors browse REAP's farm products on `farm-products.html`, add items to an **order request** and send it from
`order-request.html`. No payment is taken online: REAP confirms availability, price and delivery first.
The home page also shows a "Fresh from our farm" strip and an "Order directly from REAP" section.

**Changing products.** Each product is a card in `farm-products.html` (and a tile in `index.html`), with its photo in
`assets/img/products/`. To add or change one, edit the card and keep the matching entry in `CATALOG` at the top of
`assets/js/order.js` (id, name, unit, photo). Prices show "Price on request" until REAP approves them.

**Switching on orders.** Orders are currently sent by WhatsApp. If none of these were filled in at the top of `assets/js/order.js`, the order page tells the
customer ordering is not switched on yet and shows the order list to copy:

- `whatsappNumber` – digits only with country code. The order opens in WhatsApp, ready to send. **Currently set**, so orders go to WhatsApp.
- `email` – the order opens in the customer's email app, addressed to REAP.
- `endpoint` – a form service URL (for example Formspree). If `FORM_ENDPOINT` in `assets/js/main.js` is set, it is used too.

The customer's list is kept in their own browser only (not on a server).

## REAP Store (optional backend)

The `store/` folder is a small server that lets you manage the store without touching code: an admin panel to add, edit,
hide and remove products with photos, order and payment tracking, and two chat assistants (one for you, one for customers
on the website). The website works on its own without it. To connect it, put the server's address in
`assets/js/store-config.js`. See [`store/README.md`](store/README.md) for setup, going online and costs.

## Connecting the forms

The newsletter and contact forms are not connected to anything yet. To make them send email,
sign up for a form service (for example Formspree), then paste its endpoint URL into
`FORM_ENDPOINT` at the top of `assets/js/main.js`.

## Editing the menu

The header and footer are repeated in every page. If you change the menu, update it in each
`.html` file.
