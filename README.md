# Niwas

Niwas is a property management platform; the name is Hindi for a home or residence. This is a working first version of the platform described in the engineering specification: owners, property managers, tenants and vendors, each with their own sign-in and their own view of the same data.

Two loops work end to end:

1. **Rent.** Add a property and unit, onboard a tenant, create and activate a lease. The system builds the rent schedule, issues invoices, sends reminders, marks late invoices overdue and charges the late fee. The tenant pays online; the owner or manager can record cash, cheque or bank transfer. Every payment gets a receipt, and a payout record for the owner.
2. **Maintenance.** A tenant reports a problem with photos. The manager triages it and asks vendors for quotations. Vendors quote line by line without seeing each other's prices. The manager recommends one, the owner approves, the vendor does the work with before and after photos, the tenant or manager confirms it, and the cost lands in the expense ledger.

Payments, SMS and WhatsApp run against stand-ins for now (see [What is simulated](#what-is-simulated)). No real money moves and no real message is sent.

## Run it

You need Node.js 22 or later and Docker Desktop (for PostgreSQL).

First time only:

```powershell
npm install
```

```powershell
npm run setup
```

```powershell
npm run db:up
```

```powershell
npm run db:migrate
```

```powershell
npm run build
```

`npm run setup` writes a `.env` file with random secrets. It does not overwrite one that exists.

Then start the two servers, each in its own terminal:

```powershell
npm run start:api
```

```powershell
npm run start:web
```

Load the demo data (once, with the API running):

```powershell
npm run db:seed
```

Open <http://localhost:3000>. Use `localhost`, not `127.0.0.1`: the sign-in cookie and the return from the payment page are tied to that name.

## Demo accounts

Sign-in is by phone number and a one-time code. In development the code is shown on the sign-in page instead of being sent by SMS, and the page lists these accounts so you can pick one:

| Role | Phone | What to try |
|---|---|---|
| Owner | 90000 00001 | Dashboard, the three approvals waiting, payments, audit trail, create a lease |
| Property manager | 90000 00002 | Task list, triage a request, compare quotations, record a cash payment |
| Tenant | 90000 00003 | Pay the Rs 25,000 still due, follow the bathroom leak request |
| Vendor A | 90000 00011 | Answer the open quotation request for terrace waterproofing |
| Vendor B | 90000 00012 | Finish the tap repair that is in progress |
| Vendor C | 90000 00013 | The recommended quotation for the bathroom leak |

The seed creates one owner with 10 properties rented at Rs 50,000 a month each. This month Rs 4,75,000 of Rs 5,00,000 is collected and Rs 25,000 is pending. Seven maintenance requests are open and three are waiting for the owner. The bathroom ceiling leak has three quotations: Vendor A Rs 26,000, Vendor B Rs 19,500, Vendor C Rs 23,000 (recommended).

One applicant, Tara Bhatt, is approved and has no lease yet, so the owner or manager can try "Create lease" for one of the two vacant units.

Every name, business and address in the seed is invented, and the phone numbers are from a range that is not issued to subscribers.

To start again from an empty database, stop the API, then:

```powershell
npm run db:reset
```

Start the API again and run `npm run db:seed`.

## Read-only demo on GitHub Pages

A copy of the web app with the demo data is published at <https://raiden-56.github.io/Niwas/>. Choose a demo account on its sign-in page to look around as that person.

GitHub Pages serves plain files only, so that copy has no API server and no database behind it. It is the same web app, built so that it answers its own requests from answers recorded from a seeded local installation:

- Every screen opens and shows the demo data as it was when it was recorded. The date in the top bar and readings such as "3 days left" stand still at that moment.
- Anything that would change data (saving a form, paying, approving, uploading) is refused with a message. Nothing is saved.
- Lists can still be filtered and searched; the demo narrows the recorded list itself.
- There is no real sign-in. Nothing in it is private: every name, number and amount is the invented seed data.

To run the platform for real, with data that changes, it needs a host that runs the API and PostgreSQL, as in [Run it](#run-it).

To rebuild and publish the demo after changing the app:

1. Start the database, the API and the web app with the seed data, as in [Run it](#run-it).
2. `npm run demo:capture` signs in as each demo account in headless Chrome, opens every screen and records what the API answered into `apps/web/demo-data/`. It takes about 20 minutes and only reads. Set `CHROME_PATH` if Chrome is not in its usual place.
3. `npm run demo:build` writes the site to `apps/web/out/`, built to be served from `/Niwas`. For another folder use `npm run demo:build -- --base=/folder`, and `--base=` for the root of a domain.
4. `npm run demo:serve` serves it at <http://localhost:4173/Niwas/> so you can check it first.
5. `npm run demo:publish` pushes `apps/web/out/` to the `gh-pages` branch, which GitHub Pages serves.

The demo build replaces `apps/web/.next`, so run `npm run build` again before `npm run start:web`. The code that stands in for the server is in `apps/web/src/lib/demo.ts`; a normal build never runs it.

## What is in the box

```
apps/api          NestJS API (TypeScript, ES modules), one deployable, one module per business area
apps/web          Next.js web app for all four roles
packages/types    The API contract as TypeScript types, shared by both apps
docs/api          The same contract as endpoint tables
docs/design       The design guidelines the web app follows (colour, type, spacing, components, layouts)
infrastructure    Docker Compose file for PostgreSQL 16
scripts           setup (writes .env) and seed (demo data)
tests/e2e         End-to-end tests that drive the running API over HTTP
```

The web app's look is the Estate theme: stone-grey surfaces, one evergreen accent, a night sidebar and one night panel per screen, and a brass key tag as its mark. Every value is a token in `apps/web/src/app/globals.css`, and the rules for adding a screen are in [docs/design/guidelines.md](docs/design/guidelines.md).

The API follows the specification's architecture: a modular monolith over PostgreSQL, REST under `/api/v1`, errors as RFC 9457 problem documents with a stable `code`.

## Safeguards that are built in

- **Tenant isolation in the database.** Every row carries `organization_id` and PostgreSQL row-level security enforces it. The API connects as a role that cannot bypass it, so a missed `WHERE` clause cannot leak another organization's data. A request for something outside your scope gets 404, not 403.
- **Roles and scope on every endpoint.** A manager sees only assigned properties; a tenant only their own lease, invoices and requests; a vendor only jobs they were invited to or given, and never another vendor's quotation.
- **Sign-in.** One-time codes are stored hashed, expire in 5 minutes, lock after 5 wrong attempts and are rate limited. Access tokens last 15 minutes. The refresh token lives only in an httpOnly, SameSite=Strict cookie, rotates on every use, and reuse of an old one signs the whole session family out.
- **Payments.** No card or bank detail ever reaches this system: the payer enters those on the gateway's page. The amount is checked on the server. An invoice is settled only by a gateway webhook whose HMAC-SHA256 signature over the raw body verifies, and a webhook delivered twice is applied once. A payment that arrives for an invoice already settled is refunded automatically. The platform never holds rent; it records what the gateway pays out to the owner.
- **Quotations.** The system never picks a vendor. It marks facts (lowest, fastest, longest warranty). Nothing is preselected on the approval form. A manager who recommends a quotation that is not the lowest must say why. Approving a quotation other than the recommended one (or, when none was recommended, one above the lowest total) needs a written reason, and a manager can approve only up to the limit the owner set.
- **Audit trail.** Every change of state writes an audit entry in the same transaction. Entries cannot be updated or deleted by the application, and each carries the hash of the one before it, so tampering is detectable (`GET /api/v1/audit-logs/verify`).
- **Files.** Uploads go through short-lived signed URLs, are limited to images and PDF up to 10 MB, and are checked against their real file signature before anything can use them.
- **Retries.** `POST` requests accept an `Idempotency-Key`, so a retried request does not act twice. Updates use `If-Match` so two people cannot silently overwrite each other.

## What is simulated

| Piece | Now | To go live |
|---|---|---|
| Payment gateway | A sandbox gateway that shows a test checkout page and sends signed webhooks | Write a Razorpay or Cashfree adapter for the `PaymentGatewayPort` in `apps/api/src/modules/payment/gateway.ts`, with your merchant account and keys |
| One-time codes | Shown on screen (`DEV_EXPOSE_OTP=true`) | An SMS provider account and, in India, a registered DLT template |
| SMS, WhatsApp, email, push | Written to the API log; in-app notifications are real | Provider accounts and approved templates |
| File storage | Local folder `var/files` | An object store (S3-compatible) and a malware scanner |

The API refuses to start with `NODE_ENV=production` while the sandbox gateway or on-screen codes are enabled.

## Tests

With the API running, 87 end-to-end tests drive it over HTTP (sign-in and isolation, rent and payments, maintenance and quotations):

```powershell
npm run test:e2e
```

The tests create their own organizations in the same database and leave them there. They do not touch the demo organization, but reset and re-seed afterwards if you want a clean database.

10 unit tests cover the rent date arithmetic and the signing helpers:

```powershell
npm test
```

The web app has no automated tests yet. It was checked by hand in a browser: the owner dashboard and quotation approval, a tenant rent payment through the sandbox checkout to the receipt, the manager and vendor home screens, and the layout at phone width. Printed pages (receipt, invoice, lease, work order) and keyboard-only use (tab order, visible focus, menus, forms) were checked with scripted runs of headless Chrome; those scripts are not part of the repository.

## Background jobs

Two jobs run inside the API on a timer: the rent job (issues invoices, sends reminders, marks invoices overdue, charges late fees, ends leases) and the maintenance job (quotation and work-order deadlines, resolve-by times). In development an owner can run either at once with `POST /api/v1/admin/jobs/rent-cycle` or `POST /api/v1/admin/jobs/maintenance-cycle`, optionally with `{ "as_of": "2027-01-06" }` to see what a later date would do. Both refuse `as_of` in production.

## The name in the code

The product is called Niwas wherever a person sees it: the sign-in page, the sidebar and the browser tab. That comes from one constant, `APP_NAME` in `apps/web/src/components/ui/Page.tsx`. The package names (`property-management`, `@pm/*`), the database name, the Docker project and the session cookie keep their earlier names, because renaming them would mean recreating the database and signing everyone out.

## Differences from the specification

These were deliberate, to get a working first version; none changes the API contract.

- One PostgreSQL schema instead of one per module. Module boundaries are kept in the code.
- No Redis or BullMQ yet. Notifications go through a transactional outbox with an in-process relay; the rent job and rate limiter run in-process. `PROCESS_ROLE` (`all`, `api`, `worker`, `scheduler`) already separates the roles for when they move to separate containers. Until then, run a single API instance.
- npm workspaces instead of pnpm and Turborepo.
- A user has one role per organization, stored on the membership. The specification's separate roles and permissions tables are not there.
- Managers and owners are referenced directly as users; there are no separate owner, property-manager or payout-account tables.
- Buildings and floors exist in the database but have no screens; a unit records its floor number.
- Lists return everything (capped at 500 rows) instead of paging by cursor.

## Not built yet

- The React Native mobile app. The web app is responsive and works on a phone browser.
- Real payment gateway, SMS, WhatsApp, email and push providers (see above).
- Lease documents and e-signature. Signing is recorded by the manager.
- Move-in and move-out inspections, the documents library, reports and exports.
- Owner payout accounts and bank reconciliation of settlements.
- Subscription billing for the platform itself, and the platform admin console.
- Step-up verification (a fresh one-time code) before sensitive actions such as refunds.
- Smaller gaps in what is there: an expense cannot be edited from the web app (void it and enter it again), a vendor cannot discard a draft quotation, and a work order cannot be cancelled on its own once the vendor has accepted it.
- Everything the specification marks V1, V2 or Future-AI.
