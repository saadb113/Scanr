# Scanr Coming Soon Website

Standalone responsive Scanr marketing and launch-update site. Its palette and visual language follow `../design-v2`: layered dark surfaces, hairline borders, Inter and Space Grotesk, and Scanr blue (`#2b7fff`). Existing product descriptions are adapted from `frontend/src/pages/Home.jsx`, `frontend/src/pages/Features.jsx`, and the `design-v2` marketing screens.

## Pages

- `/` — product introduction, illustrative interface preview, workflow, social links, and launch signup.
- `/features` — product direction and feature concepts. Each visual with sample prices or chart values is explicitly illustrative.
- `/about` — Scanr overview, builder profile, and creator social links.
- `/admin` — password-protected launch subscriber list and page-view dashboard.
- `/privacy` — explains newsletter signup and anonymous page-view handling.

## Run locally

Requires Node.js 20 or newer.

```sh
npm install
```

The legacy local server still saves to JSON files and needs no database:

```powershell
$env:ADMIN_PASSWORD = "use-a-long-random-password"
npm start
```

Open `http://localhost:3000`. Newsletter submissions are saved to `data/subscribers.json`, and page views to `data/analytics.json`.

To run the Vercel Functions locally instead, use the Vercel CLI:

```sh
npx vercel dev
```

That mode requires `DATABASE_URL` and uses Neon.

## Vercel + Neon deployment

This site is set up for Vercel with Neon Postgres.

### 1. Create the database

Create a Neon Postgres database from the Vercel Marketplace (Storage → Neon) or directly at Neon. In the Vercel Neon integration, click **Connect to Project** and select this project — that injects `DATABASE_URL` (and `DATABASE_URL_UNPOOLED`) into the Vercel environment. This app uses `DATABASE_URL`.

### 2. Create the tables

Add `DATABASE_URL` to `scanr-coming-soon/.env` and run:

```sh
npm run db:init
```

Or paste `db/schema.sql` into the Neon SQL editor.

### 3. Create the Vercel project

- Import the repository.
- Set **Root Directory** to `scanr-coming-soon`.
- Framework preset: **Other**.
- Build command and output directory come from `vercel.json` (`npm run build` → `dist`).

### 4. Environment variables

```env
DATABASE_URL=postgresql://...
ADMIN_PASSWORD=use-a-long-random-password
SESSION_SECRET=use-another-long-random-secret
```

`SESSION_SECRET` signs the admin cookie. If omitted, `ADMIN_PASSWORD` is used as the signing secret, but a separate secret is recommended.

### 5. Deploy

The static pages are served from `dist/`, and these serverless routes store data in Neon:

| Route | Purpose |
|---|---|
| `/api/subscribe` | Saves an email to `subscribers` |
| `/api/view` | Saves a page view and country to `page_views` |
| `/api/admin/login` | Sets a signed admin cookie |
| `/api/admin/data` | Returns subscribers and aggregated view stats |
| `/api/admin/logout` | Clears the admin cookie |
| `/api/health` | Health check |

The admin session is a signed HttpOnly cookie, so it works across serverless instances. Rate limits are stored in the `request_limits` table.

### Vercel plan note

Vercel’s Hobby plan is limited to personal, non-commercial use. Scanr is a commercial product, so use Vercel Pro for production.

## Legacy Render deployment

The root `render.yaml` still defines a Render service, and `server.js` still works with local JSON files. Render’s free filesystem is ephemeral, so subscribers and analytics can be lost on restarts or deploys. The Vercel + Neon setup above is the durable option.

## Safety and scope

The page is informational only; charts and prices are decorative sample UI, not market data. This website does not connect to exchange credentials, trade, or provide financial advice. The email endpoint validates consent, rate-limits basic abuse, rejects oversized requests, uses a honeypot, and stores data in Neon on Vercel. Page views are recorded automatically and store only an approximate country code, not the visitor IP. On Vercel, the country comes from the `x-vercel-ip-country` request header; the legacy Node server falls back to ipapi.co. Unsubscribe links and delivery compliance are the site's responsibility before launch.
