# MyBus

A full-stack bus ticket booking and travel platform inspired by RedBus, built on the **MEAN stack with TypeScript**.

![Angular](https://img.shields.io/badge/Angular-22-DD0031?logo=angular&logoColor=white)
![Express](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white)
![MongoDB](https://img.shields.io/badge/MongoDB-Mongoose_9-47A248?logo=mongodb&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-22.22.3%2B_%7C_24.15%2B-339933?logo=node.js&logoColor=white)

[Features](#features) · [Tech Stack](#tech-stack) · [Requirements Map](#requirements-map) · [Quick Start](#quick-start) · [Demo Accounts](#demo-accounts) · [Configuration](#configuration) · [Integrations](#integrations) · [Deployment](#deployment) · [Scripts](#scripts)

---

## Features

- **Bus Search & Seat Booking** — Route search across 10 Indian cities, interactive seat layouts (including ladies-only seats and timed seat holds), PNR tickets, cancellations with tiered refunds, and an admin panel for trips and bookings.
- **Travel Community** — Traveller stories, tips, route/destination boards, likes, comments, moderation workflows, EXIF-stripped photo uploads (Cloudinary or local), and rich Open Graph link previews (`/share/*`).
- **Multi-Channel Notifications** — Live in-app inbox (SSE), transactional emails (Brevo API / SMTP), Web Push with PWA manifest, automatic 24h & 2h journey reminders (plus immediate reminders when booked under 2h before departure), retry backoff, promotional broadcasts, and admin delivery logs.
- **Interactive Route Planner** — Live traffic routing, ETAs, multi-stop waypoints (up to 5), traffic flow map overlays, alternative route comparisons, and saved routes via TomTom (with automatic OSRM + OpenStreetMap fallback).
- **Internationalization (i18n)** — Full UI, API error responses, and emails in **English, Hindi, Marathi, Bengali, and Telugu**.
- **Light & Dark Mode** — Theme toggle synced to user preferences and applied consistently across pages (including shared post links), with WCAG AA contrast.
- **Verified Route Reviews** — 1–5 star ratings and text reviews, one review per completed journey, 24-hour edit window, helpful votes, trusted reviewer badges, and moderation tools.

---

## Tech Stack

- **MongoDB** (Mongoose 9 ODM) — Database & schema/index management
- **Express.js 5** — Backend REST API framework
- **Angular 22** — Standalone Signals SPA frontend (`@ngx-translate/core`, Leaflet)
- **Node.js 22.22.3+ / 24.15+** — Server runtime
- **TypeScript 6** — Primary application language (backend & frontend)
- **JavaScript** — Runtime config (`config.js`), Web Push service worker (`push-sw.js`), Netlify deploy script (`deploy-config.mjs`)
- **REST API** — 88 `/api/*` endpoints + `/share/*` & `/uploads/*`
- **Git & GitHub** — Version control & deployment source

---

## Requirements Map

| # | Requirement | Key Pages | Key API Endpoints | Demo Account to Try |
| --- | --- | --- | --- | --- |
| 1 | **Community & UGC** | `/community`, `/community/new`, `/community/posts/:id`, `/users/:id`, `/admin/community` | `/api/community/*`, `/api/users/:id/*`, `/share/posts/:id` | `traveler@mybus.local` / `admin@mybus.local` |
| 2 | **Advanced Notifications** | `/notifications`, `/profile`, `/admin/notifications`, `/admin/offers` | `/api/notifications/*`, `/api/admin/promotions*` | `traveler@mybus.local` / `admin@mybus.local` |
| 3 | **Interactive Route Planner** | `/route-planner`, `/` (saved shortcuts) | `/api/planner/*` | Guest or `traveler@mybus.local` (saved routes) |
| 4 | **Internationalization (i18n)** | Language selector in header, mobile menu & `/profile` | `PATCH /api/users/me`, `Accept-Language` error translation | Any user or guest (`en`, `hi`, `mr`, `bn`, `te`) |
| 5 | **Dark Mode** | Theme toggle in header, mobile menu & `/profile`, `/share/*` | `PATCH /api/users/me` | Any user or guest |
| 6 | **Ratings & Reviews** | `/routes/:id`, `/bookings?tab=completed`, `/reviews/new`, `/admin/reviews` | `/api/routes/:id/reviews`, `/api/reviews/*` | `traveler@mybus.local` / `admin@mybus.local` |

---

## Project Structure

```text
MyBus/
├── backend/        # Express 5 + TypeScript + Mongoose REST API (served under /api)
├── frontend/       # Angular 22 standalone app + SCSS + Leaflet + i18n
├── render.yaml     # Render Blueprint for deploying the API
└── netlify.toml    # Netlify config for deploying the Angular app
```

---

## Quick Start

### Prerequisites

- **Node.js 22.22.3+ or 24.15+** (npm 10+)
- **MongoDB 7+** running locally (`mongodb://127.0.0.1:27017`)
- **Git**

### 1. Clone & Install

```bash
git clone https://github.com/ankitgpt9798/MyBus.git
cd MyBus

# Backend
cd backend
npm ci
cp .env.example .env    # Edit .env and set JWT_SECRET to a long random string

# Frontend
cd ../frontend
npm ci
```

### 2. Seed Sample Data

```bash
cd backend
npm run seed
```

Populates operators, buses, routes between 10 Indian cities, trips for the **past 6 days and the next 65 days**, sample reviews, community posts, and demo accounts (existing saved routes are kept).

### 3. Run Locally

Start the API and web app in two terminals:

```bash
# Terminal 1 — API (http://localhost:4000/api)
cd backend
npm run dev
```

```bash
# Terminal 2 — Web app (http://localhost:4200)
cd frontend
npm start
```

Verify both services are running by opening **`http://localhost:4200/api/health`**.

> [!NOTE]
> The Angular dev server proxies `/api`, `/uploads`, and `/share` to the backend via `frontend/proxy.conf.json`. Any reverse proxy in front of production needs the same three routes (or Netlify `_redirects` generated at build time).

---

## Demo Accounts

Created or updated by `npm run seed`:

| Role | Email | Password |
| --- | --- | --- |
| **Admin** | `ADMIN_EMAIL` (default `admin@mybus.local`) | `ADMIN_PASSWORD` (default `Admin@12345`) |
| **Verified Traveller** | `traveler@mybus.local` | `Traveler@123` |
| **Unverified Traveller** | `unverified@mybus.local` | `Traveler@123` |
| **Sample Reviewers** | `priya.reviews@mybus.local`, `rahul.reviews@…`, `sneha.reviews@…`, `ananya.reviews@…`, `kiran.reviews@…`, `vikram.reviews@…`, `meena.reviews@…` | `Traveler@123` |

> [!TIP]
> Reserved `@mybus.local` demo addresses never send real emails (to avoid bounces). Register with a real email address to test live email delivery, or leave `BREVO_API_KEY` and `SMTP_HOST` empty to print emails and verification links in the backend console.

---

## Configuration

Copy `backend/.env.example` to `backend/.env`. Only `JWT_SECRET` and `MONGODB_URI` are required for basic local runs; optional integrations fall back gracefully when omitted.

### Core Variables

| Variable | Purpose |
| --- | --- |
| `PORT` | API port (default `4000`) |
| `MONGODB_URI` | MongoDB connection string (database `mybus`) |
| `JWT_SECRET`, `JWT_EXPIRES_IN` | Signing secret (**required**, 32+ chars in production) and token lifetime |
| `FRONTEND_URL` | Public web app URL used in email links, shared links, and `og:image` previews (default `http://localhost:4200`) |
| `CORS_ORIGINS` | Comma-separated allowed origins (supports single-label `*`, e.g. `https://deploy-preview-*--mybus.netlify.app`) |
| `TRUST_PROXY` | Proxy hops in front of the API for rate limiting (default `1` in production, off in dev) |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | Admin account created by `npm run seed` |
| `SEAT_HOLD_MINUTES` | How long selected seats stay held during checkout (default `10`) |

### Optional Integrations

| Group | Variables | Fallback when unset |
| --- | --- | --- |
| **Email (Brevo API)** | `BREVO_API_KEY`, `MAIL_FROM` | Falls back to SMTP, then console logging |
| **Email (SMTP)** | `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | Prints emails & links to backend console |
| **Photos (Cloudinary)** | `PHOTO_STORAGE`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `CLOUDINARY_FOLDER`, `UPLOADS_DIR` | Stores locally in `backend/uploads` |
| **Web Push (VAPID)** | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Auto-generates keys in `backend/.vapid-keys.json` |
| **Route Planner (TomTom)** | `TOMTOM_API_KEY` | MyBus stops + OSRM routing + OpenStreetMap tiles |

<details>
<summary><strong>Test &amp; Tuning Overrides (optional)</strong></summary>

| Variable | Purpose |
| --- | --- |
| `CLOUDINARY_API_BASE`, `CLOUDINARY_TIMEOUT_MS` | Mock Cloudinary upload endpoint (default `https://api.cloudinary.com`) and timeout (`15000` ms) |
| `NOTIFY_RETRY_DELAYS_MS`, `NOTIFY_RETRY_INTERVAL_MS`, `NOTIFY_STREAM_HEARTBEAT_MS` | Override retry backoff (`1, 5, 15 min`), retry poll (`30 s`), and SSE heartbeat (`15 s`) |
| `REMINDER_LEADS_MS`, `REMINDER_INTERVAL_MS` | Override journey reminder lead times (`24 h`, `2 h`) and check interval (`1 min`) |
| `TOMTOM_BASE_URL`, `OSRM_BASE_URL`, `PLANNER_TIMEOUT_MS` | Mock planner upstream URLs and timeout (`8000` ms) |
| `PLANNER_REFRESH_MS`, `PLANNER_ROUTE_CACHE_MS`, `PLANNER_ROUTES_PER_MIN` | Live refresh interval (`60000` ms), route cache TTL (`30000` ms, `0` disables), per-visitor rate limit (`20`/min) |
| `PUSH_TEST_HOSTS`, `BREVO_API_BASE`, `RATE_LIMITS` | Local test hosts/mocks and rate-limit toggle (`off` in test runs only) |

</details>

---

## Integrations

### Route Planner (TomTom + OSRM Fallback)

Enable **Search**, **Routing**, **Traffic**, and **Map Display** on your [TomTom](https://developer.tomtom.com/) API key. All requests are proxied server-side so the key never reaches the browser.

- **Live updates:** Active plans refresh every 60s (paused when hidden/offline, stopped after 1h idle), color-code traffic segments, suggest faster alternatives, and alert on ≥3 min ETA changes.
- **Fallback mode:** Without `TOMTOM_API_KEY` (or on TomTom errors/timeouts), place search uses MyBus cities/stops, routes use public OSRM, and maps use OpenStreetMap tiles with a clear notice in the UI.

<details>
<summary><strong>Planner API Endpoints</strong></summary>

| Endpoint | Description |
| --- | --- |
| `GET /api/planner/status` | Active provider, live traffic availability, and map tile config |
| `GET /api/planner/search?q=&near=lat,lon` | Place typeahead suggestions (cached 10 min) |
| `POST /api/planner/routes` | Routes with alternatives, ETAs, and traffic sections (`{ start, end, waypoints (<=5), departAt? }`) |
| `GET /api/planner/tiles/{z}/{x}/{y}.png?style=main\|night` | Proxied map tiles |
| `GET /api/planner/traffic-tiles/{z}/{x}/{y}.png?style=relative0\|relative0-dark\|absolute` | Live traffic flow tiles (cached 1 min) |
| `GET/POST /api/planner/saved`, `PATCH/DELETE /api/planner/saved/:id`, `POST /api/planner/saved/:id/use` | Signed-in user's saved routes (up to 20, deduped, `?sort=recent` or most used) |

</details>

### Community Photos (Cloudinary + Local Storage)

- **Server-side validation & privacy:** Accepts JPEG/PNG/WebP (max 5 MB, 4 photos/post) and strips EXIF/GPS metadata before upload. Talks directly to Cloudinary's signed REST API (no SDK), storing images under `<CLOUDINARY_FOLDER>/<random-id>` tagged `mybus` (`mybus-seed` for seeded data).
- **Responsive delivery:** Cards load `800px`, lightbox `1600px`, and social previews (`og:image`) `1200px` JPEGs with `f_auto,q_auto`.
- **Moderation access control:** Deleting a post or photo removes it from Cloudinary. Hiding/removing a post via moderation switches its Cloudinary assets to `authenticated` delivery (purging public CDN URLs) and restricts local files — only authors and moderators receive signed URLs until restored.

<details>
<summary><strong>Cloudinary Migration &amp; Visibility Sync Commands</strong></summary>

Copy existing local uploads to Cloudinary (idempotent; keeps local files as backup):

```bash
cd backend
npm run migrate:photos -- --dry-run   # preview counts only
npm run migrate:photos                # upload and update DB entries
```

Sync Cloudinary/local visibility for previously moderated posts (updates delivery type only; never deletes):

```bash
cd backend
npm run photos:sync-visibility -- --dry-run
npm run photos:sync-visibility
```

</details>

---

## Production Build

```bash
# Backend -> compiles to backend/dist and starts the API
cd backend && npm run build && npm start

# Frontend -> outputs static bundle to frontend/dist/frontend/browser
cd frontend && npm run build
```

At startup the frontend reads `config.js` (empty in local dev so requests go same-origin via proxy). During Netlify builds, `frontend/scripts/deploy-config.mjs` generates `config.js` (from `API_BASE_URL`) and `_redirects` into the build output.

---

## Deployment

MyBus runs its API on [Render](https://render.com) (`render.yaml`) and its Angular frontend on [Netlify](https://www.netlify.com) (`netlify.toml`). The browser calls the API cross-origin; Netlify proxies only `/share/*` and `/uploads/*` so shared links stay on your frontend domain.

1. **MongoDB Atlas** — Create a cluster, allow `0.0.0.0/0` under Network Access (Render free tier has dynamic IPs), and copy the connection string.
2. **Render** — Click **New → Blueprint** and select this repository. Fill in the prompted environment variables (use `https://example.com` temporarily for `FRONTEND_URL` and `CORS_ORIGINS`). Deploy and verify `<render-url>/api/health` returns `{"status":"ok"}`.
3. **Netlify** — Click **Add new site → Import from Git**, select this repository, set `API_BASE_URL` to your Render service origin (e.g. `https://mybus-api.onrender.com`, without `/api`), and deploy.
4. **Connect Origins on Render** — Update `FRONTEND_URL` and `CORS_ORIGINS` on Render to your live Netlify URL (comma-separated if adding custom domains) and redeploy.

<details>
<summary><strong>Render &amp; Netlify Environment Checklist</strong></summary>

#### Render (`render.yaml`)

| Variable | Required Value |
| --- | --- |
| `NODE_ENV`, `NODE_VERSION`, `TRUST_PROXY`, `PHOTO_STORAGE`, `CLOUDINARY_FOLDER` | Pre-configured by `render.yaml` (`production`, `24`, `1`, `cloudinary`, `mybus/community`) |
| `MONGODB_URI` | MongoDB Atlas connection string (`mybus` database) |
| `JWT_SECRET` | Random string, **32+ characters** (API refuses to start in production if weak or missing) |
| `FRONTEND_URL` | Live Netlify URL (used in emails and shared post links) |
| `CORS_ORIGINS` | Live Netlify origin(s), comma-separated |
| `BREVO_API_KEY` | Brevo API key (**Brevo → SMTP & API → API keys**, not SMTP key) |
| `MAIL_FROM` | Sender verified in Brevo (e.g. `MyBus <no-reply@yourdomain.com>`) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | Optional fallback only when `BREVO_API_KEY` is unset (blocked on Render free plan) |
| `TOMTOM_API_KEY` | TomTom key (Search, Routing, Traffic, Map Display) |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Cloudinary credentials for persistent community photos |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Fixed Web Push keys (keeps subscriptions valid across redeploys) |
| `VAPID_SUBJECT` | Live site URL (`https://your-site.netlify.app`) or a real `mailto:` address |

#### Netlify (`netlify.toml`)

| Variable | Required Value |
| --- | --- |
| `API_BASE_URL` | Render service origin only, e.g. `https://mybus-api.onrender.com` (no `/api` suffix) |

</details>

> [!WARNING]
> - **Never run `npm run seed` against production** — it wipes and recreates trips, bookings, reviews, and community content (it also refuses to run when `NODE_ENV=production`).
> - **Use Cloudinary in production** — Render's local filesystem is ephemeral and wiped on every deploy/restart.

### Free-Plan Notes

- **Cold starts:** Render sleeps free services after ~15 min of inactivity; the first request can take up to a minute, and background jobs (reminders, retries, hold expiry) catch up on wake.
- **Email on Render:** Render's free tier blocks outbound SMTP ports, so use `BREVO_API_KEY` (HTTPS). Disable Brevo's **Authorised IPs** setting (**Brevo → Security**) so Render's dynamic IPs are not rejected. Startup logs show the active transport (`brevo-api`, `smtp`, or `console`).

---

## Scripts

| Workspace | Command | Description |
| --- | --- | --- |
| `backend` | `npm run dev` | Start API with hot reload (`tsx watch`) |
| `backend` | `npm run typecheck` | Run TypeScript type checks without emitting |
| `backend` | `npm test` | Run built-in `node:test` unit & API smoke tests |
| `backend` | `npm run build` / `npm start` | Compile to `backend/dist` and run production server |
| `backend` | `npm run seed` | Reset and seed dev database with sample data |
| `backend` | `npm run trips:extend` | Extend scheduled trips forward in time |
| `backend` | `npm run migrate:photos` | Migrate local community uploads to Cloudinary |
| `backend` | `npm run photos:sync-visibility` | Sync Cloudinary/local visibility for moderated posts |
| `backend` | `npm run community:remove-self-likes` | Clean up historical self-likes on community posts |
| `frontend` | `npm start` | Start Angular dev server (`http://localhost:4200`) |
| `frontend` | `npm run build` | Production Angular build (`frontend/dist/frontend/browser`) |
