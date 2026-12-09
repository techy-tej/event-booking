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
  <meta name="theme-color" content="#15133A" />
  <title>Seatly — Event booking with seat limits</title>
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2264%22 height=%2264%22 viewBox=%220 0 64 64%22 fill=%22none%22%3E%3Cdefs%3E%3ClinearGradient id=%22fg%22 x1=%228%22 y1=%224%22 x2=%2258%22 y2=%2262%22 gradientUnits=%22userSpaceOnUse%22%3E%3Cstop offset=%220%22 stop-color=%22%234F46E5%22/%3E%3Cstop offset=%221%22 stop-color=%22%237C3AED%22/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width=%2264%22 height=%2264%22 rx=%2218%22 fill=%22url(%23fg)%22/%3E%3Cg transform=%22translate(32 32) rotate(-6) scale(.9) translate(-32 -32)%22%3E%3Cpath d=%22M13 16H51a4 4 0 0 1 4 4v7.5a4.5 4.5 0 0 0 0 9V44a4 4 0 0 1-4 4H13a4 4 0 0 1-4-4v-7.5a4.5 4.5 0 0 0 0-9V20a4 4 0 0 1 4-4Z%22 fill=%22%23fff%22/%3E%3Cpath d=%22M47.6 21v22%22 stroke=%22%23C7D2FE%22 stroke-width=%221.8%22 stroke-linecap=%22round%22 stroke-dasharray=%220.1 3.7%22/%3E%3Cpath d=%22M12.5 39.5v-7.5a4 4 0 0 1 8 0v7.5Z%22 fill=%22%23A5B4FC%22/%3E%3Crect x=%2211.5%22 y=%2241%22 width=%2210%22 height=%223.4%22 rx=%221.7%22 fill=%22%23A5B4FC%22/%3E%3Cpath d=%22M24.5 39.5v-7.5a4 4 0 0 1 8 0v7.5Z%22 fill=%22%23A5B4FC%22/%3E%3Crect x=%2223.5%22 y=%2241%22 width=%2210%22 height=%223.4%22 rx=%221.7%22 fill=%22%23A5B4FC%22/%3E%3Cpath d=%22M36.5 39.5v-7.5a4 4 0 0 1 8 0v7.5Z%22 fill=%22%23F5A524%22/%3E%3Crect x=%2235.5%22 y=%2241%22 width=%2210%22 height=%223.4%22 rx=%221.7%22 fill=%22%23F5A524%22/%3E%3C/g%3E%3C/svg%3E" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,600;12..96,700;12..96,800&family=Figtree:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet" />
  <script src="https://cdn.tailwindcss.com"></script>
  <script>
    tailwind.config = {
      theme: {
        extend: {
          fontFamily: {
            display: ['"Bricolage Grotesque"', 'ui-sans-serif', 'system-ui', 'sans-serif'],
            sans: ['Figtree', 'ui-sans-serif', 'system-ui', 'sans-serif'],
            mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
          },
          colors: {
            ink: { DEFAULT: '#15133A', soft: '#4B4977', mute: '#6A6892', deep: '#1D1B4D' },
            line: '#E2E0F0',
            paper: '#F4F3FA',
            velvet: { DEFAULT: '#4F46E5', dark: '#4338CA', tint: '#F0EFFE' },
            marquee: '#F5A524',
          },
        },
      },
    };
  </script>
  <script crossorigin src="https://unpkg.com/react@18/umd/react.production.min.js"></script>
  <script crossorigin src="https://unpkg.com/react-dom@18/umd/react-dom.production.min.js"></script>
  <script src="https://unpkg.com/@babel/standalone/babel.min.js"></script>
  <style>
    :root { --paper: #F4F3FA; --line: #DCD9EF; --ink: #15133A; --velvet: #4F46E5; }
    html { background: var(--paper); }
    body { font-family: Figtree, ui-sans-serif, system-ui, sans-serif; background: var(--paper); color: var(--ink); -webkit-font-smoothing: antialiased; }
    :focus-visible { outline: 2px solid var(--velvet); outline-offset: 2px; border-radius: 8px; }

    /* Hero band with a faint seat-map pattern */
    .hero {
      background-color: #15133A;
      background-image: url("data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2234%22 height=%2236%22 viewBox=%220 0 34 36%22%3E%3Cg fill=%22%23fff%22 fill-opacity=%220.045%22%3E%3Cpath d=%22M11 15V9a6 6 0 0 1 12 0v6Z%22/%3E%3Crect x=%229%22 y=%2216.5%22 width=%2216%22 height=%225%22 rx=%222.5%22/%3E%3C/g%3E%3C/svg%3E");
      background-size: 34px 36px;
    }
    .logo svg { height: 40px; width: auto; display: block; }
    .logo-lg svg { height: 64px; width: auto; display: block; }

    /* Surfaces */
    .card { background: #fff; border: 1px solid #E2E0F0; border-radius: 18px; box-shadow: 0 1px 2px rgba(21,19,58,.04), 0 12px 28px -16px rgba(21,19,58,.18); }
    .field { width: 100%; padding: .65rem .85rem; font-size: .92rem; background: #fff; border: 1px solid #D3D0E9; border-radius: 12px; color: var(--ink); transition: border-color .15s; }
    .field::placeholder { color: #8F8DB3; }
    .field:hover { border-color: #B6B2DC; }
    .field:focus { outline: 2px solid var(--velvet); outline-offset: 1px; border-color: var(--velvet); }
    .label { display: block; font-size: .84rem; font-weight: 600; color: #3A3868; margin-bottom: .35rem; }

    /* Buttons */
    .btn { display: inline-flex; align-items: center; justify-content: center; gap: .4rem; font-weight: 600; font-size: .875rem; border-radius: 12px; padding: .6rem 1rem; transition: background-color .15s, border-color .15s, color .15s; cursor: pointer; white-space: nowrap; }
    .btn:disabled { opacity: .55; cursor: not-allowed; }
    .btn-primary { background: var(--velvet); color: #fff; }
    .btn-primary:hover:not(:disabled) { background: #4338CA; }
    .btn-warn { background: #4B4977; color: #fff; }
    .btn-warn:hover { background: #3A3868; }
    .btn-light { background: #fff; color: var(--ink); }
    .btn-light:hover { background: #E4E2FF; }
    .btn-ghost { color: #E4E2FF; border: 1px solid rgba(255,255,255,.22); }
    .btn-ghost:hover { background: rgba(255,255,255,.08); }
    .btn-quiet { font-size: .8rem; font-weight: 600; padding: .35rem .65rem; border-radius: 10px; border: 1px solid #DCD9EF; color: #3A3868; background: #fff; }
    .btn-quiet:hover { background: #F0EFFE; border-color: #C3BEEF; }
    .btn-danger { color: #B42329; border-color: #F3C9CB; }
    .btn-danger:hover { background: #FDECEC; border-color: #E9A8AB; }

    /* Ticket: date stub + perforation, with real notches cut out of the shape */
    .ticket-wrap {
      filter: drop-shadow(1px 0 0 #DCD9EF) drop-shadow(-1px 0 0 #DCD9EF) drop-shadow(0 1px 0 #DCD9EF) drop-shadow(0 -1px 0 #DCD9EF) drop-shadow(0 14px 18px rgba(21,19,58,.07));
    }
    .ticket {
      --stub: 116px; --stubh: 66px;
      display: flex; background: #fff; border-radius: 18px;
      -webkit-mask: radial-gradient(circle 11px at var(--stub) 0, #0000 98%, #000) top / 100% 51% no-repeat, radial-gradient(circle 11px at var(--stub) 100%, #0000 98%, #000) bottom / 100% 51% no-repeat;
              mask: radial-gradient(circle 11px at var(--stub) 0, #0000 98%, #000) top / 100% 51% no-repeat, radial-gradient(circle 11px at var(--stub) 100%, #0000 98%, #000) bottom / 100% 51% no-repeat;
    }
    .ticket-stub { position: relative; width: var(--stub); flex: none; box-sizing: border-box; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 1rem .5rem; background: #F0EFFE; border-radius: 18px 0 0 18px; }
    .ticket-stub::after { content: ''; position: absolute; top: 16px; bottom: 16px; right: -1px; border-left: 2px dashed #C9C5EC; }
    .stub-month { font-size: .8rem; font-weight: 700; letter-spacing: .04em; color: #4338CA; text-transform: uppercase; }
    .stub-day { font-family: "Bricolage Grotesque", Figtree, sans-serif; font-weight: 800; font-size: 2.9rem; line-height: 1; letter-spacing: -.02em; color: var(--ink); margin: .1rem 0 .2rem; }
    .stub-wd { font-size: .75rem; font-weight: 500; color: #5B5987; }
    .ticket-body { flex: 1; min-width: 0; padding: 1.25rem 1.4rem 1.1rem; }

    @media (max-width: 639px) {
      .ticket {
        flex-direction: column;
        -webkit-mask: radial-gradient(circle 11px at 0 var(--stubh), #0000 98%, #000) left / 51% 100% no-repeat, radial-gradient(circle 11px at 100% var(--stubh), #0000 98%, #000) right / 51% 100% no-repeat;
                mask: radial-gradient(circle 11px at 0 var(--stubh), #0000 98%, #000) left / 51% 100% no-repeat, radial-gradient(circle 11px at 100% var(--stubh), #0000 98%, #000) right / 51% 100% no-repeat;
      }
      .ticket-stub { width: 100%; height: var(--stubh); flex-direction: row; justify-content: flex-start; gap: .75rem; padding: 0 1.4rem; border-radius: 18px 18px 0 0; }
      .ticket-stub::after { top: auto; bottom: -1px; left: 16px; right: 16px; border-left: 0; border-top: 2px dashed #C9C5EC; }
      .stub-day { font-size: 1.9rem; margin: 0; }
    }

    /* Seats */
    .seat { width: 26px; height: 28px; flex: none; }
    .seat-sm { width: 19px; height: 20px; }
    .seat-open path, .seat-open rect { fill: #EEEDFC; stroke: #BDB8EE; stroke-width: 1; }
    .seat-booked path, .seat-booked rect { fill: #F5A524; stroke: #DD8A08; stroke-width: 1; }
    .seat-booked { animation: seat-pop .3s ease-out; transform-origin: 50% 80%; }
    @keyframes seat-pop { 0% { transform: scale(.55); } 70% { transform: scale(1.12); } 100% { transform: scale(1); } }

    /* Toast */
    .toast { display: flex; align-items: flex-start; gap: .65rem; padding: .8rem .9rem; border-radius: 14px; font-size: .88rem; font-weight: 500; box-shadow: 0 18px 40px -12px rgba(21,19,58,.35); animation: toast-in .22s ease-out; }
    .toast-ok { background: #0F5C46; color: #E7F8F1; }
    .toast-error { background: #7F1D22; color: #FDECEC; }
    @keyframes toast-in { from { transform: translateY(10px); opacity: 0; } to { transform: translateY(0); opacity: 1; } }

    /* API log */
    .log { background: #1B1946; border: 1px solid #2D2A6A; border-radius: 18px; color: #E4E2FF; }
    .log details > summary { list-style: none; cursor: pointer; }
    .log details > summary::-webkit-details-marker { display: none; }
    .log details[open] > summary .chev { transform: rotate(90deg); }
    .chev { transition: transform .15s; }
    .log pre { scrollbar-width: thin; }

    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { animation: none !important; transition: none !important; }
    }
  </style>
</head>
<body class="min-h-screen">
  <div id="root"></div>

  <script type="text/babel">
    const { useState, useEffect, useCallback } = React;

    const LOGO_LIGHT = '<svg xmlns="http://www.w3.org/2000/svg" width="204" height="64" viewBox="0 0 204 64" fill="none"><defs><linearGradient id="llg" x1="8" y1="4" x2="58" y2="62" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#4F46E5"/><stop offset="1" stop-color="#7C3AED"/></linearGradient></defs><rect width="64" height="64" rx="18" fill="url(#llg)"/><g transform="translate(32 32) rotate(-6) scale(.9) translate(-32 -32)"><path d="M13 16H51a4 4 0 0 1 4 4v7.5a4.5 4.5 0 0 0 0 9V44a4 4 0 0 1-4 4H13a4 4 0 0 1-4-4v-7.5a4.5 4.5 0 0 0 0-9V20a4 4 0 0 1 4-4Z" fill="#fff"/><path d="M47.6 21v22" stroke="#C7D2FE" stroke-width="1.8" stroke-linecap="round" stroke-dasharray="0.1 3.7"/><path d="M12.5 39.5v-7.5a4 4 0 0 1 8 0v7.5Z" fill="#A5B4FC"/><rect x="11.5" y="41" width="10" height="3.4" rx="1.7" fill="#A5B4FC"/><path d="M24.5 39.5v-7.5a4 4 0 0 1 8 0v7.5Z" fill="#A5B4FC"/><rect x="23.5" y="41" width="10" height="3.4" rx="1.7" fill="#A5B4FC"/><path d="M36.5 39.5v-7.5a4 4 0 0 1 8 0v7.5Z" fill="#F5A524"/><rect x="35.5" y="41" width="10" height="3.4" rx="1.7" fill="#F5A524"/></g><path d="M85.68 43.59Q83.45 43.59 81.64 43.19Q79.84 42.79 78.49 42.03Q77.15 41.28 76.29 40.21Q75.43 39.14 75.09 37.83L80.13 35.61Q80.43 36.32 81.16 37.06Q81.9 37.79 83.13 38.25Q84.37 38.72 86.14 38.72Q87.82 38.72 88.76 38.23Q89.71 37.75 89.71 36.83Q89.71 36.15 89.18 35.75Q88.66 35.36 87.61 35.04Q86.56 34.73 85 34.43Q83.41 34.1 81.77 33.66Q80.13 33.21 78.7 32.44Q77.28 31.66 76.41 30.38Q75.55 29.1 75.55 27.12Q75.55 25.07 76.65 23.53Q77.74 22 79.9 21.12Q82.06 20.24 85.17 20.24Q87.94 20.24 90.04 20.95Q92.14 21.66 93.55 22.99Q94.96 24.31 95.5 26.16L90.09 28.09Q89.88 27.17 89.22 26.49Q88.57 25.82 87.59 25.46Q86.6 25.11 85.26 25.11Q83.62 25.11 82.72 25.61Q81.81 26.12 81.81 26.96Q81.81 27.63 82.42 28.07Q83.03 28.51 84.16 28.8Q85.3 29.1 86.85 29.43Q88.49 29.77 90.11 30.21Q91.72 30.65 93.05 31.39Q94.37 32.12 95.15 33.32Q95.92 34.52 95.92 36.41Q95.92 38.63 94.75 40.25Q93.57 41.87 91.28 42.73Q88.99 43.59 85.68 43.59Z M109.78 43.59Q107.01 43.59 104.83 42.85Q102.64 42.12 101.11 40.69Q99.58 39.26 98.78 37.16Q97.98 35.06 97.98 32.33Q97.98 29.69 98.76 27.46Q99.54 25.23 100.99 23.62Q102.43 22 104.56 21.12Q106.68 20.24 109.32 20.24Q112.01 20.24 114.05 21.1Q116.08 21.96 117.41 23.64Q118.73 25.32 119.36 27.73Q119.99 30.15 119.78 33.26L104.49 33.38Q104.7 35.94 105.96 37.2Q107.43 38.76 109.74 38.76Q110.88 38.76 111.63 38.44Q112.39 38.13 112.87 37.64Q113.35 37.16 113.63 36.57Q113.9 35.99 114.07 35.44L119.95 36.7Q119.61 38.25 118.88 39.51Q118.14 40.77 116.9 41.7Q115.66 42.62 113.92 43.11Q112.18 43.59 109.78 43.59ZM104.66 29.85 113.61 29.77Q113.61 28.72 113.27 27.92Q112.72 26.62 111.67 26.01Q110.62 25.4 109.41 25.4Q107.94 25.4 106.82 26.2Q105.71 27 105.08 28.51Q104.83 29.1 104.66 29.85Z M128.68 43.59Q126.84 43.59 125.41 42.85Q123.98 42.12 123.18 40.71Q122.38 39.3 122.38 37.29Q122.38 35.4 123.12 34.16Q123.85 32.92 125.26 32.19Q126.67 31.45 128.64 30.97Q130.62 30.48 133.14 30.11Q134.35 29.9 135.17 29.71Q135.99 29.52 136.41 29.1Q136.83 28.68 136.83 27.88Q136.83 26.83 136.08 26.07Q135.32 25.32 133.64 25.32Q132.46 25.32 131.52 25.74Q130.57 26.16 129.9 26.96Q129.23 27.75 128.89 28.89L122.93 27.12Q123.48 25.36 124.46 24.06Q125.45 22.76 126.84 21.89Q128.22 21.03 130.01 20.63Q131.79 20.24 133.81 20.24Q137.17 20.24 139.29 21.31Q141.41 22.38 142.44 24.62Q143.47 26.87 143.47 30.4V33.8Q143.47 35.31 143.53 36.85Q143.59 38.38 143.7 39.91Q143.8 41.45 143.97 43H138.01Q137.84 42.03 137.67 40.67Q137.5 39.3 137.42 37.88H136.62Q136.03 39.47 134.92 40.8Q133.81 42.12 132.23 42.85Q130.66 43.59 128.68 43.59ZM131.75 38.8Q132.51 38.8 133.28 38.53Q134.06 38.25 134.77 37.77Q135.49 37.29 136.08 36.57Q136.66 35.86 136.96 35.02L136.87 32.37Q136.5 32.58 136.03 32.71Q135.07 33 134.08 33.17Q133.09 33.34 132.15 33.53Q131.2 33.72 130.47 34.01Q129.73 34.31 129.31 34.81Q128.89 35.31 128.89 36.2Q128.89 37.37 129.69 38.09Q130.49 38.8 131.75 38.8Z M156.7 43.55Q152.79 43.55 150.94 41.47Q149.1 39.39 149.1 34.81V26.12H145.95L146.07 20.87H148.34Q149.68 20.82 150.38 20.45Q151.07 20.07 151.24 19.02L151.78 15.91H155.61V20.82H160.94V26.33H155.61V34.52Q155.61 35.94 156.3 36.62Q156.99 37.29 158.42 37.29Q159.22 37.29 159.93 37.12Q160.65 36.95 161.11 36.66V42.92Q159.76 43.34 158.65 43.44Q157.54 43.55 156.7 43.55Z M164.68 43V12.76H171.31V43Z M184.67 50.73Q182.99 50.73 181.23 50.43Q179.46 50.14 177.89 49.57Q176.31 49.01 175.18 48.08L176.82 42.08Q178.29 43.46 180.37 44.13Q182.44 44.81 184.38 44.81Q186.6 44.81 188.05 43.95Q189.5 43.08 190.28 41.3Q191.05 39.51 191.18 36.87L191.39 33.21H190.38Q190 35.94 189.06 37.67Q188.11 39.39 186.67 40.21Q185.22 41.03 183.24 41.03Q180.81 41.03 179.17 39.81Q177.53 38.59 176.71 36.13Q175.89 33.68 175.89 30.02V20.82H182.7V28.34Q182.7 32.21 183.47 33.87Q184.25 35.52 185.93 35.52Q186.81 35.52 187.53 35.02Q188.24 34.52 188.74 33.59Q189.25 32.67 189.52 31.34Q189.79 30.02 189.79 28.38V20.82H196.56V37.12Q196.56 39.77 196.07 41.95Q195.59 44.13 194.65 45.77Q193.7 47.41 192.27 48.52Q190.84 49.64 188.95 50.18Q187.06 50.73 184.67 50.73Z" fill="#FFFFFF"/></svg>';
    const LOGO_MARK = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64" fill="none"><defs><linearGradient id="mg" x1="8" y1="4" x2="58" y2="62" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#4F46E5"/><stop offset="1" stop-color="#7C3AED"/></linearGradient></defs><rect width="64" height="64" rx="18" fill="url(#mg)"/><g transform="translate(32 32) rotate(-6) scale(.9) translate(-32 -32)"><path d="M13 16H51a4 4 0 0 1 4 4v7.5a4.5 4.5 0 0 0 0 9V44a4 4 0 0 1-4 4H13a4 4 0 0 1-4-4v-7.5a4.5 4.5 0 0 0 0-9V20a4 4 0 0 1 4-4Z" fill="#fff"/><path d="M47.6 21v22" stroke="#C7D2FE" stroke-width="1.8" stroke-linecap="round" stroke-dasharray="0.1 3.7"/><path d="M12.5 39.5v-7.5a4 4 0 0 1 8 0v7.5Z" fill="#A5B4FC"/><rect x="11.5" y="41" width="10" height="3.4" rx="1.7" fill="#A5B4FC"/><path d="M24.5 39.5v-7.5a4 4 0 0 1 8 0v7.5Z" fill="#A5B4FC"/><rect x="23.5" y="41" width="10" height="3.4" rx="1.7" fill="#A5B4FC"/><path d="M36.5 39.5v-7.5a4 4 0 0 1 8 0v7.5Z" fill="#F5A524"/><rect x="35.5" y="41" width="10" height="3.4" rx="1.7" fill="#F5A524"/></g></svg>';
    const SAMPLE_EMAILS = ['alice@example.com', 'bob@example.com', 'charlie@example.com'];
    const MAX_SEATS_SHOWN = 48;
    const AVATAR_TONES = [
      'bg-violet-100 text-violet-800',
      'bg-sky-100 text-sky-800',
      'bg-emerald-100 text-emerald-800',
      'bg-amber-100 text-amber-800',
      'bg-rose-100 text-rose-800',
    ];

    const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

    function toneFor(text) {
      let h = 0;
      for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
      return AVATAR_TONES[h % AVATAR_TONES.length];
    }

    // Event dates are stored as UTC midnight, so format them in UTC to avoid off-by-one days.
    function dateParts(iso) {
      const d = new Date(iso);
      const fmt = (o) => d.toLocaleDateString(undefined, Object.assign({ timeZone: 'UTC' }, o));
      return { month: fmt({ month: 'short' }), day: fmt({ day: 'numeric' }), weekday: fmt({ weekday: 'short' }), year: d.getUTCFullYear() };
    }

    function isPast(iso) {
      const t = new Date();
      return new Date(iso).getTime() < Date.UTC(t.getFullYear(), t.getMonth(), t.getDate());
    }

    function Seat({ booked, label, small }) {
      return (
        <svg
          viewBox="0 0 24 26"
          aria-hidden="true"
          className={'seat ' + (small ? 'seat-sm ' : '') + (booked ? 'seat-booked' : 'seat-open')}
        >
          <title>{label}</title>
          <path d="M5 16.5V9a7 7 0 0 1 14 0v7.5Z" />
          <rect x="2" y="18.5" width="20" height="6" rx="3" />
        </svg>
      );
    }

    function SeatMap({ capacity, attendees }) {
      const booked = attendees.length;
      const summary = booked + ' of ' + capacity + ' seats booked';

      if (capacity > MAX_SEATS_SHOWN) {
        const pct = Math.min(100, Math.round((booked / capacity) * 100));
        return (
          <div role="img" aria-label={summary} className="h-3 w-full rounded-full bg-velvet-tint border border-line overflow-hidden">
            <div className="h-full bg-marquee" style={{ width: pct + '%' }}></div>
          </div>
        );
      }

      const seats = [];
      for (let i = 0; i < capacity; i++) {
        const isBooked = i < booked;
        seats.push(<Seat key={i} booked={isBooked} label={isBooked ? 'Booked: ' + attendees[i] : 'Open seat'} />);
      }
      return (
        <div role="img" aria-label={summary} className="flex flex-wrap gap-1.5">
          {seats}
        </div>
      );
    }

    function StatusBadge({ ev }) {
      const left = ev.remainingSeats;
      let cls = 'bg-emerald-50 text-emerald-800 border-emerald-200';
      let text = plural(left, 'seat left', 'seats left');
      if (left <= 0) {
        cls = 'bg-rose-50 text-rose-800 border-rose-200';
        text = 'Full';
      } else if (left / ev.capacity <= 0.25) {
        cls = 'bg-amber-50 text-amber-900 border-amber-200';
      }
      return <span className={'inline-flex items-center px-2.5 py-0.5 rounded-full border text-xs font-bold ' + cls}>{text}</span>;
    }

    function MethodPill({ method }) {
      const tone = method === 'GET' ? 'bg-sky-400/15 text-sky-300' : method === 'POST' ? 'bg-emerald-400/15 text-emerald-300' : 'bg-rose-400/15 text-rose-300';
      return <span className={'px-1.5 py-0.5 rounded font-mono text-[11px] font-semibold ' + tone}>{method}</span>;
    }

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
      const [apiOnline, setApiOnline] = useState(null);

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
          setApiOnline(true);
          if (!silent) recordLog('GET', '/api/events', res.status, data);
          if (res.ok) {
            setEvents(data.events || []);
          }
        } catch (err) {
          setApiOnline(false);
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


      // ---- derived data & small UI helpers -------------------------------------
      useEffect(() => {
        if (!banner) return undefined;
        const timer = setTimeout(() => setBanner(null), banner.type === 'error' ? 9000 : 5000);
        return () => clearTimeout(timer);
      }, [banner]);

      const copyId = async (id) => {
        try {
          await navigator.clipboard.writeText(id);
          setBanner({ type: 'success', text: 'Event ID copied' });
        } catch (err) {
          setBanner({ type: 'error', text: 'Could not copy the ID. Select it and copy it manually.' });
        }
      };

      const adjustCapacity = (delta) => {
        const next = Math.max(1, (parseInt(capacity, 10) || 0) + delta);
        setCapacity(String(next));
      };

      const totalSeats = events.reduce((n, ev) => n + ev.capacity, 0);
      const bookedSeats = events.reduce((n, ev) => n + ev.bookedCount, 0);
      const openSeats = events.reduce((n, ev) => n + Math.max(0, ev.remainingSeats), 0);
      const fullEvents = events.filter((ev) => ev.remainingSeats <= 0).length;

      const capN = Number(capacity);
      const previewSeats = Number.isInteger(capN) && capN >= 1 ? Math.min(capN, 24) : 0;

      const statusDot = apiOnline === false ? 'bg-rose-400' : apiOnline ? 'bg-emerald-400' : 'bg-amber-300';
      const statusText = apiOnline === false ? 'API unreachable' : apiOnline ? 'API connected' : 'Connecting…';

      return (
        <div>
          {/* Hero */}
          <header className="hero text-white">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-5 pb-28 lg:pb-32">
              <div className="flex items-center justify-between gap-4">
                <span className="logo" role="img" aria-label="Seatly" dangerouslySetInnerHTML={{ __html: LOGO_LIGHT }}></span>
                <div className="flex items-center gap-2 sm:gap-3">
                  <span className="hidden sm:inline-flex items-center gap-2 text-sm font-medium text-indigo-100 px-3 py-1.5 rounded-full border border-white/15 bg-white/5" role="status">
                    <span className={'w-2 h-2 rounded-full ' + statusDot}></span>
                    {statusText}
                  </span>
                  <a href="/" target="_blank" rel="noreferrer" className="btn btn-ghost">JSON root ↗</a>
                  <button type="button" onClick={() => fetchEvents(false)} className="btn btn-light">Refresh</button>
                </div>
              </div>

              <div className="mt-10 lg:mt-14 flex flex-col lg:flex-row lg:items-end lg:justify-between gap-8">
                <div className="max-w-xl">
                  <h1 className="font-display text-4xl sm:text-5xl font-extrabold tracking-tight leading-[1.05]">
                    Events and seat limits
                  </h1>
                  <p className="mt-4 text-base leading-relaxed text-indigo-100/85">
                    Create an event, set how many seats it has, and book attendees until it is full. Every request and response appears in the API log.
                  </p>
                </div>

                <dl className="grid grid-cols-2 sm:grid-cols-4 gap-x-8 gap-y-4">
                  <div>
                    <dt className="text-xs font-medium text-indigo-200/75">Events</dt>
                    <dd className="font-display text-2xl font-bold">{events.length}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-indigo-200/75">Seats booked</dt>
                    <dd className="font-display text-2xl font-bold">
                      {bookedSeats}
                      <span className="text-base font-semibold text-indigo-200/60"> / {totalSeats}</span>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-indigo-200/75">Seats open</dt>
                    <dd className="font-display text-2xl font-bold">{openSeats}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-indigo-200/75">Full events</dt>
                    <dd className="font-display text-2xl font-bold">{fullEvents}</dd>
                  </div>
                </dl>
              </div>
            </div>
          </header>

          {/* Toast */}
          {banner && (
            <div
              className="fixed z-50 bottom-4 left-4 right-4 sm:left-auto sm:right-6 sm:bottom-6 sm:max-w-sm"
              role={banner.type === 'error' ? 'alert' : 'status'}
            >
              <div className={'toast ' + (banner.type === 'error' ? 'toast-error' : 'toast-ok')}>
                <svg className="w-5 h-5 mt-0.5 flex-none" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  {banner.type === 'error' ? (
                    <path d="M10 6v5M10 14.2v.1M2.8 16h14.4L10 3.5 2.8 16Z" />
                  ) : (
                    <path d="m4.5 10.5 3.5 3.5 7.5-8" />
                  )}
                </svg>
                <div className="flex-1 leading-snug">{banner.text}</div>
                <button
                  type="button"
                  onClick={() => setBanner(null)}
                  aria-label="Dismiss message"
                  className="flex-none -mr-1 -mt-0.5 w-6 h-6 rounded-md opacity-75 hover:opacity-100 hover:bg-white/10 text-lg leading-none"
                >
                  ×
                </button>
              </div>
            </div>
          )}

          <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 -mt-20 lg:-mt-24 pb-16">
            <div className="grid grid-cols-1 lg:grid-cols-12 lg:grid-rows-[auto_1fr] gap-6 lg:gap-8 items-start">
              {/* Create event (left), events (right), API log (left, below the form on desktop and last on mobile) */}
                <section className="card p-5 sm:p-6 lg:col-span-4 lg:col-start-1 lg:row-start-1" aria-labelledby="create-title">
                  <div className="flex items-center justify-between mb-5">
                    <h2 id="create-title" className="font-display text-xl font-bold">New event</h2>
                    <button type="button" onClick={fillSampleEvent} className="text-sm font-semibold text-velvet hover:text-velvet-dark underline underline-offset-2">
                      Use sample
                    </button>
                  </div>

                  <form onSubmit={handleCreateEvent} className="space-y-4">
                    <div>
                      <label className="label" htmlFor="ev-name">Event name</label>
                      <input
                        id="ev-name"
                        type="text"
                        required
                        placeholder="e.g. Cloud & AI Summit"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        className="field"
                      />
                    </div>

                    <div>
                      <label className="label" htmlFor="ev-date">Date</label>
                      <input
                        id="ev-date"
                        type="date"
                        required
                        value={date}
                        onChange={(e) => setDate(e.target.value)}
                        className="field"
                      />
                    </div>

                    <div>
                      <label className="label" htmlFor="ev-cap">Seats</label>
                      <div className="flex items-stretch gap-2">
                        <button type="button" onClick={() => adjustCapacity(-1)} aria-label="Remove one seat" className="btn btn-quiet w-11 text-base">−</button>
                        <input
                          id="ev-cap"
                          type="number"
                          min="1"
                          step="1"
                          required
                          value={capacity}
                          onChange={(e) => setCapacity(e.target.value)}
                          className="field text-center font-semibold"
                        />
                        <button type="button" onClick={() => adjustCapacity(1)} aria-label="Add one seat" className="btn btn-quiet w-11 text-base">+</button>
                      </div>
                      <div className="mt-3 flex flex-wrap items-center gap-1 min-h-[22px]" aria-hidden="true">
                        {Array.from({ length: previewSeats }).map((_, i) => (
                          <Seat key={i} small booked={false} label="Open seat" />
                        ))}
                        {capN > 24 && <span className="text-xs font-semibold text-ink-mute ml-1">+{capN - 24}</span>}
                      </div>
                    </div>

                    <button type="submit" disabled={submitting} className="btn btn-primary w-full py-3">
                      {submitting ? 'Creating…' : 'Create event'}
                    </button>
                    <p className="text-center font-mono text-[11px] text-ink-mute">POST /api/events</p>
                  </form>
                </section>

                <section className="log p-4 sm:p-5 order-3 lg:order-none lg:col-span-4 lg:col-start-1 lg:row-start-2" aria-labelledby="log-title">
                  <div className="flex items-center justify-between mb-3">
                    <h3 id="log-title" className="font-display text-base font-bold text-white">
                      API log
                      <span className="ml-2 text-xs font-medium text-indigo-200/70 font-sans">{plural(apiLogs.length, "request", "requests")}</span>
                    </h3>
                    {apiLogs.length > 0 && (
                      <button type="button" onClick={() => setApiLogs([])} className="text-xs font-semibold text-indigo-200 hover:text-white underline underline-offset-2">
                        Clear
                      </button>
                    )}
                  </div>

                  {apiLogs.length === 0 ? (
                    <p className="text-sm text-indigo-200/75 leading-relaxed">
                      Create an event or book a seat to see the raw JSON response for each request.
                    </p>
                  ) : (
                    <div className="space-y-2 max-h-[26rem] overflow-y-auto pr-1">
                      {apiLogs.map((log, i) => (
                        <details key={log.id} open={i === 0} className="rounded-xl bg-white/5 border border-white/10">
                          <summary className="flex items-center gap-2 px-3 py-2.5">
                            <svg className="chev w-3 h-3 flex-none text-indigo-300" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m4 2 4 4-4 4" /></svg>
                            <MethodPill method={log.method} />
                            <span className="flex-1 min-w-0 truncate font-mono text-xs text-indigo-100">{log.url}</span>
                            <span className={'px-1.5 py-0.5 rounded font-mono text-[11px] font-bold ' + (log.status >= 400 ? 'bg-rose-400/20 text-rose-300' : 'bg-emerald-400/20 text-emerald-300')}>
                              {log.status}
                            </span>
                          </summary>
                          <div className="px-3 pb-3">
                            <div className="text-[11px] text-indigo-200/60 mb-1.5">{log.time}</div>
                            <pre className="font-mono text-[11px] leading-relaxed text-indigo-100/90 overflow-x-auto whitespace-pre-wrap break-words">
                              {JSON.stringify(log.data, null, 2)}
                            </pre>
                          </div>
                        </details>
                      ))}
                    </div>
                  )}
                </section>

              {/* Events */}
              <div className="order-2 lg:order-none lg:col-span-8 lg:col-start-5 lg:row-start-1 lg:row-span-2">
                <div className="flex items-baseline justify-between mb-4 lg:pt-1">
                  <h2 className="font-display text-xl font-bold text-ink lg:text-white">
                    Scheduled events
                    <span className="ml-2 text-sm font-semibold text-ink-mute lg:text-indigo-200/80 font-sans">{events.length}</span>
                  </h2>
                </div>

                {loading ? (
                  <div className="space-y-5" aria-busy="true" aria-label="Loading events">
                    {[0, 1].map((i) => (
                      <div key={i} className="card h-44 animate-pulse bg-white"></div>
                    ))}
                  </div>
                ) : events.length === 0 ? (
                  <div className="card border-dashed p-10 sm:p-14 text-center">
                    <span className="logo-lg inline-block" aria-hidden="true" dangerouslySetInnerHTML={{ __html: LOGO_MARK }}></span>
                    <p className="mt-5 font-display text-xl font-bold">No events yet</p>
                    <p className="mt-1.5 text-sm text-ink-soft max-w-sm mx-auto leading-relaxed">
                      Create your first event to start booking seats. Use the sample to fill the form with a ready-made event.
                    </p>
                    <button type="button" onClick={fillSampleEvent} className="btn btn-primary mt-6">Use sample</button>
                  </div>
                ) : (
                  <div className="space-y-6">
                    {events.map((ev) => {
                      const isFull = ev.remainingSeats <= 0;
                      const parts = dateParts(ev.date);
                      const past = isPast(ev.date);

                      return (
                        <article key={ev.id} className="ticket-wrap">
                          <div className="ticket">
                            <div className="ticket-stub" aria-label={parts.weekday + ', ' + parts.month + ' ' + parts.day + ', ' + parts.year}>
                              <span className="stub-month">{parts.month}</span>
                              <span className="stub-day">{parts.day}</span>
                              <span className="stub-wd">{parts.weekday}, {parts.year}</span>
                            </div>

                            <div className="ticket-body">
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                                <h3 className="font-display text-xl font-bold leading-tight break-words">{ev.name}</h3>
                                <StatusBadge ev={ev} />
                                {past && (
                                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full border border-line bg-paper text-xs font-semibold text-ink-soft">Past</span>
                                )}
                              </div>
                              <p className="mt-1 text-sm text-ink-soft">
                                {ev.bookedCount} of {plural(ev.capacity, 'seat', 'seats')} booked
                              </p>

                              <div className="mt-4">
                                <SeatMap capacity={ev.capacity} attendees={ev.attendees} />
                              </div>

                              {/* Book a seat */}
                              <form
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  handleBookSeat(ev.id);
                                }}
                                className="mt-5 flex flex-col sm:flex-row gap-2.5"
                              >
                                <input
                                  type="email"
                                  aria-label={'Attendee email for ' + ev.name}
                                  placeholder="Attendee email, e.g. alice@example.com"
                                  value={attendeeInputs[ev.id] || ''}
                                  onChange={(e) =>
                                    setAttendeeInputs((prev) => ({
                                      ...prev,
                                      [ev.id]: e.target.value,
                                    }))
                                  }
                                  className="field flex-1"
                                />
                                <button type="submit" className={'btn ' + (isFull ? 'btn-warn' : 'btn-primary')}>
                                  {isFull ? 'Test full booking (409)' : 'Book seat'}
                                </button>
                              </form>

                              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                                <span className="text-xs font-medium text-ink-mute">Quick book</span>
                                {SAMPLE_EMAILS.map((sample) => (
                                  <button
                                    key={sample}
                                    type="button"
                                    onClick={() => handleBookSeat(ev.id, sample)}
                                    className="px-2.5 py-1 rounded-full border border-line bg-paper hover:bg-velvet-tint hover:border-indigo-200 text-ink-soft font-mono text-xs transition"
                                  >
                                    + {sample}
                                  </button>
                                ))}
                              </div>

                              {/* Attendees */}
                              <div className="mt-5">
                                <h4 className="text-sm font-semibold text-ink">
                                  Attendees <span className="text-ink-mute font-medium">({ev.attendees.length})</span>
                                </h4>
                                {ev.attendees.length === 0 ? (
                                  <p className="mt-1.5 text-sm text-ink-mute">No bookings yet.</p>
                                ) : (
                                  <ul className="mt-2 flex flex-wrap gap-2">
                                    {ev.attendees.map((person) => (
                                      <li
                                        key={person}
                                        className="inline-flex items-center gap-2 pl-1.5 pr-1 py-1 rounded-full bg-paper border border-line text-xs font-medium text-ink"
                                      >
                                        <span className={'w-6 h-6 rounded-full inline-flex items-center justify-center text-[11px] font-bold uppercase ' + toneFor(person)} aria-hidden="true">
                                          {person.charAt(0)}
                                        </span>
                                        <span>{person}</span>
                                        <button
                                          type="button"
                                          onClick={() => handleCancelBooking(ev.id, person)}
                                          title="Cancel booking and free the seat"
                                          aria-label={'Cancel booking for ' + person}
                                          className="w-6 h-6 rounded-full inline-flex items-center justify-center text-ink-mute hover:bg-rose-50 hover:text-rose-700 text-base leading-none transition"
                                        >
                                          ×
                                        </button>
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </div>

                              {/* Card footer */}
                              <div className="mt-5 pt-4 border-t border-line flex flex-wrap items-center justify-between gap-3">
                                <button
                                  type="button"
                                  onClick={() => copyId(ev.id)}
                                  title={'Copy event ID ' + ev.id}
                                  className="inline-flex items-center gap-1.5 font-mono text-xs text-ink-mute hover:text-ink transition"
                                >
                                  <svg className="w-3.5 h-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.8" /><path d="M10.5 5.5V4a1.8 1.8 0 0 0-1.8-1.8H4A1.8 1.8 0 0 0 2.2 4v4.7A1.8 1.8 0 0 0 4 10.5h1.5" /></svg>
                                  ID {ev.id.slice(0, 6)}…{ev.id.slice(-4)}
                                </button>
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => handleTestDuplicateEvent(ev)}
                                    title="Try to create a second event with the same name and date"
                                    className="btn btn-quiet"
                                  >
                                    Test duplicate (409)
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteEvent(ev.id, ev.name)}
                                    title="Cancel and delete this entire event"
                                    className="btn btn-quiet btn-danger"
                                  >
                                    Cancel event
                                  </button>
                                </div>
                              </div>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </main>

          <footer className="border-t border-line">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-sm text-ink-mute">
              <span>Seatly, MERN lab task 5: event booking with seat limits.</span>
              <a href="/api/events" target="_blank" rel="noreferrer" className="font-mono text-xs hover:text-ink underline underline-offset-2">GET /api/events</a>
            </div>
          </footer>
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