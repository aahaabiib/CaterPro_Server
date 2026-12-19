# CaterPro — Express API (Server)

REST API for the CaterPro catering platform.

**Live API URL:** https://YOUR-SERVER-URL.vercel.app  
**Client:** see the `client/` folder / your client repo link

## Purpose

Secure backend that owns all business rules: price/total calculation, role-based access, booking and event workflow, Stripe payment verification, analytics aggregation and the AI assistant.

## Key Features

- **JWT verification** of BetterAuth tokens using the client's public JWKS (`jose`), then the user + role are loaded from MongoDB on every request
- **RBAC middleware** — `verifyJWT`, `requireRole('admin' | 'manager' | 'customer')`, ownership checks on every resource
- **Server-side pricing** — total = package price (read from DB) × guest count; the client can never send a price
- **Booking state machine** — Pending → Confirmed → Preparation → In Progress → Completed (one step at a time)
- **Stripe Checkout** — only for Completed bookings; session is verified with Stripe, amount re-checked, unique index prevents two `Paid` transactions per booking; webhook as a safety net
- **Backend search / filter / sort / pagination** for packages
- **MongoDB aggregation pipelines** for customer, manager and admin dashboards
- **Gemini AI assistant** — API key stays on the server; prompt is fed with real package data
- Zod validation on every write endpoint, Helmet, CORS allow-list, centralised error handler

## npm Packages Used

`express`, `cors`, `helmet`, `morgan`, `dotenv`, `mongodb`, `jose`, `stripe`, `@google/generative-ai`, `zod`, `nodemon` (dev)

## Getting Started

```bash
npm install
cp .env.example .env     # fill in the values
npm run dev              # http://localhost:5000
npm run seed             # categories (+ demo packages if a manager exists)
npm run make-admin -- you@example.com
```

## API Overview

| Area | Endpoints |
| --- | --- |
| Public | `GET /api/packages`, `GET /api/packages/:id`, `GET /api/categories`, `GET /api/reviews`, `POST /api/public/contact`, `POST /api/ai/chat` |
| Customer | `POST /api/bookings`, `GET /api/bookings/my`, `PATCH /api/bookings/:id/cancel`, `POST /api/payments/checkout`, `POST /api/payments/verify`, `POST /api/reviews` |
| Manager | `/api/packages` (CRUD), `GET /api/bookings/manager/requests`, `PATCH /api/bookings/:id/decision`, `PATCH /api/bookings/:id/progress`, `GET /api/payments/manager` |
| Admin | `/api/categories` (CRUD), `/api/users/admin/*`, `GET /api/bookings/admin/all`, `GET /api/payments/admin` |
| Analytics | `GET /api/analytics/{customer,manager,admin}` |

All secrets (MongoDB, Stripe, Gemini) are read from environment variables — see `.env.example`.
