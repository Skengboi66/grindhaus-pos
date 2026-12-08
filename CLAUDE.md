# GrindHaus POS — hand-off brief

You're continuing a project started in a claude.ai chat. Read this file first, then start at "Build plan" below.

## Who and what
- Owner: Emir, sole owner of **GrindHaus**, a coffee catering business in the Klang Valley, Malaysia. He sells at event booths (university events, cups), often on a phone, sometimes two devices at once.
- Goal: a Kyte-style point-of-sale web app, hosted free on **GitHub Pages** with **Supabase** as the database and login.
- Currency RM (MYR). Timezone Asia/Kuala_Lumpur. Cash is rounded to the nearest 5 sen (Malaysian rounding) when enabled.

## What exists today
`reference/claude-artifact-version.html` is the working version, a single HTML file that ran as a claude.ai artifact. It is the **functional spec**: keep its features, layout and wording unless Emir asks otherwise. It calls `claude.use("db")`, `claude.use("user")` and `claude.use("downloads")`, which exist only inside claude.ai. Replace all three:
- `db` → Supabase (`@supabase/supabase-js` v2 from a CDN, pinned to an exact version), with realtime subscriptions on `products`, `orders` and `settings`
- `user` → Supabase Auth (email + password, or magic link); access comes from the `staff` table
- `downloads.save()` → a normal Blob + `<a download>` link

Features to keep:
- **Sell:** category chips, product tiles, cart with +/−, % or RM discount, note, payment methods, cash tendered with quick amounts and change, Charge button, receipt modal with Copy
- **Sales:** history with Receipt and two-tap Void
- **Items:** owner-only menu editor with categories, optional stock tracking, and a hide-from-sell-screen toggle
- **Reports:** Today / 7 days / 30 days / All time, with sales, orders, average ticket, cups, discounts, tax, split by payment, top drinks; Copy as CSV; and **Download CSV** for Weekly / Monthly / Yearly periods in three shapes: one row per sale, one row per drink sold, one row per day with a TOTAL row. CSVs start with a UTF-8 BOM so Excel shows "RM" and "×" correctly.
- **Settings:** business name, receipt footer, tax %, receipt prefix, cash rounding, payment methods, Copy backup (JSON)

## Data
- `data/seed.json`: menu (19 drinks) and settings exported from the claude.ai database on 2026-12-09. **No sales had been recorded yet**, so there is nothing to migrate beyond this.
- Product ids (`latte-iced` and so on) match Emir's separate "GrindHaus Inventory & Costs" dashboard on claude.ai. Keep them so recipes and ingredient costs can be linked later.

## Database (draft ready)
`supabase/schema.sql` holds tables, RLS, triggers and seed data. **Review it before running.** Decisions in it:
- `staff` allowlist with roles `owner` and `staff`. Signing up alone grants nothing; the owner row is inserted once by hand (SQL at the bottom of the file).
- Owner edits the menu, settings and staff; staff can record and void sales only (enforced by a trigger as well as RLS).
- Daily order numbers like `GH-261209-001` are assigned by a trigger on the server, so two devices can't collide.
- Stock is deducted and restored by a trigger, so the client never does read-modify-write.
- The `order_lines` view expands items for per-drink SQL reports.
- Money is stored as `numeric(10,2)`. Supabase returns numerics as strings, so convert with `Number()` in the client.

## Build plan
1. **Repo:** ask Emir for his GitHub username and repo name (suggest `grindhaus-pos`). Use a public repo so Pages is free. Structure: `index.html` (or `index.html` + `app.js` + `styles.css`), `supabase/schema.sql`, `README.md`, `.github/workflows/`.
2. **Supabase:** Emir creates the project himself. Walk him through creating it in the Singapore region (closest to Malaysia), running `schema.sql`, turning on email auth, and setting the Site URL and redirect URL to the Pages URL. Then ask him for the **Project URL** and **anon/public key**. These are safe in client code. **Never** ask for or commit the `service_role` key.
3. **Port the app:** rewrite the data layer, add a sign-in screen and a "not authorised yet" screen for signed-in users not in `staff`, and keep everything else as it is.
4. **Keep-alive:** Supabase free projects pause after about 1 week of inactivity. Add a GitHub Actions cron (every 3 days) that makes one cheap read using the anon key, stored as repo secrets `SUPABASE_URL` and `SUPABASE_ANON_KEY`. Explain to Emir that this is what it's for.
5. **Deploy:** enable GitHub Pages from `main`. Test on a phone-width viewport: sign in, ring up a cash sale, void it, download each CSV shape.
6. **Make Emir owner:** after his first sign-up, run the owner SQL with his email.
7. **README:** cover setup steps, how to add a staff member, and how to restore a paused project.

## Constraints
- Mobile-first; it must work well at about 400px wide. No build step needed: plain HTML/JS is fine, libraries from a CDN pinned to exact versions.
- Escape all data from the database before putting it into HTML.
- Don't commit secrets. Ask before pushing, creating the repo, or anything that can't be undone.
- Emir writes in English and prefers concise answers.

## Progress (updated 2026-12-08)
- Done: repo (`Skengboi66/grindhaus-pos`, private for now), `schema.sql` hardened and tested on local Postgres (rerunnable, server-set order time/number, no un-void, `ping()` for keep-alive), app ported to Supabase (`index.html`, `styles.css`, `app.js`, `config.js`), keep-alive workflow, README.
- Tested in headless Chromium at 400px against a mocked Supabase: sign-in, not-authorised screen, owner vs staff, sale with discount and cash change, stock deduct/restore, void, live update from another device, reports, all three CSV shapes, settings, offline save failure. Not yet tested against a real Supabase project.
- Next: Emir creates the Supabase project and sends the Project URL + anon key → fill `config.js` → make repo public and enable Pages → Emir signs up → owner SQL → keep-alive secrets → test on his phone.
