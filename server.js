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
 *   DELETE /api/events/:id       - Cancel/delete an entire event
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

// Guarantee JSON Content-Type header on all API/root responses (except the HTML UI route)
app.use((req, res, next) => {
  if (req.path !== '/ui' && req.path !== '/app') {
    res.setHeader('Content-Type', 'application/json');
  }
  next();
});

// ============================================================================
// Mongoose Schema & Model: Event (name, date, capacity, attendees)
// ============================================================================
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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
      validate: {
        validator: function (list) {
          if (!Array.isArray(list)) return false;
          const normalized = list.map((e) => String(e).trim().toLowerCase());
          const allValidEmails = normalized.every((e) => EMAIL_REGEX.test(e));
          const allUnique = new Set(normalized).size === normalized.length;
          return allValidEmails && allUnique;
        },
        message: 'Attendees must be unique, valid email addresses',
      },
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

// Prevent duplicate events with the same name (case-insensitive) on the same date
eventSchema.index(
  { name: 1, date: 1 },
  { unique: true, collation: { locale: 'en', strength: 2 } }
);

const Event = mongoose.model('Event', eventSchema);

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Normalizes event names by trimming and collapsing repeated whitespace.
 */
function normalizeEventName(name) {
  return name.trim().replace(/\s+/g, ' ');
}

/**
 * Normalizes a valid date input to UTC midnight (YYYY-MM-DDT00:00:00.000Z)
 * so duplicate events on the same calendar date are reliably detected.
 */
function normalizeEventDate(rawDate) {
  const parsed = new Date(rawDate);
  if (!rawDate || Number.isNaN(parsed.getTime())) {
    return null;
  }
  return new Date(
    Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate())
  );
}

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
 * Extracts, normalizes, and validates the attendee email from request body or query.
 * Supports `email`, `attendee`, `name`, or `user` fields for compatibility.
 */
function extractEmail(req) {
  const raw =
    (req.body && (req.body.email || req.body.attendee || req.body.name || req.body.user)) ||
    (req.query && (req.query.email || req.query.attendee || req.query.name || req.query.user));

  if (typeof raw !== 'string' || !raw.trim()) {
    return {
      error: 'Attendee email is required (e.g., { "email": "alice@example.com" })',
    };
  }

  const normalized = raw.trim().toLowerCase();
  if (!EMAIL_REGEX.test(normalized)) {
    return {
      error: `Invalid email address "${raw.trim()}": please provide a valid email format`,
    };
  }

  return { email: normalized };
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
    frontendUrl: 'http://localhost:' + PORT + '/ui',
    endpoints: {
      listEvents: 'GET /api/events',
      createEvent: 'POST /api/events',
      getEvent: 'GET /api/events/:id',
      cancelEvent: 'DELETE /api/events/:id',
      bookSeat: 'POST /api/events/:id/book',
      cancelBooking: 'DELETE /api/events/:id/book',
    },
  });
});

/**
 * GET /ui (and /app)
 * Serves a self-contained React frontend for managing events, booking seats,
 * testing duplicate/full-event rejections, and inspecting JSON responses.
 */
const FRONTEND_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Event Booking — Seat Limits (MERN Lab Task 5)</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <script crossorigin src="https://unpkg.com/react@18/umd/react.production.min.js"></script>
  <script crossorigin src="https://unpkg.com/react-dom@18/umd/react-dom.production.min.js"></script>
  <script src="https://unpkg.com/@babel/standalone/babel.min.js"></script>
</head>
<body class="bg-slate-50 text-slate-900 min-h-screen antialiased">
  <div id="root"></div>

  <script type="text/babel">
    const { useState, useEffect, useCallback } = React;

    function App() {
      const [events, setEvents] = useState([]);
      const [loading, setLoading] = useState(true);
      const [submitting, setSubmitting] = useState(false);

      // Create Event form state
      const [name, setName] = useState('');
      const [date, setDate] = useState('');
      const [capacity, setCapacity] = useState('3');

      // Per-event attendee input state: { [eventId]: string }
      const [attendeeInputs, setAttendeeInputs] = useState({});

      // Status notification banner & live JSON response log
      const [banner, setBanner] = useState(null);
      const [apiLogs, setApiLogs] = useState([]);

      const recordLog = (method, url, status, data) => {
        const entry = {
          id: Date.now() + Math.random(),
          time: new Date().toLocaleTimeString(),
          method,
          url,
          status,
          data,
        };
        setApiLogs((prev) => [entry, ...prev].slice(0, 8));
      };

      const fetchEvents = useCallback(async (silent = false) => {
        try {
          if (!silent) setLoading(true);
          const res = await fetch('/api/events');
          const data = await res.json();
          if (!silent) recordLog('GET', '/api/events', res.status, data);
          if (res.ok) {
            setEvents(data.events || []);
          }
        } catch (err) {
          setBanner({ type: 'error', text: 'Failed to reach API: ' + err.message });
        } finally {
          setLoading(false);
        }
      }, []);

      useEffect(() => {
        fetchEvents(false);
      }, [fetchEvents]);

      const handleCreateEvent = async (e) => {
        e.preventDefault();
        setSubmitting(true);
        setBanner(null);

        try {
          const res = await fetch('/api/events', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name,
              date,
              capacity: Number(capacity),
            }),
          });
          const data = await res.json();
          recordLog('POST', '/api/events', res.status, data);

          if (!res.ok) {
            setBanner({ type: 'error', text: data.error || 'Could not create event' });
          } else {
            setBanner({ type: 'success', text: data.message || 'Event created!' });
            setName('');
            setDate('');
            setCapacity('3');
            await fetchEvents(true);
          }
        } catch (err) {
          setBanner({ type: 'error', text: err.message });
        } finally {
          setSubmitting(false);
        }
      };

      const fillSampleEvent = () => {
        const nextWeek = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
          .toISOString()
          .slice(0, 10);
        setName('MERN Stack Workshop');
        setDate(nextWeek);
        setCapacity('2');
      };

      const handleBookSeat = async (eventId, overrideAttendee) => {
        const attendee = (overrideAttendee !== undefined ? overrideAttendee : attendeeInputs[eventId] || '').trim();
        if (!attendee) {
          setBanner({ type: 'error', text: 'Enter an attendee email before booking.' });
          return;
        }

        setBanner(null);
        const url = '/api/events/' + eventId + '/book';
        try {
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: attendee }),
          });
          const data = await res.json();
          recordLog('POST', url, res.status, data);

          if (!res.ok) {
            setBanner({
              type: 'error',
              text: 'HTTP ' + res.status + ' — ' + (data.error || 'Booking rejected'),
            });
          } else {
            setBanner({
              type: 'success',
              text: 'Booked seat for "' + attendee + '" (' + data.event.remainingSeats + ' remaining)',
            });
            setAttendeeInputs((prev) => ({ ...prev, [eventId]: '' }));
          }
          await fetchEvents(true);
        } catch (err) {
          setBanner({ type: 'error', text: err.message });
        }
      };

      const handleCancelBooking = async (eventId, attendee) => {
        setBanner(null);
        const url = '/api/events/' + eventId + '/book';
        try {
          const res = await fetch(url, {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: attendee }),
          });
          const data = await res.json();
          recordLog('DELETE', url, res.status, data);

          if (!res.ok) {
            setBanner({
              type: 'error',
              text: 'HTTP ' + res.status + ' — ' + (data.error || 'Cancellation failed'),
            });
          } else {
            setBanner({
              type: 'success',
              text: 'Cancelled "' + attendee + '" — 1 seat freed (' + data.event.remainingSeats + ' remaining)',
            });
          }
          await fetchEvents(true);
        } catch (err) {
          setBanner({ type: 'error', text: err.message });
        }
      };

      const handleDeleteEvent = async (eventId, eventName) => {
        setBanner(null);
        const url = '/api/events/' + eventId;
        try {
          const res = await fetch(url, { method: 'DELETE' });
          const data = await res.json();
          recordLog('DELETE', url, res.status, data);

          if (!res.ok) {
            setBanner({
              type: 'error',
              text: 'HTTP ' + res.status + ' — ' + (data.error || 'Could not cancel event'),
            });
          } else {
            setBanner({
              type: 'success',
              text: 'Cancelled event "' + eventName + '"',
            });
          }
          await fetchEvents(true);
        } catch (err) {
          setBanner({ type: 'error', text: err.message });
        }
      };

      const handleTestDuplicateEvent = async (ev) => {
        setBanner(null);
        try {
          const res = await fetch('/api/events', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: ev.name.toUpperCase(),
              date: ev.date.slice(0, 10),
              capacity: ev.capacity,
            }),
          });
          const data = await res.json();
          recordLog('POST', '/api/events', res.status, data);

          if (!res.ok) {
            setBanner({
              type: 'error',
              text: 'HTTP ' + res.status + ' — ' + (data.error || 'Duplicate event rejected'),
            });
          } else {
            setBanner({ type: 'success', text: data.message || 'Event created' });
            await fetchEvents(true);
          }
        } catch (err) {
          setBanner({ type: 'error', text: err.message });
        }
      };

      return (
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          {/* Header */}
          <header className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-6 border-b border-slate-200">
            <div>
              <div className="flex items-center gap-2.5">
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-100 text-indigo-800">
                  MERN Lab • Task 5
                </span>
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-200">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                  JSON API Connected
                </span>
              </div>
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 mt-2">
                Event Booking &amp; Seat Limits
              </h1>
              <p className="text-sm text-slate-600 mt-1">
                Create events, enforce seat capacities, reject duplicate bookings, and cancel reservations to free seats.
              </p>
            </div>

            <div className="flex items-center gap-3">
              <a
                href="/"
                target="_blank"
                rel="noreferrer"
                className="px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition"
              >
                Raw JSON Root ↗
              </a>
              <button
                type="button"
                onClick={() => fetchEvents(false)}
                className="px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition"
              >
                Refresh
              </button>
            </div>
          </header>

          {/* Status Banner */}
          {banner && (
            <div
              className={
                'mt-6 p-4 rounded-xl border flex items-start justify-between gap-3 ' +
                (banner.type === 'error'
                  ? 'bg-rose-50 border-rose-200 text-rose-900'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-900')
              }
            >
              <div className="text-sm font-medium">{banner.text}</div>
              <button
                type="button"
                onClick={() => setBanner(null)}
                className="text-xs font-semibold opacity-70 hover:opacity-100 px-2 py-0.5"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Main Grid */}
          <div className="mt-8 grid grid-cols-1 lg:grid-cols-12 gap-8">
            {/* Left Column: Create Event + Live JSON Inspector */}
            <div className="lg:col-span-4 space-y-6">
              <section className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="text-lg font-semibold text-slate-900">Create New Event</h2>
                  <button
                    type="button"
                    onClick={fillSampleEvent}
                    className="text-xs font-medium text-indigo-600 hover:text-indigo-800 underline"
                  >
                    Fill Sample
                  </button>
                </div>

                <form onSubmit={handleCreateEvent} className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Event Name
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. Cloud & AI Summit"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Event Date
                    </label>
                    <input
                      type="date"
                      required
                      value={date}
                      onChange={(e) => setDate(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Seat Capacity
                    </label>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      required
                      value={capacity}
                      onChange={(e) => setCapacity(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-lg shadow-sm transition"
                  >
                    {submitting ? 'Creating...' : 'Create Event (POST /api/events)'}
                  </button>
                </form>
              </section>

              {/* Live JSON Response Inspector */}
              <section className="bg-slate-900 text-slate-100 rounded-2xl shadow-sm p-5">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-semibold tracking-wide uppercase text-slate-300">
                    Live JSON API Log
                  </h3>
                  {apiLogs.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setApiLogs([])}
                      className="text-xs text-slate-400 hover:text-white"
                    >
                      Clear
                    </button>
                  )}
                </div>

                {apiLogs.length === 0 ? (
                  <p className="text-xs text-slate-400">
                    Interact with any event to inspect the strict JSON responses here.
                  </p>
                ) : (
                  <div className="space-y-3 max-h-96 overflow-y-auto pr-1">
                    {apiLogs.map((log) => (
                      <div
                        key={log.id}
                        className="bg-slate-800/80 border border-slate-700 rounded-lg p-3 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <span className="font-mono font-semibold text-indigo-300 truncate">
                            {log.method} {log.url}
                          </span>
                          <span
                            className={
                              'px-2 py-0.5 rounded font-mono font-bold ' +
                              (log.status >= 400
                                ? 'bg-rose-500/20 text-rose-300'
                                : 'bg-emerald-500/20 text-emerald-300')
                            }
                          >
                            {log.status}
                          </span>
                        </div>
                        <pre className="font-mono text-[11px] text-slate-300 overflow-x-auto whitespace-pre-wrap">
                          {JSON.stringify(log.data, null, 2)}
                        </pre>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>

            {/* Right Column: Events List & Seat Booking */}
            <div className="lg:col-span-8">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-lg font-semibold text-slate-900">
                  Scheduled Events ({events.length})
                </h2>
              </div>

              {loading ? (
                <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm text-slate-500">
                  Loading events from MongoDB...
                </div>
              ) : events.length === 0 ? (
                <div className="bg-white rounded-2xl border border-dashed border-slate-300 p-10 text-center">
                  <p className="text-base font-medium text-slate-800">No events yet</p>
                  <p className="text-sm text-slate-500 mt-1">
                    Create your first event on the left (or click &ldquo;Fill Sample&rdquo;) to start testing seat limits.
                  </p>
                </div>
              ) : (
                <div className="space-y-5">
                  {events.map((ev) => {
                    const isFull = ev.remainingSeats <= 0;
                    const pct = Math.min(100, Math.round((ev.bookedCount / ev.capacity) * 100));
                    const formattedDate = new Date(ev.date).toLocaleDateString(undefined, {
                      year: 'numeric',
                      month: 'short',
                      day: 'numeric',
                    });

                    return (
                      <article
                        key={ev.id}
                        className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 transition hover:border-slate-300"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-lg font-bold text-slate-900">{ev.name}</h3>
                              {isFull ? (
                                <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-800">
                                  FULL (0 seats left)
                                </span>
                              ) : (
                                <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800">
                                  {ev.remainingSeats} {ev.remainingSeats === 1 ? 'seat' : 'seats'} available
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-slate-500 mt-1 font-mono">
                              Date: {formattedDate} • ID: {ev.id}
                            </p>
                          </div>

                          <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2">
                            <div className="text-left sm:text-right">
                              <span className="text-sm font-bold text-slate-900">
                                {ev.bookedCount} / {ev.capacity}
                              </span>
                              <span className="block text-xs text-slate-500">seats booked</span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleTestDuplicateEvent(ev)}
                                title="Attempt to create a duplicate event with the same name and date"
                                className="px-2.5 py-1 text-xs font-semibold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg transition"
                              >
                                Test Duplicate (409)
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteEvent(ev.id, ev.name)}
                                title="Cancel and delete this entire event"
                                className="px-2.5 py-1 text-xs font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg transition"
                              >
                                Cancel Event
                              </button>
                            </div>
                          </div>
                        </div>

                        {/* Capacity Progress Bar */}
                        <div className="mt-4 w-full bg-slate-100 rounded-full h-2.5 overflow-hidden">
                          <div
                            className={
                              'h-full rounded-full transition-all duration-300 ' +
                              (isFull ? 'bg-rose-500' : pct >= 75 ? 'bg-amber-500' : 'bg-indigo-600')
                            }
                            style={{ width: pct + '%' }}
                          ></div>
                        </div>

                        {/* Book Seat Controls */}
                        <div className="mt-5 pt-4 border-t border-slate-100">
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              handleBookSeat(ev.id);
                            }}
                            className="flex flex-col sm:flex-row gap-2.5"
                          >
                            <input
                              type="email"
                              placeholder="Attendee email (e.g. alice@example.com)"
                              value={attendeeInputs[ev.id] || ''}
                              onChange={(e) =>
                                setAttendeeInputs((prev) => ({
                                  ...prev,
                                  [ev.id]: e.target.value,
                                }))
                              }
                              className="flex-1 px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                            <button
                              type="submit"
                              className={
                                'px-4 py-2.5 text-sm font-semibold rounded-lg text-white transition ' +
                                (isFull
                                  ? 'bg-slate-600 hover:bg-slate-700'
                                  : 'bg-indigo-600 hover:bg-indigo-700')
                              }
                            >
                              {isFull ? 'Test Full Booking (409)' : 'Book Seat'}
                            </button>
                          </form>

                          {/* Quick-Test Pills for Duplicate & Capacity Evaluation */}
                          <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                            <span>Quick test:</span>
                            {['alice@example.com', 'bob@example.com', 'charlie@example.com'].map((sample) => (
                              <button
                                key={sample}
                                type="button"
                                onClick={() => handleBookSeat(ev.id, sample)}
                                className="px-2.5 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 font-mono transition"
                              >
                                + {sample}
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* Booked Attendees List with Cancel Button */}
                        <div className="mt-5">
                          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
                            Booked Attendees ({ev.attendees.length})
                          </h4>
                          {ev.attendees.length === 0 ? (
                            <p className="text-xs text-slate-400 italic">No bookings yet.</p>
                          ) : (
                            <div className="flex flex-wrap gap-2">
                              {ev.attendees.map((person) => (
                                <span
                                  key={person}
                                  className="inline-flex items-center gap-2 pl-3 pr-1.5 py-1.5 rounded-lg bg-slate-100 border border-slate-200 text-xs font-medium text-slate-800"
                                >
                                  <span>{person}</span>
                                  <button
                                    type="button"
                                    onClick={() => handleCancelBooking(ev.id, person)}
                                    title="Cancel booking and free seat"
                                    className="px-2 py-0.5 rounded bg-white hover:bg-rose-50 text-rose-600 border border-slate-200 hover:border-rose-200 font-semibold transition"
                                  >
                                    Cancel
                                  </button>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      );
    }

    const root = ReactDOM.createRoot(document.getElementById('root'));
    root.render(<App />);
  </script>
</body>
</html>`;

app.get(['/ui', '/app'], (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.status(200).send(FRONTEND_HTML);
});

/**
 * POST /api/events
 * Creates a new event with name, date, and seat capacity.
 * Rejects duplicate events (same name case-insensitively + same date) with 409 Conflict.
 */
app.post('/api/events', async (req, res, next) => {
  try {
    const { name, date, capacity } = req.body || {};

    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Event name is required' });
    }

    const normalizedName = normalizeEventName(name);
    const normalizedDate = normalizeEventDate(date);
    if (!normalizedDate) {
      return res.status(400).json({ error: 'Valid event date is required' });
    }

    const parsedCapacity = Number(capacity);
    if (!Number.isInteger(parsedCapacity) || parsedCapacity < 1) {
      return res.status(400).json({ error: 'Capacity must be a positive integer (>= 1)' });
    }

    // Check for duplicate event (case-insensitive name + same date)
    const duplicateEvent = await Event.findOne({
      name: normalizedName,
      date: normalizedDate,
    }).collation({ locale: 'en', strength: 2 });

    if (duplicateEvent) {
      return res.status(409).json({
        error: `Duplicate event rejected: "${duplicateEvent.name}" is already scheduled on ${normalizedDate.toISOString().slice(0, 10)}`,
        existingEvent: formatEvent(duplicateEvent),
      });
    }

    const event = await Event.create({
      name: normalizedName,
      date: normalizedDate,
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
 * DELETE /api/events/:id
 * Cancels (deletes) an entire event by MongoDB ObjectId.
 */
app.delete('/api/events/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid event ID format' });
    }

    const deletedEvent = await Event.findByIdAndDelete(id);
    if (!deletedEvent) {
      return res.status(404).json({ error: 'Event not found' });
    }

    return res.status(200).json({
      message: 'Event cancelled successfully',
      event: formatEvent(deletedEvent),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/events/:id/book
 * Books a seat for an attendee email.
 * Enforces:
 *   1. Valid email format (400 Bad Request if invalid).
 *   2. Duplicate emails for the same event are rejected (409 Conflict).
 *   3. Bookings when attendees.length >= capacity are rejected (409 Conflict).
 */
app.post('/api/events/:id/book', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid event ID format' });
    }

    const { email, error } = extractEmail(req);
    if (error) {
      return res.status(400).json({ error });
    }

    // Atomic conditional update prevents race conditions on seat limits & duplicate emails
    const updatedEvent = await Event.findOneAndUpdate(
      {
        _id: id,
        attendees: { $ne: email },
        $expr: { $lt: [{ $size: '$attendees' }, '$capacity'] },
      },
      {
        $addToSet: { attendees: email },
      },
      { new: true }
    );

    if (!updatedEvent) {
      const existing = await Event.findById(id);
      if (!existing) {
        return res.status(404).json({ error: 'Event not found' });
      }
      if (existing.attendees.includes(email)) {
        return res.status(409).json({
          error: `Duplicate email rejected: "${email}" is already registered for this event`,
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
 * Cancels an attendee's booking by email and frees up a seat.
 */
app.delete('/api/events/:id/book', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid event ID format' });
    }

    const { email, error } = extractEmail(req);
    if (error) {
      return res.status(400).json({ error });
    }

    const updatedEvent = await Event.findOneAndUpdate(
      {
        _id: id,
        attendees: email,
      },
      {
        $pull: { attendees: email },
      },
      { new: true }
    );

    if (!updatedEvent) {
      const existing = await Event.findById(id);
      if (!existing) {
        return res.status(404).json({ error: 'Event not found' });
      }
      return res.status(404).json({
        error: `Booking not found: "${email}" has not booked this event`,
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
  if (err && err.code === 11000) {
    return res.status(409).json({
      error: 'Duplicate event rejected: an event with this name and date already exists',
    });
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

    // 1b. Reject duplicate event (case-insensitive name + same date)
    const dupEventRes = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '  mern stack   workshop  ',
        date: '2026-12-20',
        capacity: 5,
      }),
    });
    assert.strictEqual(dupEventRes.status, 409, 'Expected 409 for duplicate event');
    console.log('[PASS] Duplicate event rejected with 409');

    // 2. Reject invalid email format
    const invalidEmailRes = await fetch(`${baseUrl}/${createdEventId}/book`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'not-a-valid-email' }),
    });
    assert.strictEqual(invalidEmailRes.status, 400, 'Expected 400 for invalid email format');
    console.log('[PASS] Invalid email format rejected with 400');

    // 3. Book seat 1/2 for Alice
    const book1 = await fetch(`${baseUrl}/${createdEventId}/book`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com' }),
    });
    assert.strictEqual(book1.status, 200, 'Expected 200 for Alice booking');
    console.log('[PASS] Booked seat 1/2 for alice@example.com');

    // 4. Reject duplicate email booking for Alice (case-insensitive)
    const dupBook = await fetch(`${baseUrl}/${createdEventId}/book`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ALICE@example.com' }),
    });
    assert.strictEqual(dupBook.status, 409, 'Expected 409 for duplicate email');
    console.log('[PASS] Duplicate email booking rejected with 409');

    // 5. Book seat 2/2 for Bob -> Event is now full
    const book2 = await fetch(`${baseUrl}/${createdEventId}/book`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bob@example.com' }),
    });
    assert.strictEqual(book2.status, 200, 'Expected 200 for Bob booking');
    console.log('[PASS] Booked seat 2/2 for bob@example.com');

    // 6. Reject booking for Charlie because event is full
    const fullBook = await fetch(`${baseUrl}/${createdEventId}/book`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'charlie@example.com' }),
    });
    assert.strictEqual(fullBook.status, 409, 'Expected 409 when event is full');
    console.log('[PASS] Full event booking rejected with 409');

    // 7. Cancel Alice's booking -> Frees 1 seat
    const cancelRes = await fetch(`${baseUrl}/${createdEventId}/book`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com' }),
    });
    assert.strictEqual(cancelRes.status, 200, 'Expected 200 on cancellation');
    const cancelData = await cancelRes.json();
    assert.strictEqual(cancelData.event.remainingSeats, 1, 'Expected 1 remaining seat');
    console.log('[PASS] Cancelled alice@example.com; 1 seat freed');

    // 8. Book freed seat for Charlie
    const book3 = await fetch(`${baseUrl}/${createdEventId}/book`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'charlie@example.com' }),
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
      console.log(`Interactive React UI available at http://localhost:${PORT}/ui`);
      console.log('Endpoints (JSON only):');
      console.log('  POST   /api/events');
      console.log('  GET    /api/events');
      console.log('  GET    /api/events/:id');
      console.log('  DELETE /api/events/:id');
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