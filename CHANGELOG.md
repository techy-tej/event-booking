# Changelog

All notable changes to the **Event Booking: Seat Limits (MERN Lab Task 5)** project are documented in this file.

---

## [2.0.0] — Interactive React Frontend & Live JSON Inspector

### Added
* **React + Tailwind CSS Frontend (`/ui` and `/app`):**
  * Added a single-file React 18 dashboard served directly by Express without requiring a separate frontend build step.
  * **Create Event Form:** Supports manual input and a **Fill Sample** helper button for rapid lab demonstrations.
  * **Event Cards & Capacity Visualization:** Displays remaining seats, booked counts, dynamic progress bars, and `FULL` status badges.
  * **Seat Booking & Cancellation Controls:** Book seats via text input or one-click quick-test pills (`alice@example.com`, `bob@example.com`, `charlie@example.com`), and cancel bookings directly from each attendee badge.
  * **Live JSON API Log:** Captures the last 8 API requests (`GET`, `POST`, `DELETE`) with color-coded HTTP status badges and formatted JSON response payloads.
* **Root Endpoint Metadata:** Added `frontendUrl` to the `GET /` and `GET /api` JSON service summary.

### Changed
* Updated the `Content-Type: application/json` middleware to serve `text/html` exclusively for `/ui` and `/app` while keeping `/` and all `/api/*` endpoints strictly JSON-only.

---

## [1.0.0] — Initial Backend REST Web Service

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