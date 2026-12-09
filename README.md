<p align="center"><img src="./logo/logo-lockup.svg" alt="Seatly" height="72" /></p>

# Event Booking: Seat Limits — Full-Stack MERN App (`v3.0.0`)

A **MERN Stack (MongoDB, Express, React, Node.js/Bun)** web application and RESTful web service built for **Exercise 1 — Task 5: Event Booking (Seat Limits)**.

This `v3.0.0` release completes the application by adding **duplicate event prevention**, **strict attendee email validation with duplicate email rejection**, and **full event cancellation (`DELETE /api/events/:id`)** across both the REST API and the interactive React frontend (`/ui`), while preserving **strict JSON-only responses** across `/` and all `/api/*` endpoints.

## Lab Evaluation Criteria

* **Event Creation & Uniqueness:** Create events with `name`, `date`, and `capacity`, while rejecting duplicate events (same name case-insensitively on the same date) with `409 Conflict`.
* **Seat Limit Enforcement:** Reject bookings with `409 Conflict` once `attendees.length >= capacity`.
* **Email Validation & Duplicate Booking Prevention:** Validate attendee email formatting (`400 Bad Request` if invalid) and reject duplicate email bookings (case-insensitive) on the same event with `409 Conflict`.
* **Seat & Event Cancellation:** Cancel individual bookings (`DELETE /api/events/:id/book`) to free a seat, or cancel an entire event (`DELETE /api/events/:id`).
* **Strict JSON Output:** Every API response—including validation errors (`400`), missing resources (`404`), rule conflicts (`409`), and server errors (`500`)—is returned strictly in JSON format.

## Key Features

* **Duplicate Event Guard (`POST /api/events`):**
  * Normalizes event names (trims and collapses repeated whitespace) and normalizes dates to UTC calendar days (`YYYY-MM-DDT00:00:00.000Z`).
  * Enforces uniqueness both at the application layer and via a MongoDB case-insensitive compound unique index (`{ name: 1, date: 1 }`), returning `409 Conflict` on duplicates.
* **Strict Email Validation & Duplicate Email Guard (`POST /api/events/:id/book`):**
  * Validates attendee email addresses against `EMAIL_REGEX` and normalizes them to lowercase.
  * Uses atomic conditional updates (`findOneAndUpdate` with `$ne`, `$expr`, `$lt`, `$size`, and `$addToSet`) to prevent race conditions and duplicate bookings.
* **Full Event Cancellation (`DELETE /api/events/:id`):**
  * Allows cancelling and deleting an entire scheduled event via API or directly from the event card in the UI.
* **Interactive React + Tailwind CSS Frontend (`/ui`):**
  * Create events, test duplicate event rejection (`Test Duplicate (409)`), cancel entire events (`Cancel Event`), book seats via email input or quick-test pills, and inspect every response in the **Live JSON API Log**.
* **Zero-Config Local MongoDB Fallback:** Automatically connects to `MONGO_URI` or `127.0.0.1:27017`, and if the `mongod` service isn't running yet, spawns a local `mongod` instance in `./.mongodb-data` (with optional `mongodb-memory-server` fallback).
* **Built-In Evaluation Test Suite:** Run `bun server.js --test` to automatically verify all 9 lab evaluation assertions end-to-end.

## Prerequisites & Installation

* **Runtime:** [Bun](https://bun.sh/) (`v1.0+`) or [Node.js](https://nodejs.org/) (`v18+`)
* **Database:** [MongoDB](https://www.mongodb.com/) (`mongod` installed locally or a MongoDB Atlas URI)

### Install Dependencies

```bash
# Using Bun
bun add express mongoose

# Or using npm
npm install express mongoose
```

## Running the Application

### 1. Run Automated Evaluation Tests

```bash
bun server.js --test
# or: node server.js --test
```

### 2. Start the Server

```bash
bun server.js
# or: node server.js
```

Once running:
* **Interactive React Frontend:** `http://localhost:3000/ui` (alias: `http://localhost:3000/app`)
* **JSON REST API Base:** `http://localhost:3000/api/events`

## Database Schema (`Event`)

| Field | Type | Constraints / Notes |
| :--- | :--- | :--- |
| `name` | `String` | Required, trimmed; unique per `date` (case-insensitive compound index) |
| `date` | `Date` | Required, normalized to UTC midnight (`YYYY-MM-DD`) |
| `capacity` | `Number` | Required, integer $\ge 1$ |
| `attendees` | `[String]` | Default `[]`; validated as unique, normalized lowercase email addresses |
| `createdAt` | `Date` | Auto-generated timestamp |
| `updatedAt` | `Date` | Auto-generated timestamp |

## Routes & API Endpoints

| Method | Endpoint | Response Type | Description | Success Status |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/ui` or `/app` | `text/html` | Interactive React + Tailwind CSS dashboard | `200 OK` |
| `GET` | `/` or `/api` | `application/json` | Service health check, UI link, and endpoint directory | `200 OK` |
| `POST` | `/api/events` | `application/json` | Create a new event (rejects duplicate name + date with `409`) | `201 Created` |
| `GET` | `/api/events` | `application/json` | List all events sorted by date | `200 OK` |
| `GET` | `/api/events/:id` | `application/json` | Fetch a single event by MongoDB ObjectId | `200 OK` |
| `DELETE` | `/api/events/:id` | `application/json` | Cancel and delete an entire event by ObjectId | `200 OK` |
| `POST` | `/api/events/:id/book` | `application/json` | Book a seat for a valid, non-duplicate attendee email | `200 OK` |
| `DELETE` | `/api/events/:id/book` | `application/json` | Cancel an attendee's booking and free a seat | `200 OK` |

## Sample `curl` Usage

### 1. Create an Event

```bash
curl -X POST http://localhost:3000/api/events \
  -H "Content-Type: application/json" \
  -d '{
    "name": "MERN Stack Workshop",
    "date": "2026-12-20",
    "capacity": 2
  }'
```

* Returns `201 Created` on success.
* Returns `409 Conflict` if an event with the same name (case-insensitive) already exists on `2026-12-20`.

### 2. Book a Seat

*(Accepts `email`, `attendee`, `name`, or `user` in the JSON body; value must be a valid email address.)*

```bash
curl -X POST http://localhost:3000/api/events/<EVENT_ID>/book \
  -H "Content-Type: application/json" \
  -d '{"email": "alice@example.com"}'
```

* Returns `200 OK` when a seat is reserved.
* Returns `400 Bad Request` if the email is missing or malformed.
* Returns `409 Conflict` if `alice@example.com` has already booked this event or if `remainingSeats` is `0`.

### 3. Cancel a Single Booking (Frees 1 Seat)

```bash
curl -X DELETE http://localhost:3000/api/events/<EVENT_ID>/book \
  -H "Content-Type: application/json" \
  -d '{"email": "alice@example.com"}'
```

* Returns `200 OK` and increments `remainingSeats` by `1`.
* Returns `404 Not Found` if the email has not booked the event.

### 4. Cancel an Entire Event

```bash
curl -X DELETE http://localhost:3000/api/events/<EVENT_ID>
```

* Returns `200 OK` with the deleted event details, or `404 Not Found` if the ID does not exist.

## Version History

* **`v1.0.0`:** Core backend REST API with MongoDB/Mongoose, seat limit & duplicate booking rules, JSON-only error handling, and automated test suite.
* **`v2.0.0`:** Interactive React + Tailwind CSS frontend (`/ui`) with live JSON API inspector, quick-test booking pills, and seat capacity progress indicators.
* **`v3.0.0` (Current):** Duplicate event prevention (normalized name + date compound unique index), strict email format validation & duplicate email rejection, and full event cancellation (`DELETE /api/events/:id`).

## License

This project is licensed under the **GNU General Public License v3.0 (GPL-3.0)** — see the [LICENSE](./LICENSE) file for details.