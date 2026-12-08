# GrindHaus POS

A point-of-sale web app for GrindHaus coffee catering. It's plain HTML and JavaScript hosted on **GitHub Pages**, with **Supabase** for the database and sign-in. Every signed-in phone sees the same menu, sales and settings, live.

- **Sell:** drink tiles, cart, % or RM discount, note, Cash / Card / DuitNow QR / E-wallet, cash change, receipt you can copy
- **Sales:** history, receipts, two-tap void (stock goes back automatically)
- **Items:** menu editor for the owner, with categories, optional stock tracking and a hide toggle
- **Reports:** today / 7 / 30 days / all time, and CSV downloads (weekly, monthly, yearly) that open cleanly in Excel
- **Settings:** business name, receipt footer, tax %, receipt prefix, 5-sen cash rounding, payment methods, backup

## Files

| File | What it is |
|---|---|
| `index.html`, `styles.css`, `app.js` | The app |
| `config.js` | Your Supabase Project URL and anon key (public by design) |
| `supabase/schema.sql` | Database tables, security rules, triggers and the starting menu |
| `.github/workflows/keep-alive.yml` | Pings Supabase every 3 days so the free project isn't paused |
| `reference/claude-artifact-version.html` | The original claude.ai version, kept as the spec |
| `data/seed.json` | Menu and settings exported from the claude.ai version |
| `CLAUDE.md` | Brief for Claude Code |

## Setup (once)

### 1. Create the Supabase project
1. Sign in at supabase.com and create a **new project**. Choose the **Singapore** region and save the database password somewhere safe. The app doesn't need it.
2. Open **SQL Editor → New query**, paste all of `supabase/schema.sql`, and click **Run**. It's safe to run again later.
3. Go to **Authentication → URL Configuration**:
   - **Site URL:** `https://skengboi66.github.io/grindhaus-pos/`
   - **Redirect URLs:** add the same address.
4. Make sure **Authentication → Sign In / Providers → Email** is enabled. Leave "Confirm email" on.

### 2. Connect the app
Open **Project Settings → API** (or **Data API / API Keys**) and copy:
- the **Project URL**, e.g. `https://abcdefghijkl.supabase.co`
- the **anon public** key, or the newer **publishable** key (`sb_publishable_…`)

Put them in `config.js`. Both are safe in public code because the security rules in the database decide who can see or change anything.

> **Never** use the `service_role` / secret key in the app or commit it anywhere. It bypasses all security rules.

### 3. Publish on GitHub Pages
GitHub Pages is free for **public** repositories.
1. Repo **Settings → General → Danger zone → Change visibility → Public**.
2. Repo **Settings → Pages → Build and deployment**: Source **Deploy from a branch**, branch **main**, folder **/ (root)**.
3. After a minute the app is live at `https://skengboi66.github.io/grindhaus-pos/`.

### 4. Make yourself the owner
1. Open the app, tap **Create an account**, and confirm the email Supabase sends.
2. Sign in. You'll see **Not authorised yet**, which is expected.
3. In Supabase **SQL Editor**, run (with your email):
   ```sql
   insert into public.staff (user_id, role, display_name)
   select id, 'owner', 'Emir' from auth.users where email = 'you@example.com';
   ```
4. Back in the app, tap **Check again**.

### 5. Turn on the keep-alive
Supabase pauses free projects after about a week with no activity. The keep-alive job stops that.
1. Repo **Settings → Secrets and variables → Actions → New repository secret**, and add:
   - `SUPABASE_URL`: the Project URL
   - `SUPABASE_ANON_KEY`: the anon / publishable key
2. **Actions → Keep Supabase awake → Run workflow** to test it. It should end green with `HTTP 200: "ok"`.

GitHub turns off scheduled jobs in a public repo after **60 days with no commits** and emails you first. If that happens, open the Actions tab and click **Enable workflow**.

## Everyday tasks

### Add a staff member
1. They open the app, tap **Create an account**, confirm their email, and sign in. They'll see **Not authorised yet**.
2. You run this in the Supabase SQL Editor:
   ```sql
   insert into public.staff (user_id, role, display_name)
   select id, 'staff', 'Their name' from auth.users where email = 'their@email.com';
   ```
3. They tap **Check again**.

Staff can ring up and void sales and see reports. Only the owner can change the menu, prices, stock and settings.

**Remove someone:** `delete from public.staff where user_id = (select id from auth.users where email = 'their@email.com');`

### Forgot password
Type your email on the sign-in screen and tap **Email me a sign-in link**.

### If the project was paused
Supabase emails you before pausing. To bring it back: open the Supabase dashboard, select the project, and click **Restore project**. It takes a few minutes, and no data is lost. Then check the keep-alive secrets (step 5) so it doesn't happen again.

### Backups
**Settings → Copy backup (JSON)** copies the menu, stock, latest 1,000 sales and settings. For full sales history, use **Reports → Download CSV → Yearly**.

## How it works

- Order numbers like `GH-261209-001` are given out by the database, per Malaysian calendar day, so two phones can't clash.
- Stock is deducted when a sale is saved and restored when it's voided, by database triggers.
- Sale times come from the server clock, not the phone.
- A voided sale can't be un-voided, and staff can't edit amounts after a sale.
- Live updates use Supabase Realtime. When a phone wakes up or comes back online, the app reloads the latest data.
- The app needs an internet connection to save a sale. If a save fails, the cart stays so you can try again.
