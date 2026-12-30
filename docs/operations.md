# Looking after the platform

## Routine

| When | Who | What |
|---|---|---|
| Daily | Portal | Makes an encrypted, checked backup and keeps the last 30 |
| Weekly | Administrator | Looks at Backups (all "Checked") and the Activity log |
| Monthly | Administrator | Downloads a backup and stores it away from the server |
| Monthly | Executive Director | Reviews People & roles; people who left must be switched off |
| Every 3 months | Administrator | Full restore test (below) |
| Yearly | Programme officer | Removes personal details of participants past the retention period |

## Restoring a backup

You need the `.reapbackup` file and the `BACKUP_KEY`.

```bash
cd store && npm install
BACKUP_KEY='the key' npm run restore -- path/to/file.reapbackup path/to/empty-folder
```

Start the server with `DATA_DIR` set to that folder. The restore refuses a wrong key, a damaged file, or a folder that already has records. Afterwards check that recent orders, stock balances and a few photos are there. Records made after the backup was taken must be entered again from paper.

## If something goes wrong

**Someone's account or phone may be in the wrong hands**
1. Administrator: *People & roles* > *Switch off*. This signs them out everywhere.
2. Read the *Activity log* for that person.
3. When safe, switch the account on and use *Lost phone* to give a new password and phone code.

**Participants' details may have been seen by someone who should not have**
1. Switch off the account involved and tell the Executive Director the same day.
2. Write down what was seen, whose, when and by whom. Keep the Activity log.
3. The Executive Director decides who must be told, including the families, donors and authorities.

**The server is down**
1. Use the paper forms (menu > *Paper forms*; keep printed copies).
2. Check the hosting account. If the server can't be brought back, restore the newest backup on a new one.

**A secret was exposed** (in a chat, an email or a public file)
- `SESSION_SECRET`: replace it and restart.
- `BACKUP_KEY`: replace it and make a new backup. Older backups still open with the old key only.
- `SMTP_PASS`: change the password at the email provider, then on the host.
- `GRANDPA_API_KEY`: cancel it with Grandpa AI and make a new one.
