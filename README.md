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
| Track an order | `track-order.html` | new (linked only when the server is connected) |
| News story | `story.html` | new (shows news and events published from the portal) |
| Contact | `contact.html` | `/contact` |
| Search results | `search.html` | — |

## Files

- `assets/css/style.css` — all styles (colors are defined at the top).
- `assets/js/main.js` — menu, events calendar, gallery viewer, forms and search.
- `assets/js/live.js` — Staff Login, news, events, page text and order tracking from the server.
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

## REAP platform: staff portal, orders and live news

The `store/` folder is the server for the staff portal (farm, inventory, sales, programmes, finance, HR, approvals, reports,
website news), online orders and the chat assistants. The website works on its own without it. While
`assets/js/store-config.js` is empty, the Staff Login button, order tracking and live news stay hidden.

- [Going live](docs/going-live.md): hosting, settings, connecting the website, first-day list
- [Looking after the platform](docs/operations.md): backups, restoring, what to do when something goes wrong
- [Server details](store/README.md)
- Staff guide and paper forms: inside the portal menu (`store/portal/guide.html`, `forms.html`)

Try it with invented records: `cd store && npm install && npm run demo`

## Connecting the forms

With the server connected, contact messages arrive under Sales > Messages and newsletter sign-ups under Website content > Newsletter.
Without it, the forms are not connected to anything. To make them send email,
sign up for a form service (for example Formspree), then paste its endpoint URL into
`FORM_ENDPOINT` at the top of `assets/js/main.js`.

## Editing the menu

The header and footer are repeated in every page. If you change the menu, update it in each
`.html` file.
