# CashFlow Lite POS Agent Guide

Read this file first before changing or debugging this project.

## Project Shape

- Root package starts both apps with `npm run dev`.
- Backend: `backend`, Express + Prisma, API port `4001`.
- Frontend: `frontend`, Create React App + CRACO, UI port `3002`.
- Main backend app entry: `backend/src/server.js`.
- Backend route registry: `backend/src/routes/module-registry.js`.
- Frontend routes/layout: `frontend/src/App.js` and `frontend/src/core/navigation/config/appNavigation.js`.
- Prisma schema: `backend/prisma/schema.prisma`.

## Current Local Database

- PostgreSQL 18 is installed locally.
- Current project DB URL is stored in ignored env files, not committed.
- Local database currently used by the project:

```txt
postgresql://viswa_pos_user:viswa_pos_password@localhost:5432/viswa_pos?schema=public
```

- Prisma provider is currently `postgresql`.
- Do not switch back to SQLite unless the user explicitly asks.
- If Prisma says a table/column is missing, check schema/migration mismatch first.

## Important Local Env Files

- Root `.env` is used by the backend loader.
- `backend/.env` is also present for Prisma CLI commands from the backend folder.
- Both are gitignored and may contain local secrets.
- Do not commit `.env`, `backend/.env`, DB files, logs, or build output.

## Default Credentials

```txt
owner@pos.com
admin123
```

Seed file:

```txt
backend/prisma/seed.js
```

## Start Commands

Use `cmd /c` on Windows if PowerShell blocks `npm.ps1`.

```powershell
cd "C:\Users\viswa\OneDrive\Desktop\viswa pos table error"
cmd /c npm run dev
```

Backend only:

```powershell
cmd /c npm run start:backend
```

Frontend only:

```powershell
cmd /c npm run start:frontend
```

## Port Conflicts

The project uses:

```txt
Backend: 4001
Frontend: 3002
AdminCore backend: 8000
AdminCore frontend: 3001
```

Check ports:

```powershell
netstat -ano | findstr ":4001 :3002"
```

Stop only the exact conflicting PIDs:

```powershell
taskkill /PID PASTE_PID_HERE /F
```

## Verification Commands

Backend syntax:

```powershell
node --check backend\src\server.js
```

Prisma:

```powershell
cmd /c npm --prefix backend run prisma:validate
cmd /c npm --prefix backend run prisma:generate
```

Backend smoke/deploy check:

```powershell
cmd /c npm --prefix backend run deploy:check
```

Frontend build:

```powershell
cmd /c npm --prefix frontend run build
```

## Database Commands

Enter psql:

```powershell
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" -U viswa_pos_user -d viswa_pos -h localhost
```

Useful psql commands:

```sql
\l
\dt
\d "User"
SELECT email, name, active FROM "User";
\q
```

If migrations fail because Postgres user lacks schema permission, run as `postgres`:

```powershell
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" -U postgres -h localhost -d viswa_pos -c "GRANT USAGE, CREATE ON SCHEMA public TO viswa_pos_user; ALTER SCHEMA public OWNER TO viswa_pos_user;"
```

## Common Failure Patterns

- `EADDRINUSE :4001` or `:3002`: old backend/frontend is still running.
- `Cannot find react-refresh`: frontend dependencies are incomplete; run `cmd /c npm --prefix frontend install`.
- `PrismaClient is not defined`: check `backend/prisma/seed.js` imports `PrismaClient`.
- `type DATETIME does not exist`: SQLite migration SQL is being applied to Postgres.
- `P2021 table does not exist`: DB schema does not match Prisma schema. Check migrations first.
- Red React runtime overlay with 401/403/404/500: inspect the failing API endpoint, auth role, and backend route before changing UI.
- Login invalid after DB switch: verify seed data in Postgres and confirm backend is reading the intended `.env`.

## Core Backend Modules

- Auth: `backend/src/core/auth`
- Businesses/AdminCore sync: `backend/src/core/businesses`, `backend/src/core/admincore`, `backend/src/core/sync`
- Outlets: `backend/src/core/outlets`
- Products/menu: `backend/src/core/products`
- Menu pricing (choice groups, combos, outlet/channel prices, happy hours): `backend/src/core/menu` — every price goes through `menu-pricing.js`
- Staff attendance and tips: `backend/src/core/staff` (`/api/attendance`, `/api/tips`); screens `frontend/src/pages/TimeClock.js`, `Attendance.js`, `Tips.js`
- Customers, loyalty, gift cards: `backend/src/core/customers` (`customer-core.js` holds the bill hooks); payroll: `backend/src/core/staff/payroll.service.js`
- Marketing (WhatsApp/SMS campaigns, automations, webhooks, sender): `backend/src/core/marketing`; the sender starts in `server.js` (`MARKETING_WORKER=off` disables it on an instance)
- Local DB is baselined: apply new migrations with `cmd /c npm --prefix backend run prisma:deploy` (back up first)
- Permissions: one key per screen in `backend/src/shared/constants/access.constants.js` (mirrored in `frontend/src/lib/pos.js`); guard routes with `requirePermission`/`requireAnyPermission`, not role names, unless it is manager authority
- Billing/orders: `backend/src/core/billing`, `backend/src/core/orders`
- KOT/kitchen: `backend/src/features/kitchen/kot`
- QR ordering/table management: `backend/src/features/sales-extensions/qr-ordering`, `backend/src/features/sales-extensions/table-management`
- QR Studio: `backend/src/features/sales-extensions/qr-studio` (printed design on all plans via `/api/table-management/qr-design`; smart codes `/q/<token>`, guest-menu branding and per-code performance under `/api/qr-studio`, plan feature `qr-studio` on Growth/Enterprise). Frontend `frontend/src/core/qr` — every printed code is decoded with jsQR before save/print (`qrArt.js`).
- Reports: `backend/src/core/reports` — reports read bills in batches (`report-scan.js`) or from saved daily totals (`dashboard/sales-rollup.js`: `sales-day:`/`report-day:` documents, recomputed for any day whose bills changed); all days/hours use the business time zone (`shared/utils/business-time.js`, profile `timezone`). Pass instants to raw SQL with `sqlTime()` (database/prisma/sql-time.js). Never load all bills of a business into memory.
- Backups: `backend/src/core/backup` (nightly encrypted S3-compatible backup, verify, retention, restore, drill); `npm --prefix backend run backup:drill`
- Scale benchmark (isolated fixture): `node backend/scripts/scale-bench.mjs seed|bench|clean`
- Inventory: `backend/src/core/inventory`
- Printer/payment foundations: `backend/src/core/printer`, `backend/src/core/payments`
- Receipt printer helper: Windows PowerShell script `frontend/public/printer-helper/pos-printer-helper.ps1` (paired from Settings > Receipt printers with a one-time code; installed as a logon task). Backend `core/printer/printer-helpers.service.js` (pairing/keys), `receipt-layout.js` (one layout for GDI and ESC/POS), `receipt-printing.service.js`; jobs in `print:` documents (`services/printer/printer.service.js`). Till/Bills buttons: `frontend/src/core/billing/receipt/ReceiptPrintActions.jsx`, browser print stays the fallback. Offline: the helper serves `127.0.0.1:17777` (`/status`, `/print`) to the POS origins only; the till builds the layout itself (`frontend/src/core/printer/receiptLayout.js`, keep in step with the backend one) via `localHelper.js`. Test: `backend/scripts/printer-helper-tests.mjs`.

## Frontend Areas

- Auth/session: `frontend/src/contexts/AuthContext.js`, `frontend/src/lib/sessionSlots.js`
- Active outlet state: `frontend/src/core/outlets/store/ActiveOutletContext.jsx`
- Dashboard: `frontend/src/pages/Dashboard.js`
- Billing: `frontend/src/pages/Billing.js`
- QR management/menu: `frontend/src/pages/QrManagement.js`, `frontend/src/pages/QrOrdering.js`
- Chef/waiter: `frontend/src/pages/Chef.js`, `frontend/src/pages/Waiter.js`
- Products: `frontend/src/pages/Products.js`
- Reports: `frontend/src/pages/Reports.js`
- Reservations/planner: `frontend/src/pages/ReservationPlanner.js`

## AdminCore Link

AdminCore project path:

```txt
C:\Users\viswa\OneDrive\Desktop\pos admin panel - Copy\pos admin panel not 1drive
```

POS exposes these AdminCore-facing routes:

```txt
GET /api/admincore/connection
GET /api/admincore/health
GET /api/businesses
GET /api/sync/export/businesses
GET /api/sync/export/outlets
GET /api/sync/export/products
GET /api/sync/export/orders
GET /api/sync/export/staff
GET /api/sync/export/inventory
GET /api/sync/export/tables
GET /api/sync/export/reservations
GET /api/sync/logs/admincore
GET /api/admincore/capabilities           (exports list, feature_control, plan_catalog, export_contract)
GET /api/admincore/plans                  (plan catalog: core_modules, feature_keys, limits, admincore_map)
GET /api/admincore/tenants/:id/features   (business + outlet switches, version)
PUT /api/admincore/tenants/:id/features   (merge, idempotent request_id, audit row, live refresh)
```

Phase 1 contract (AdminCore `docs/pos-phase1-contract.md`): the 14 extra exports live in `backend/src/core/sync/phase1-exports.js` (cashier-shifts, shift-swaps, inventory-batches, qr-links, qr-link-scans, qr-brands, dining-areas, payment-gateway, marketing-templates, marketing-config, pay-profiles, report-schedules, printer-jobs, backup-status). They never export secrets, guest device data, salaries, tax ids, bank details, email addresses or receipt payloads. `hardware` is one row per printer helper; `notifications`, `import-export` and `webhooks` were placeholders and are no longer served. Feature control: `backend/src/core/admincore/feature-control.service.js`. Test: `backend/scripts/admincore-phase1-tests.mjs`.

Feature switches: business switches come from `FeatureToggle` (a key with no stored row follows the plan); outlet switches (`OutletFeatureToggle`) only narrow and are enforced by `featureMiddleware` on requests naming `outlet_id`, by KOT creation and by QR Studio. A plan/subscription update only turns off keys no longer allowed and turns on newly allowed keys; it never resets other switches. `inventory` is a plan feature (Growth/Enterprise): `/api/inventory` is gated, billing stock deduction is not. Test fixtures that use inventory routes need a `saas:<business>` document with an Enterprise plan.

Do not edit the AdminCore project from this repo unless the user explicitly asks and grants permission.

## Deployment

- Render backend config: `render.yaml`.
- Vercel frontend config: `frontend/vercel.json`.
- Deployment instructions: `DEPLOYMENT.md`.
- For production Render/Vercel, set real public URLs in:

```txt
CORS_ORIGINS
POS_BASE_URL
QR_PUBLIC_BASE_URL
REACT_APP_BACKEND_URL
REACT_APP_PUBLIC_FRONTEND_URL
```

## Security controls

See `SECURITY_REGISTER.md` for the hardening done so far, required production env vars and known open items.
New tests run inside `deploy:check`: `security-hardening`, `tenant-lifecycle`, `user-admin-policy`, `billing-integrity`, `access-control`, `production-flow`. Migration `20260930120000_money_decimal_integrity` makes money exact DECIMAL; use `toPlainNumbers` in `database/prisma/client.js` if you add a second Prisma client.

## Working Rules For Agents

### Quality requirements for every new feature and repair

- Use `PROJECT_AUDIT_2026-10-25.md` as the tracked repair backlog. Update status with evidence; do not mark the whole audit complete after one batch.
- Persist operational writes in PostgreSQL through the existing services/ledger. Never use process-local arrays for user-created operational records.
- Enforce both business and outlet scope on the API; frontend filters alone are insufficient.
- Use the shared frontend `lib/apiUrl`, `lib/apiData` and quantity/currency formatters. Do not copy API URL fallback logic into new screens.
- Show actual workflow status. Creating a pending transfer is not restocking an outlet, and queueing a sync notification is not successful synchronisation.
- Metrics must have a defined data source, location, date range and denominator. Do not show hardcoded counts, invented zeroes or forecasts without enough history.
- Keep browsing screens compact. Put item-specific editing and optional details in an appropriate detail view, rather than repeating forms on every list row.
- Preserve dirty edits during refresh, guard against stale outlet responses, and provide usable paging/search instead of silently truncating lists.
- Test response handling with the real unwrapped API format as well as envelopes. Browser checks must inspect successful data loading and relevant actions, not only component presence.
- Use isolated fixtures for checks. Keep inactive test records out of operational selectors and do not hard-delete historical data as a cleanup shortcut.
- Report exactly what was verified and what remains dependent on credentials, deployment or operator data. Do not promise future work will have zero issues.

- Before changing code, reproduce or identify the exact failing endpoint/component.
- Prefer focused fixes over broad rewrites.
- Do not remove routes or modules just because they appear unused.
- Keep outlet and tenant concepts intact; this is a SaaS/multi-business POS.
- Preserve current architecture unless the user asks for a larger refactor.
- Use `rg` for searching.
- Use `apply_patch` for manual edits.
- Do not run destructive DB reset/migration commands without explicit approval.
- Do not change Prisma provider or `DATABASE_URL` without explicit approval.
- Run relevant checks before claiming a fix is complete.
