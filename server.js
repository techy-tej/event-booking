/**
 * Exercise 1 - Task 5: Event Booking (Seat Limits) — MERN Stack REST Web Service
 * ==============================================================================
 * Goal: Practise enforcing booking rules with MongoDB, Mongoose, and Express.
 * Output: Strictly JSON format for all success and error responses.
 *
 * Schema:
 *   Event {
 *     name: String (required),
 *     date: Date (required),
 *     capacity: Number (required, integer >= 1),
 *     attendees: [String] (normalized unique attendee identifiers)
 *   }
 *
 * Endpoints:
 *   POST   /api/events           - Create a new event
 *   GET    /api/events           - List all events
 *   GET    /api/events/:id       - Get a single event by ID
 *   POST   /api/events/:id/book  - Book a seat (rejects duplicates & full events)
 *   DELETE /api/events/:id/book  - Cancel a booking (frees a seat)
 *
 * Run:
 *   bun server.js --test   (runs automated verification checks)
 *   bun server.js          (starts the REST API server on port 3000)
 */

const express = require('express');
const mongoose = require('mongoose');
const fs = require('fs');
const path = require('path');
const { spawn, execSync } = require('child_process');

const app = express();
const PORT = process.env.PORT || 3000;
const DEFAULT_URI = 'mongodb://127.0.0.1:27017/event_booking_lab';
const MONGO_URI = process.env.MONGO_URI || DEFAULT_URI;

// Parse incoming JSON request bodies
app.use(express.json());

// Guarantee JSON Content-Type header on every response
app.use((req, res, next) => {
  res.setHeader('Content-Type', 'application/json');
  next();
});

// ============================================================================
// Mongoose Schema & Model: Event (name, date, capacity, attendees)
// ============================================================================
const eventSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Event name is required'],
      trim: true,
    },
    date: {
      type: Date,
      required: [true, 'Event date is required'],
    },
    capacity: {
      type: Number,
      required: [true, 'Event capacity is required'],
      min: [1, 'Capacity must be at least 1'],
      validate: {
        validator: Number.isInteger,
        message: 'Capacity must be an integer',
      },
    },
    attendees: {
      type: [String],
      default: [],
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

const Event = mongoose.model('Event', eventSchema);

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Formats a Mongoose Event document into a clean JSON response object.
 */
function formatEvent(doc) {
  const bookedCount = Array.isArray(doc.attendees) ? doc.attendees.length : 0;
  return {
    id: doc._id.toString(),
    name: doc.name,
    date: doc.date,
    capacity: doc.capacity,
    attendees: doc.attendees,
    bookedCount,
    remainingSeats: Math.max(0, doc.capacity - bookedCount),
  };
}

/**
 * Extracts and normalizes the attendee identifier from request body or query.
 * Supports `attendee`, `email`, `name`, or `user` fields for flexibility.
 */
function extractAttendee(req) {
  const raw =
    (req.body && (req.body.attendee || req.body.email || req.body.name || req.body.user)) ||
    (req.query && (req.query.attendee || req.query.email || req.query.name || req.query.user));

  if (typeof raw !== 'string' || !raw.trim()) {
    return null;
  }
  return raw.trim().toLowerCase();
}

// ============================================================================
// REST API Endpoints (JSON Only)
// ============================================================================

/**
 * GET / (and /api)
 * Root endpoint returning service status and available REST endpoints in JSON.
 */
app.get(['/', '/api'], (req, res) => {
  return res.status(200).json({
    service: 'Task 5: Event Booking (Seat Limits) REST API',
    status: 'running',
    endpoints: {
      listEvents: 'GET /api/events',
      createEvent: 'POST /api/events',
      getEvent: 'GET /api/events/:id',
      bookSeat: 'POST /api/events/:id/book',
      cancelBooking: 'DELETE /api/events/:id/book',
    },
  });
});

/**
 * POST /api/events
 * Creates a new event with name, date, and seat capacity.
 */
app.post('/api/events', async (req, res, next) => {
  try {
    const { name, date, capacity } = req.body || {};

    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Event name is required' });
    }

    const parsedDate = new Date(date);
    if (!date || Number.isNaN(parsedDate.getTime())) {
      return res.status(400).json({ error: 'Valid event date is required' });
    }

    const parsedCapacity = Number(capacity);
    if (!Number.isInteger(parsedCapacity) || parsedCapacity < 1) {
      return res.status(400).json({ error: 'Capacity must be a positive integer (>= 1)' });
    }

    const event = await Event.create({
      name: name.trim(),
      date: parsedDate,
      capacity: parsedCapacity,
      attendees: [],
    });

    return res.status(201).json({
      message: 'Event created successfully',
      event: formatEvent(event),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/events
 * Lists all events.
 */
app.get('/api/events', async (req, res, next) => {
  try {
    const events = await Event.find().sort({ date: 1 });
    return res.status(200).json({
      count: events.length,
      events: events.map(formatEvent),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/events/:id
 * Fetches a single event by MongoDB ObjectId.
 */
app.get('/api/events/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid event ID format' });
    }

    const event = await Event.findById(id);
    if (!event) {
      return res.status(404).json({ error: 'Event not found' });
    }

    return res.status(200).json({ event: formatEvent(event) });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/events/:id/book
 * Books a seat for an attendee.
 * Enforces:
 *   1. Duplicate bookings for the same attendee are rejected (409 Conflict).
 *   2. Bookings when attendees.length >= capacity are rejected (409 Conflict).
 */
app.post('/api/events/:id/book', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid event ID format' });
    }

    const attendee = extractAttendee(req);
    if (!attendee) {
      return res.status(400).json({
        error: 'Attendee identifier is required (e.g., { "attendee": "alice@example.com" })',
      });
    }

    // Atomic conditional update prevents race conditions on seat limits
    const updatedEvent = await Event.findOneAndUpdate(
      {
        _id: id,
        attendees: { $ne: attendee },
        $expr: { $lt: [{ $size: '$attendees' }, '$capacity'] },
      },
      {
        $push: { attendees: attendee },
      },
      { new: true }
    );

    if (!updatedEvent) {
      const existing = await Event.findById(id);
      if (!existing) {
        return res.status(404).json({ error: 'Event not found' });
      }
      if (existing.attendees.includes(attendee)) {
        return res.status(409).json({
          error: 'Duplicate booking rejected: attendee is already registered for this event',
          event: formatEvent(existing),
        });
      }
      return res.status(409).json({
        error: 'Event is full: no seats remaining',
        event: formatEvent(existing),
      });
    }

    return res.status(200).json({
      message: 'Seat booked successfully',
      event: formatEvent(updatedEvent),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * DELETE /api/events/:id/book
 * Cancels an attendee's booking and frees up a seat.
 */
app.delete('/api/events/:id/book', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid event ID format' });
    }

    const attendee = extractAttendee(req);
    if (!attendee) {
      return res.status(400).json({
        error: 'Attendee identifier is required (e.g., { "attendee": "alice@example.com" })',
      });
    }

    const updatedEvent = await Event.findOneAndUpdate(
      {
        _id: id,
        attendees: attendee,
      },
      {
        $pull: { attendees: attendee },
      },
      { new: true }
    );

    if (!updatedEvent) {
      const existing = await Event.findById(id);
      if (!existing) {
        return res.status(404).json({ error: 'Event not found' });
      }
      return res.status(404).json({
        error: 'Booking not found: attendee has not booked this event',
        event: formatEvent(existing),
      });
    }

    return res.status(200).json({
      message: 'Booking cancelled and seat freed',
      event: formatEvent(updatedEvent),
    });
  } catch (err) {
    next(err);
  }
});

// ============================================================================
// JSON-Only 404 & Global Error Handlers
// ============================================================================
app.use((req, res) => {
  res.status(404).json({
    error: `Route ${req.method} ${req.originalUrl} not found`,
  });
});

app.use((err, req, res, _next) => {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ error: 'Malformed JSON in request body' });
  }
  if (err.name === 'ValidationError') {
    return res.status(400).json({ error: err.message });
  }
  if (err.name === 'CastError') {
    return res.status(400).json({ error: 'Invalid ID format' });
  }
  return res.status(500).json({ error: err.message || 'Internal server error' });
});

// ============================================================================
// Database Connection Helper (Connects to running mongod or auto-starts local)
// ============================================================================
let spawnedMongod = null;
let memoryServer = null;

/**
 * Checks whether the `mongod` binary is installed in PATH.
 */
function findMongodBinary() {
  try {
    return execSync('which mongod', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return null;
  }
}

/**
 * Starts a local `mongod` process using `./.mongodb-data` when MongoDB is
 * installed on the system but the daemon service was not started yet.
 */
async function startLocalMongod(mongodPath) {
  const dbPath = path.join(__dirname, '.mongodb-data');
  fs.mkdirSync(dbPath, { recursive: true });

  const localPort = 27018;
  spawnedMongod = spawn(
    mongodPath,
    ['--dbpath', dbPath, '--port', String(localPort), '--bind_ip', '127.0.0.1'],
    { stdio: 'ignore' }
  );

  // Wait up to 8 seconds for mongod to accept connections
  const uri = `mongodb://127.0.0.1:${localPort}/event_booking_lab`;
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      await mongoose.connect(uri, { serverSelectionTimeoutMS: 500 });
      console.log(`Started local mongod automatically (dbpath: ${dbPath})`);
      return uri;
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  throw new Error('Timed out waiting for local mongod to start');
}

async function connectDatabase() {
  // 1. Try primary URI (127.0.0.1:27017 or custom MONGO_URI)
  try {
    await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 2000 });
    return MONGO_URI;
  } catch {
    // Continue to fallbacks if no explicit MONGO_URI was forced
    if (process.env.MONGO_URI) {
      throw new Error(`Could not connect to MONGO_URI: ${MONGO_URI}`);
    }
  }

  // 2. Try localhost:27017 (in case mongod bound to IPv6 ::1)
  try {
    const localhostUri = 'mongodb://localhost:27017/event_booking_lab';
    await mongoose.connect(localhostUri, { serverSelectionTimeoutMS: 1500 });
    return localhostUri;
  } catch {
    // Not listening on localhost:27017 either
  }

  // 3. If mongod is installed locally, auto-launch it in ./.mongodb-data
  const mongodPath = findMongodBinary();
  if (mongodPath) {
    return await startLocalMongod(mongodPath);
  }

  // 4. Optional fallback to mongodb-memory-server if installed
  try {
    const { MongoMemoryServer } = require('mongodb-memory-server');
    memoryServer = await MongoMemoryServer.create();
    const memUri = memoryServer.getUri();
    await mongoose.connect(memUri);
    console.log('Using in-memory MongoDB instance.');
    return memUri;
  } catch {
    throw new Error(
      'MongoDB is not running and `mongod` was not found in PATH.\n' +
        'Start MongoDB with `sudo systemctl start mongod` or set `MONGO_URI`.'
    );
  }
}

async function disconnectDatabase() {
  await mongoose.disconnect().catch(() => {});
  if (spawnedMongod) {
    spawnedMongod.kill('SIGTERM');
    spawnedMongod = null;
  }
  if (memoryServer) {
    await memoryServer.stop().catch(() => {});
    memoryServer = null;
  }
}

// Clean up spawned child processes on Ctrl+C / termination
process.on('SIGINT', async () => {
  await disconnectDatabase();
  process.exit(0);
});
process.on('SIGTERM', async () => {
  await disconnectDatabase();
  process.exit(0);
});

// ============================================================================
// Built-In Evaluation Test Suite (Run via: bun server.js --test)
// ============================================================================
async function runEvaluationTests() {
  const assert = require('assert');
  let server;
  let createdEventId = null;

  try {
    const activeUri = await connectDatabase();
    console.log(`Connected to MongoDB: ${activeUri}`);

    server = app.listen(0);
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}/api/events`;

    console.log('\nRunning Task 5 (Event Booking) Evaluation Tests...\n');

    // 1. Create an event with capacity = 2
    const createRes = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'MERN Stack Workshop',
        date: '2026-12-20',
        capacity: 2,
      }),
    });
    assert.strictEqual(createRes.status, 201, 'Expected 201 on event creation');
    const { event } = await createRes.json();
    createdEventId = event.id;
    console.log(`[PASS] Created event "${event.name}" (id: ${event.id}, capacity: ${event.capacity})`);

    // 2. Book seat 1/2 for Alice
    const book1 = await fetch(`${baseUrl}/${createdEventId}/book`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attendee: 'alice@example.com' }),
    });
    assert.strictEqual(book1.status, 200, 'Expected 200 for Alice booking');
    console.log('[PASS] Booked seat 1/2 for alice@example.com');

    // 3. Reject duplicate booking for Alice (case-insensitive)
    const dupBook = await fetch(`${baseUrl}/${createdEventId}/book`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attendee: 'ALICE@example.com' }),
    });
    assert.strictEqual(dupBook.status, 409, 'Expected 409 for duplicate booking');
    console.log('[PASS] Duplicate booking rejected with 409');

    // 4. Book seat 2/2 for Bob -> Event is now full
    const book2 = await fetch(`${baseUrl}/${createdEventId}/book`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attendee: 'bob@example.com' }),
    });
    assert.strictEqual(book2.status, 200, 'Expected 200 for Bob booking');
    console.log('[PASS] Booked seat 2/2 for bob@example.com');

    // 5. Reject booking for Charlie because event is full
    const fullBook = await fetch(`${baseUrl}/${createdEventId}/book`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attendee: 'charlie@example.com' }),
    });
    assert.strictEqual(fullBook.status, 409, 'Expected 409 when event is full');
    console.log('[PASS] Full event booking rejected with 409');

    // 6. Cancel Alice's booking -> Frees 1 seat
    const cancelRes = await fetch(`${baseUrl}/${createdEventId}/book`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attendee: 'alice@example.com' }),
    });
    assert.strictEqual(cancelRes.status, 200, 'Expected 200 on cancellation');
    const cancelData = await cancelRes.json();
    assert.strictEqual(cancelData.event.remainingSeats, 1, 'Expected 1 remaining seat');
    console.log('[PASS] Cancelled alice@example.com; 1 seat freed');

    // 7. Book freed seat for Charlie
    const book3 = await fetch(`${baseUrl}/${createdEventId}/book`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attendee: 'charlie@example.com' }),
    });
    assert.strictEqual(book3.status, 200, 'Expected 200 for Charlie booking');
    const finalData = await book3.json();
    assert.strictEqual(finalData.event.remainingSeats, 0, 'Expected 0 remaining seats');
    console.log('[PASS] Booked freed seat for charlie@example.com (remaining seats: 0)');

    console.log('\nAll Task 5 evaluation criteria passed!\n');
  } catch (err) {
    console.error('\n[FAIL] Test failed:\n' + err.message + '\n');
    process.exitCode = 1;
  } finally {
    if (createdEventId) {
      await Event.findByIdAndDelete(createdEventId).catch(() => {});
    }
    if (server) server.close();
    await disconnectDatabase();
  }
}

// ============================================================================
// Server Startup
// ============================================================================
async function startServer() {
  try {
    const activeUri = await connectDatabase();
    console.log(`Connected to MongoDB: ${activeUri}`);
    app.listen(PORT, () => {
      console.log(`Event Booking REST API running on http://localhost:${PORT}`);
      console.log('Endpoints (JSON only):');
      console.log('  POST   /api/events');
      console.log('  GET    /api/events');
      console.log('  GET    /api/events/:id');
      console.log('  POST   /api/events/:id/book');
      console.log('  DELETE /api/events/:id/book');
    });
  } catch (err) {
    console.error('Failed to connect to MongoDB:\n' + err.message);
    process.exit(1);
  }
}

if (process.argv.includes('--test')) {
  runEvaluationTests();
} else {
  startServer();
}