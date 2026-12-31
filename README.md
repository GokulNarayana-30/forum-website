# Forum Labs customer website

Angular SSR customer website in the owner-requested `forum-website` folder. Uses the dependency manifest and lockfile from `../apps/web` without adding packages. The original `apps/web` starter is preserved.

## Run locally

```sh
cd /Users/gokul/forum/forum-website
npm ci --ignore-scripts
npm start -- --host 127.0.0.1 --port 4300 --no-hmr
```

Open http://127.0.0.1:4300. Checks, in the order the publish workflow (`.github/workflows/pages.yml`) runs them:

```sh
npm test -- --watch=false
npx ng build --base-href /
node scripts/prepare-pages.mjs dist/web/browser /
```

The build reads the live catalogue (see Publishing below), so it needs the internet and takes a few minutes.

## Publishing (forumlabs.in)

The site is published as static files on GitHub Pages at forumlabs.in. So that search engines can index the test pages, the build **prerenders the public pages from the live catalogue** at build time (audit I4):

- `/`, `/tests`, every `/tests/<id>` (tests and packages alike; there is no `/packages` route, packages are `/tests/<id>` with ids starting `p-`), `/help`, `/privacy`, `/terms` and `/delete-account`.
- The catalogue is read from the API in `src/app/core/public-config.ts` with public GET requests only (`/catalog/items`, `/catalog/categories`, `/catalog/items/<id>`), with no sign-in and no key.

The build **stops** (non-zero exit, a message starting `[forum-website prerender]` or `[prepare-pages]`) instead of publishing a broken site when the catalogue cannot be read, answers an error or HTTP 429, is empty, has an id that cannot be a page address or a duplicate id, when `public-config.ts` is not in live mode, or when a test page shows the unavailable state or the generic title, or the tests page links a test with no page.

The API allows 120 requests a minute per address. Prerendering keeps the item list once per render worker and paces the per-test requests to at most 100 a minute across all workers, so prerendering about 280 pages adds about 3 minutes to the build. A machine with more than 17 cores is refused up front: build with `NG_BUILD_MAX_WORKERS=8` (or lower). After a 429 the API blocks the address for a minute: wait a minute, then build again (or with `NG_BUILD_MAX_WORKERS=2`). `ng serve` reads the catalogue fresh and unpaced.

`scripts/prepare-pages.mjs` (helpers in `scripts/pages-lib.mjs`) then makes the build ready for GitHub Pages:

- writes `<page>.html` next to every prerendered `<page>/index.html` (for example `tests/tst-hba1c.html`), because GitHub Pages serves `/<page>` from `<page>.html` with 200 but redirects `/<page>` to `/<page>/`;
- writes a `<route>.html` client shell, marked `noindex`, for each private page (cart, sign-in, auth/callback, checkout, payment-status, confirmation, bookings, reports, account, chat), so a direct load or reload answers 200 and the page renders in the browser; these are never prerendered;
- adds a canonical link to every prerendered page;
- generates `sitemap.xml` from the prerendered pages that may be indexed (there is no hand-written sitemap any more), and checks that `robots.txt` points to it;
- copies the client shell to `404.html`, which answers any other address with HTTP 404.

The workflow also builds the site again **every night at 2:17 IST** (owner, 2026-12-29), so the prerendered pages and the sitemap follow the catalogue without a publish. GitHub may start it later when it is busy. It turns the timer off after 60 days without a commit in the publish repository: enable the workflow there again. To build at once, without a commit: `gh workflow run pages.yml -R GokulNarayana-30/forum-website`.

A test added in the admin gets its page and sitemap entry at the **next build**. Until then its direct link shows the client shell with HTTP 404 (the page itself still opens in the browser). Prices and names on the prerendered pages are those of the last build; the browser reads the live catalogue again when the page opens, and the server prices the cart.

## Customer journey

- Home and searchable/filterable tests and packages, individual detail routes with preparation, inclusions, parameters and eligibility.
- Guest cart, sign-in gate and six checkout steps matching `apps/mobile`: Patients → Address → Slot → Preparation → Coupon → Review.
- Desktop checkout has a persistent order summary. Phone checkout shows a collapsible summary before the current step, with Back/Continue fixed above the safe area.
- Phone navigation uses a 60px sticky logo/menu row, with keyboard dismissal and automatic closing after navigation. Home search and horizontally scrolling category shortcuts appear before the shorter hero; the illustration follows featured items. The catalog has compact list cards and an expandable Filter & sort panel. Floating cart appears only with items and is suppressed on Cart/Checkout to keep controls clear.
- Account has a profile summary and five sections: Personal details, Family members, Saved addresses, Notifications and Privacy & help. Desktop uses a sidebar; phone navigation keeps all five sections visible. Profile details are read-only until Edit; Edit details has an optional Email (add, change or clear it; the API's email rule is checked first and a server refusal is shown under the field); adding a member/address opens a focused form with Save/Cancel and local feedback. Existing consent/guardian fields and manual collection addresses are retained. Adding an address can start from a search, the browser's location or (with a Maps key) a pin on a map; the API's `places/search` and `places/resolve` fill street, area and pincode and the pin's latitude and longitude are saved with the address. Editing the pincode by hand drops the pin so the two never disagree.
- Notifications (quick 261201-nha) has the app's Booking updates, Email updates and Reminders switches over `GET`/`PUT /me/notification-preferences`. Each change saves at once and says "Preference saved." or puts the switch back. With no email on the profile, Email updates is off and disabled, with an Add email button that opens Edit details. The app's marketing ("Offers") row is not on the website, because the website asks for no marketing consent. An API without migration `20261201000000_email_updates_channel` (shipped with the next API deploy) reads Email updates as on and refuses to save it ("Couldn’t save. Try again.").
- Checkout asks "Get booking and report updates by email?" after Collection time, before Coupon & review (so before the payment choice), for a signed-in customer whose profile has no email. Save & continue saves only the email (`PATCH /me/details`); Skip saves nothing. It is asked once per booking, again after a booking or sign-out while there is still no email, and nothing about it is stored in the browser. A failed profile read skips it and never blocks checkout.
- Home banners under the hero, from the API's public `GET /home` (up to five). Each shows its eyebrow, headline, body and a button to the matching page (a test, a package, a category, all tests, help, bookings or reports; a coupon or "none" has no button). The picture is the banner's **website picture** (`web_image_url`, about 2:1, for example 1600 × 800 px, subject on the right), set in the admin beside the app's own picture; the app's tall 4:5 picture is never used here. A banner with no website picture is text on the purple gradient. The banners the API seeds when no admin banner exists are shown the same way. A failure reading them hides the strip and never blocks the catalogue.
- A customer who goes back from payment without a coupon is offered the one that saves the most, once (owner, 2026-12-28; `pages/coupon-offer-dialog.ts`): with "← Back" on the last step, and for a booking that waits for its payment. There the window opens by itself after the browser's Back from PayU or Cancel on PayU's page, otherwise with "My bookings"; "Use coupon and pay" lowers the price on the server and opens PayU again. **Never hold up the browser's own Back button**: Google counts that as spam ([back button hijacking](https://developers.google.com/search/docs/essentials/spam-policies)).
- Back from PayU opens the payment page of the waiting booking, also when the browser loads the website again instead of keeping the page (`core/payu-tab.ts`).
- My bookings with server tracking events, and released reports with fresh authenticated document-link requests and access auditing.
- Two ways to pay: online on PayU's page (UPI, card, netbanking) when the server has it switched on, or cash or UPI at collection.
- Explicit empty/error/refusal states, terms/privacy information and help page.

## Preview and live configuration

`src/app/core/public-config.ts` is set to `mode: 'live'`: the site reads the real catalogue from the API. Setting `mode: 'preview'` with empty API values switches to the preview described here. Preview uses only the app's existing sample catalog, fictional people and fixed example slots. It makes no API calls and ends with **Preview complete**, never a fake booking confirmation. Forms for real personal details are hidden in preview.

The live API adapter is connected to the Cloud Run API and the catalogue is verified in a real browser; sign-in and booking are **not proven end to end**. Live mode needs only these public values:

- `mode: 'live'`
- `apiBaseUrl`: the existing NestJS base including `/v1`
- `supabaseUrl`: the existing project's HTTPS URL
- `publishableKey`: a Supabase `sb_publishable_…` public key
- `mapsApiKey` (optional): a Google Maps browser key that turns on the map in the address form. Empty keeps the map off; search and "Use my location" still work. Create it in Google Cloud and restrict it to the HTTP referrer `https://gokulnarayana-30.github.io/forum-website/*` and to the **Maps JavaScript API** only. It is public by design, like the Supabase publishable key; the referrer restriction is what protects it. Google bills map loads to the project, and the map loads only when a customer chooses "Pick on the map".

Never add secrets, service-role keys or database URLs. No `.env` is needed or read by this website. API business data goes only through NestJS; Supabase is used only for Google Auth. API failures in live mode never fall back to sample catalog data.

The owner must allow the website origin in the API's `CORS_ORIGINS` and the exact website `/auth/callback` URL in Supabase's redirect allowlist. Local `127.0.0.1:4300` is a different origin from the existing admin's `localhost:4200`. These external settings were not changed. Also add the exact deployment hostname to `angular.json` → build options → security → allowedHosts; the local build permits only localhost and 127.0.0.1.

The SDK-free Google PKCE implementation follows the API's existing `public-deletion-client.ts`. The sign-in session is kept in this tab's `sessionStorage` (erased when the tab or browser closes, never in local storage): a refresh stays signed in, and the token is renewed with its single-use refresh token, one renewal at a time. A refused refresh token, or sign-out, erases it. A short-lived PKCE verifier, guest item IDs, unresolved checkout key/account ID, the booking whose PayU page is open (with the account ID and the page it was opened from) and the bookings that were offered a coupon can use sessionStorage. Patient names, addresses, report links and diagnostic-consent records are not persisted there.

## Booking safety

Live prices, eligibility, collection fees, coupons and capacity are owned by the server. Booking uses server cart/quote/address/slot IDs, not a client-calculated total. Address changes clear the slot. Review requires preparation acknowledgement and explicit diagnostic consent, without marketing opt-in.

One placement attempt freezes its body and idempotency key in memory. A lost response is recovered using `/checkout/attempts/{key}/order` before retrying the exact same POST. The UI locks edits while that outcome is unresolved. Only an actual `order_placed` response or recovered server order creates a confirmation. Expired quotes/holds and business refusals cannot become confirmation screens.

Only the key/account ID is retained across reload. If a recovered attempt has no server order yet, the website blocks a fresh POST because the original consent record is intentionally not persisted. Check My bookings/support to resolve it. This deliberately conservative recovery path needs live verification before launch.

## Remaining launch work

- Configure and verify the real API, Google callback, CORS, public key and hospital-approved terms, privacy, diagnostic-consent wording and contact details. Current legal copy is explicitly marked as development copy.
- Run DB and e2e proof in Phase 17. These checks have not been performed here.
- Finish secondary parity: editing/removing saved family/addresses, coupon discovery, server-side alias/symptom search, doctor attribution picker and support tickets. Booking details can cancel, reschedule, book a free new collection (after a failed visit or a sample the lab could not use) and get the receipt; which of these show is the server's `actions` answer in the tracking. Help sends no messages.
- Cross-device and accessibility verification, session-expiry UX and uncertain-attempt recovery should be reviewed before public use. No production-readiness claim is made.

Follow `../docs/DECISIONS.md`, `../docs/design/BRAND.md` and `../AGENTS.md`. This owner-requested website work is outside the numbered phase plans; no roadmap phase is marked complete.
