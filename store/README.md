# REAP platform server

The backend for the REAP website: a product and order database, a private **admin panel**, and two **chat assistants** (one for the owner, one for customers). The website keeps working on its own if this server is switched off.

## Staff portal (`/portal/`)

One sign-in for all staff, with 11 roles that each see only their own area: farm, inventory and purchasing, sales, NGO programmes, finance, HR, website content, approvals, dashboards and reports.

- **Who sees what** is defined in `src/portal/roles.js` and `src/portal/collections.js`, and enforced on the server. The test suite checks every role against every kind of record.
- **Money and stock** entries can't be edited or deleted, only reversed. Nobody can approve their own entry. USD and LRD are never added together. Farm and donor money stay apart.
- **Participants' personal details** are visible only to the programme and M&E officers of that project, never appear in exports, and can be removed permanently.
- **Offline:** field forms are kept on the phone and sent later. Sending twice never makes two records.
- **Sign-in:** personal accounts, optional phone codes (required for administrator, director and finance), lock-out after wrong tries, 12-hour sessions (14 days for field workers, so offline forms keep working), activity log.
- **Backups:** daily, encrypted with `BACKUP_KEY`, checked after writing. Restore with `npm run restore`.
- **Practice copy:** `npm run demo`. Invented records in their own folder.
- **Adding a field** to a record: add one line in `src/portal/collections.js` and restart. The form, list, export and import follow.

Not included, as the plan puts them after the first version: automatic online payments, an app-store app, AI predictions and full accounting.

Hosting and daily care: [going-live.md](../docs/going-live.md) and [operations.md](../docs/operations.md).

The rest of this page is about the store, orders and chat assistants.

## What you get

| | |
|---|---|
| **Admin panel** (`/admin`) | Add, edit, hide, remove and restore products with photos. See orders, confirm payments, read customer messages, change settings. Works on a phone. |
| **Admin assistant** | A chat inside the admin panel. Say "Add Fresh Pepper, 5 dollars a bag" or attach a photo. Ask "What needs my attention today?" |
| **Customer assistant** | A chat bubble on every page of the website. Answers questions about the products and REAP, takes orders, tracks orders and guides payment. |
| **Live products** | The website's Farm & Products page and home page load from the store, so changes appear straight away. |
| **Orders with references** | Customers get a reference (like `OR-2026-0001`) and can check their order in the chat. |

## How orders and payments work

1. A customer orders on the website or in the chat. The **server sets the prices**; nothing the customer sends can change them.
2. You see it in **Orders**, check stock and price, and press **Mark confirmed**.
3. Only now can the customer pay. The chat shares **your payment instructions** (from Settings) for the method they choose: mobile money, bank transfer or cash.
4. The customer pays *outside* the chat and sends the transaction reference. The order shows **Check payment**.
5. **You** confirm the money arrived (mobile money, bank statement or cash in hand) and press **Money received**. The chat assistants can never mark an order paid.

> Automatic payment confirmation needs a payment gateway account (a company that moves the money and tells the store). That is a business decision and needs REAP's own account, so it is not included. The code is organised so one can be added later without changing the rest.

## What protects the store

- **Admin sign-in:** password stored as a salted hash, 12-hour sessions, lock-out after repeated wrong tries, strict cookies, and a header check against forged requests. Changing the password signs everyone else out.
- **Chat can't do harm.** The customer assistant can only look at products, place orders, look up *its own caller's* order (reference **and** phone number), record a payment reference and pass a message to you. It has no admin tools at all.
- **The admin assistant asks first.** Removing a product, cancelling an order, confirming or rejecting a payment, and changing an order total are only *proposed*: a card appears in the chat and nothing happens until you press **Confirm**. Text from customers (order notes, messages) is treated as data and cannot trigger those actions. Everything the assistant changes is written to the activity log.
- **Settings that move money** (payment instructions, WhatsApp number, password) can only be changed on the Settings page, never by chat.
- **Photos** are checked, resized and stripped of location data before they are saved.
- **Limits:** chat messages, orders and enquiries per visitor, a daily cap on customer chat (protects your Grandpa AI credit), and customer chats are deleted after 90 days.

## Run it on your computer

Needs Node.js 22.13 or newer.

```bash
cd store
npm install
cp .env.example .env      # then edit .env: set ADMIN_PASSWORD and SESSION_SECRET
npm start
```

Open http://localhost:8080/admin and sign in. To preview the whole website with the store connected, add `SERVE_SITE_DIR=..` to `.env` and open http://localhost:8080. It connects by itself.

Run the automated tests with `npm test`.

## Put it online

The store is one small program with one folder of data. It needs a host that can run **Node.js 22 or Docker** and has a **persistent disk** (the database and photos live in `DATA_DIR`). Good options are a small Render, Railway or Fly.io service with a disk, or a cheap virtual server. Expect roughly US$5 to US$10 a month.

1. Create the service from this repository, with `store` as the folder. A `Dockerfile` is included; the start command is `npm start`.
2. Attach a persistent disk and set `DATA_DIR` to its path (the Dockerfile uses `/data`).
3. Set the environment variables from `.env.example`. At minimum: `ADMIN_PASSWORD`, `SESSION_SECRET`, `ALLOWED_ORIGINS` (your website's address, for example `https://www.reapwestafrica.org`) and `TRUST_PROXY=1`.
4. Give it its own address such as `store.reapwestafrica.org` (HTTPS is required).
5. Open `https://store.reapwestafrica.org/admin` and sign in.

**Back up** the `DATA_DIR` folder regularly (copy it somewhere safe). It holds everything: products, orders, photos.

## Connect the website

Edit `assets/js/store-config.js` in the website:

```js
window.REAP_STORE = { api: "https://store.reapwestafrica.org" };
```

Publish the website. From then on products come from the store, orders are saved there, the contact form lands in **Messages**, and the chat bubble appears (once the assistants are on). Leave `api` empty to go back to the standalone website; nothing else needs to change. If the store is ever unreachable, visitors still see the built-in products and can send orders by WhatsApp.

## Turn on the chat assistants

1. Get your key from Grandpa AI (https://libgrandpaai.com/developers.html). It starts with `gpa_`.
2. Set `GRANDPA_API_KEY` on the server (an environment variable, never the website or GitHub, and never paste it in a chat) and restart. Without it, the chat is simply off and everything else works.
3. In **Settings**, fill in your payment instructions, delivery information, hours and the "About REAP" text. The customer assistant only knows what is written there and in your products. Under **Chat assistants** you can pick Grandpa's persona (business, farming, ...) and language, and press **Test the connection** to check the key, your credit and that the assistant follows the instructions.

**How the chat works.** Grandpa AI answers questions but cannot run actions, so:
- *Customer chat* answers questions about REAP and the live product list. Tracking an order, paying and contacting the team are done with small forms inside the chat that talk to the store directly. The AI never sees order numbers, phone numbers or payment details. Customers are told "Powered by Grandpa AI. AI can be wrong."
- *Admin assistant* proposes changes (add or remove a product, change status, confirm a payment). **Nothing happens until you press Confirm** on the card. It never sees customer names, phones, addresses or notes.

**Cost and limits.** Grandpa AI is paid by prepaid credit (see your key page at libgrandpaai.com); the Settings page shows the remaining credit and requests left today. A key allows 20 requests a minute (`GRANDPA_REQUESTS_PER_MINUTE` keeps the store under it). `CUSTOMER_CHAT_DAILY_LIMIT` caps how many customer messages are answered each day. If credit runs out, the chat shows a friendly "unavailable" message and the rest of the store keeps working.

**Voice replies (optional).** In **Settings > Chat assistants**, tick "Let customers listen to answers" and pick a voice and accent. Answers then get a **Listen** button (the admin assistant has one too). It uses Grandpa AI's read-aloud service, which costs about US$0.03 per 1,000 characters (a typical answer is 1 to 3 US cents), only when someone presses the button, and repeats are cached for free. It is off by default. Visitors can only have text read that the assistant actually said in their own chat, so nobody can use your credit as a free text-to-speech service. `VOICE_DAILY_LIMIT` (default 150) caps new readings per day. Grandpa AI processes the audio through OpenAI.

**Spoken questions (optional).** Tick "Let customers speak their questions" in the same card. The chat then shows a microphone button: the visitor records a question (up to 45 seconds), it is turned into words, and the words appear in the message box so they can fix them before pressing Send. The admin assistant gets a microphone too. Listening costs about US$0.006 a minute (at least 10 seconds a call, so under a cent a question). Recordings go straight to Grandpa AI for transcription and are never saved by the store. Browsers only allow microphones on secure (https) websites, so use https. `LISTEN_DAILY_LIMIT` (default 300) caps spoken questions per day.

**Count from a photo (stock counter).** On the **Products** page, press **Count from a photo**, type one kind of thing ("goat", "chicken", "rice bag", "cabbage head"), and choose a photo. Yellow boxes mark everything found and the total appears. Add more photos to add up a big field or pen, correct the total if the boxes missed something, pick the product and press **Save as stock**. Good to know: the counter shows at most 24 per photo, so for larger groups take photos of smaller sections (you'll see a warning when a photo hits 24); it counts one kind of thing at a time ("goats and chickens" is refused); and it is a helper, so always check the boxes. Photos are sent to Grandpa AI, which passes them to Meta to be read, and are not kept by the store. Do not photograph people without their agreement. Grandpa AI's docs don't list a price for counting; the dialog shows what each photo cost when the API reports it. `COUNT_DAILY_LIMIT` (default 60) caps photos per day.

**Privacy.** Chat messages are sent to Grandpa AI (Tolbert Innovation Hub). Tell staff not to type passwords or card numbers.

## Using the admin assistant

Examples: "Add cassava, 3 dollars a bag, crops" · "Set the price of Cabbage to 1.50 USD" · "Mark Fish as coming soon" · "Which orders are waiting for payment?" · "Show new orders" · "How were sales this month?" · "Remove the pigs" (then press Confirm) · attach a photo and say "Add this as a new product".

## If something goes wrong

| Problem | Fix |
|---|---|
| Can't sign in | The first password comes from `ADMIN_PASSWORD` on the **first** start; afterwards it lives in the database and is changed on the Settings page. To reset a forgotten password, run `NEW_ADMIN_PASSWORD='a long new password' npm run reset-password` on the server. |
| Website shows old products | `api` in `store-config.js` is empty or wrong, or `ALLOWED_ORIGINS` doesn't match the website's exact address. |
| Chat bubble missing | The store has no `GRANDPA_API_KEY`, or "Show the chat assistant" is off in Settings. |
| "Too many requests" for everyone | Set `TRUST_PROXY=1` when the host puts a proxy in front of the server. |
| Photos disappeared after a restart | `DATA_DIR` is not on a persistent disk. |

## Folder guide

```
store/
  src/            the server (app.js routes, products.js, orders.js, chat/ for the assistants)
  admin/          the admin panel (plain HTML, CSS and JavaScript)
  seed/products/  the five starter product photos
  test/           automated tests (npm test)
  data/           created on first run: store.db and uploads/  (never commit this)
```
