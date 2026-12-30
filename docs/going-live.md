# Going live

The public website stays where it is. The staff portal, orders and live news need one small server with a disk. Nothing in this repository can create that server; someone at REAP has to open the hosting account.

## 1. Choose hosting

| | Render | Own small server |
|---|---|---|
| How | New > Blueprint, choose this repository (`render.yaml`) | Any Linux server with Docker (`docker-compose.yml`) |
| HTTPS | Automatic | Automatic (Caddy) |
| Backups | On the same disk as the records, so **download one often** | On a separate volume, still the same machine, so **download one often** |
| Tested | The blueprint has not been tried on Render yet | The container was built and started; HTTPS needs a real domain, so it has not been tried |

## 2. Settings to fill in

| Setting | What |
|---|---|
| `PORTAL_ADMIN_EMAIL` | Email of the first administrator |
| `ADMIN_PASSWORD` | Their first password (10 characters or more). The portal makes them change it. |
| `SESSION_SECRET` | Long random text. Render makes it for you. |
| `BACKUP_KEY` | Password that encrypts backups. Write it down and store it away from the server. |
| `ALLOWED_ORIGINS` | The website's address, exactly as visitors see it. If you still use a github.io address, add it too. |

On your own server:

```bash
cp store/.env.example store/.env      # fill it in
PORTAL_DOMAIN=portal.reapwestafrica.org docker compose up -d --build
```

## 3. Address

Add `portal.reapwestafrica.org` at the domain company, pointing to the server (Render shows the exact record to add).

## 4. Connect the website

In `assets/js/store-config.js`:

```js
window.REAP_STORE = { api: "https://portal.reapwestafrica.org" };
```

The website then shows **Staff Login**, live products, order tracking, news and events. While this is empty the website works on its own and shows none of these.

### Email (optional)

Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` and `MAIL_FROM` on the host; your email provider gives you the values. Then press **Settings > Email > Send me a test** in the portal.

- Customers who gave an email address hear when their order is received, confirmed, ready or on the way, cancelled, and paid.
- Staff get a short "you have unread notices" email, at most every four hours. It never says what the notices are about. Each person can switch it off under *My account*.

Without these settings everything else works the same.

## 5. First day

1. Sign in at `https://portal.reapwestafrica.org`, choose a new password and set up the phone code.
2. **Settings:** WhatsApp number, payment instructions, delivery information, hours.
3. **People & roles:** one account for each person.
4. Executive Director: set approval limits.
5. **Backups:** press *Back up now*, then *Test*, then *Download*.
6. Set `STORE_ADMIN=0` once everyone uses the portal. This closes the older single-password panel at `/admin` (and its assistant).

## 6. Before staff rely on it

- [ ] Approved prices entered for every product
- [ ] Opening stock counted and entered
- [ ] Fields, animals and ponds entered
- [ ] Cost centres, accounts and budgets checked by finance
- [ ] A consent form agreed for participants
- [ ] One full restore done on another computer ([operations.md](operations.md))
- [ ] Two weeks of pilot use with one site, alongside the paper records
- [ ] Each role has tried its part of the staff guide

## Practise first

```bash
cd store && npm install && npm run demo
```

This opens a practice copy filled with invented records. It is kept apart from real records and works only on that computer.
