# Event Booking: Seat Limits — Full-Stack MERN App (`v2.0.0`)

A **MERN Stack (MongoDB, Express, React, Node.js/Bun)** web application and RESTful web service built for **Exercise 1 — Task 5: Event Booking (Seat Limits)**.

This `v2.0.0` release builds on the `v1.0.0` backend REST API by adding an **interactive React + Tailwind CSS frontend** at `/ui` (and `/app`) alongside a **Live JSON API Log** inspector, while preserving **strict JSON-only responses** across `/` and all `/api/*` endpoints.

## Lab Evaluation Criteria

* **Event Creation:** Create events with `name`, `date`, and `capacity`.
* **Seat Limit Enforcement:** Reject bookings with `409 Conflict` once `attendees.length >= capacity`.
* **Duplicate Booking Prevention:** Reject duplicate attendee bookings (case-insensitive) on the same event with `409 Conflict`.
* **Seat Cancellation:** Cancelling an existing booking removes the attendee and frees up a seat.
* **Strict JSON Output:** Every API response—including validation errors (`400`), missing resources (`404`), rule conflicts (`409`), and server errors (`500`)—is returned strictly in JSON format.

## Key Features

* **Interactive React + Tailwind CSS Frontend (`/ui`):**
  * Create events with custom or one-click sample values.
  * View real-time seat availability, capacity progress bars, and `FULL` badges.
  * Book seats via form input or one-click quick-test pills (`alice@example.com`, `bob@example.com`, `charlie@example.com`) to verify duplicate and full-event rejections.
  * Cancel individual bookings with a single click to immediately free a seat.
* **Live JSON API Log:** Built-in response inspector inside the UI showing every HTTP method, endpoint, status code, and raw JSON payload in real time.
* **Atomic Database Updates:** Uses MongoDB `findOneAndUpdate` with `$ne`, `$expr`, `$lt`, `$size`, `$push`, and `$pull` to prevent race conditions when multiple requests compete for the last seat.
* **Zero-Config Local MongoDB Fallback:** Automatically connects to `MONGO_URI` or `127.0.0.1:27017`, and if the `mongod` service isn't running yet, spawns a local `mongod` instance in `./.mongodb-data` (with optional `mongodb-memory-server` fallback).
* **Built-In Evaluation Test Suite:** Run `bun server.js --test` to automatically verify all 7 lab evaluation assertions end-to-end.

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
| `name` | `String` | Required, trimmed |
| `date` | `Date` | Required |
| `capacity` | `Number` | Required, integer $\ge 1$ |
| `attendees` | `[String]` | Default `[]`; stores normalized lowercase attendee identifiers |
| `createdAt` | `Date` | Auto-generated timestamp |
| `updatedAt` | `Date` | Auto-generated timestamp |

## Routes & API Endpoints

| Method | Endpoint | Response Type | Description | Success Status |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/ui` or `/app` | `text/html` | Interactive React + Tailwind CSS dashboard | `200 OK` |
| `GET` | `/` or `/api` | `application/json` | Service health check, UI link, and endpoint directory | `200 OK` |
| `POST` | `/api/events` | `application/json` | Create a new event | `201 Created` |
| `GET` | `/api/events` | `application/json` | List all events sorted by date | `200 OK` |
| `GET` | `/api/events/:id` | `application/json` | Fetch a single event by MongoDB ObjectId | `200 OK` |
| `POST` | `/api/events/:id/book` | `application/json` | Book a seat for an attendee | `200 OK` |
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

### 2. Book a Seat

*(Accepts `attendee`, `email`, `name`, or `user` in the JSON body.)*

```bash
curl -X POST http://localhost:3000/api/events/<EVENT_ID>/book \
  -H "Content-Type: application/json" \
  -d '{"attendee": "alice@example.com"}'
```

* Returns `200 OK` when a seat is reserved.
* Returns `409 Conflict` if `alice@example.com` has already booked this event or if `remainingSeats` is `0`.

### 3. Cancel a Booking

```bash
curl -X DELETE http://localhost:3000/api/events/<EVENT_ID>/book \
  -H "Content-Type: application/json" \
  -d '{"attendee": "alice@example.com"}'
```

* Returns `200 OK` and increments `remainingSeats` by `1`.
* Returns `404 Not Found` if the attendee has not booked the event.

## Version History & Roadmap

* **`v1.0.0`:** Core backend REST API with MongoDB/Mongoose, seat limit & duplicate booking rules, JSON-only error handling, and automated test suite.
* **`v2.0.0` (Current):** Interactive React + Tailwind CSS frontend (`/ui`) with live JSON API inspector, quick-test booking pills, and seat capacity progress indicators.
* **`v3.0.0` (Planned):** Full event cancellation (`DELETE /api/events/:id`), duplicate event prevention, and strict email format validation.

## License

This project is licensed under the **GNU General Public License v3.0 (GPL-3.0)** — see the [LICENSE](./LICENSE) file for details.