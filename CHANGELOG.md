# Changelog

All notable changes to the **Event Booking: Seat Limits (MERN Lab Task 5)** project are documented in this file.

## \[3.1.0\] — UI Redesign & Logo

### Added
* **Seatly logo set (`/logo`):** mark, horizontal lockup (dark and light), favicon, and PNG exports. The wordmark is converted to outlines, so the SVGs have no font dependency.
* **Seat map:** every event shows one seat per capacity seat; booked seats fill in. Events above 48 seats fall back to a progress bar.
* **Ticket-style event cards** with a date stub, a perforated edge, and notches cut out of the card shape (responsive: the stub moves to the top on phones).
* **Live API status** in the header (connecting / connected / unreachable) and summary stats (events, seats booked, seats open, full events).
* **Toast notifications** that auto-dismiss, a collapsible **API log**, a **Copy ID** button, avatar chips for attendees, and a seat preview in the create form.
* Accessible labels, visible keyboard focus, and `prefers-reduced-motion` support.

### Changed
* Frontend restyled with a new palette and typography (Bricolage Grotesque, Figtree, JetBrains Mono). On phones, events now appear before the API log.
* Event dates are now formatted in UTC so they no longer show the previous day in timezones behind UTC.
* No API, schema, or test-suite changes: every route and response is identical to `v3.0.0`.

## \[3.0.0\] — Duplicate Event/Email Validation & Event Cancellation

### Added

* **Duplicate Event Prevention (`POST /api/events`):**
  * Added `normalizeEventName()` (trims and collapses repeated whitespace) and `normalizeEventDate()` (normalizes to UTC midnight `YYYY-MM-DDT00:00:00.000Z`).
  * Added a case-insensitive compound unique index (`{ name: 1, date: 1 }`) on `eventSchema` and pre-insert duplicate lookup returning `409 Conflict` with `existingEvent`.
  * Added handling for MongoDB duplicate key errors (`code === 11000`) in the global JSON error middleware.
* **Email Validation & Duplicate Email Prevention (`POST /api/events/:id/book`):**
  * Replaced generic attendee text extraction with `extractEmail()` enforcing `EMAIL_REGEX` validation (`400 Bad Request` on invalid formats) and lowercase normalization.
  * Added schema-level array validation on `attendees` to guarantee all stored entries are unique, valid email addresses, paired with atomic `$addToSet` updates.
* **Full Event Cancellation (`DELETE /api/events/:id`):**
  * Added endpoint to cancel and delete an entire event by MongoDB ObjectId (`200 OK`, or `404 Not Found` if missing).
* **Frontend UI Controls (`/ui`):**
  * Added **Test Duplicate (409)** and **Cancel Event** action buttons to every event card.
  * Updated the attendee booking input to `type="email"` and switched payloads to `{ email }`.
* **Expanded Evaluation Test Suite (`bun server.js --test`):**
  * Added assertions verifying `409 Conflict` on duplicate event creation (with extra whitespace and different casing) and `400 Bad Request` on malformed attendee email addresses.

## \[2.0.0\] — Interactive React Frontend & Live JSON Inspector

### Added

* **React + Tailwind CSS Frontend (`/ui` and `/app`):**
  * Added a single-file React 18 dashboard served directly by Express without requiring a separate frontend build step.
  * **Create Event Form:** Supports manual input and a **Fill Sample** helper button for rapid lab demonstrations.
  * **Event Cards & Capacity Visualization:** Displays remaining seats, booked counts, dynamic progress bars, and `FULL` status badges.
  * **Seat Booking & Cancellation Controls:** Book seats via input or one-click quick-test pills (`alice@example.com`, `bob@example.com`, `charlie@example.com`), and cancel bookings directly from each attendee badge.
  * **Live JSON API Log:** Captures the last 8 API requests (`GET`, `POST`, `DELETE`) with color-coded HTTP status badges and formatted JSON response payloads.
* **Root Endpoint Metadata:** Added `frontendUrl` to the `GET /` and `GET /api` JSON service summary.

### Changed

* Updated the `Content-Type: application/json` middleware to serve `text/html` exclusively for `/ui` and `/app` while keeping `/` and all `/api/*` endpoints strictly JSON-only.

## \[1.0.0\] — Initial Backend REST Web Service

### Added

* **MongoDB & Mongoose Schema (`Event`):** Defined `name`, `date`, `capacity` (integer $\ge 1$), and `attendees` with timestamps.
* **Core REST Endpoints (Strict JSON Output):**
  * `GET /` and `GET /api` — Service health and endpoint directory.
  * `POST /api/events` — Create an event with input validation (`201 Created`).
  * `GET /api/events` — List all events sorted chronologically (`200 OK`).
  * `GET /api/events/:id` — Retrieve a single event by ObjectId (`200 OK`).
  * `POST /api/events/:id/book` — Atomic seat booking enforcing duplicate rejection (`409`) and full-capacity rejection (`409`).
  * `DELETE /api/events/:id/book` — Atomic booking cancellation that frees a seat (`200 OK`).
* **Database Connection Resilience:** Added automatic fallback to spawn a local `mongod` instance in `./.mongodb-data` (or `mongodb-memory-server`) if the system MongoDB daemon is not running.
* **Built-In Evaluation Test Suite:** Added `bun server.js --test` verifying all 7 lab evaluation assertions.