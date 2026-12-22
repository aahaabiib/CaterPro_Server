import { Router } from "express";
import Stripe from "stripe";
import { z } from "zod";
import { col } from "../config/db.js";
import { verifyJWT, requireRole } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import {
  asyncHandler,
  HttpError,
  toObjectId,
  generateTransactionId,
  BOOKING_STATUS as S,
  PAYMENT_STATUS as P,
} from "../utils/helpers.js";
import { notify } from "../utils/notify.js";

const router = Router();

// BDT by default. If your Stripe account rejects BDT, set STRIPE_CURRENCY=usd
const CURRENCY = (process.env.STRIPE_CURRENCY || "bdt").toLowerCase();

let stripeClient;
const stripe = () => {
  if (!stripeClient) {
    if (!process.env.STRIPE_SECRET_KEY) throw new HttpError(500, "Stripe is not configured");
    stripeClient = new Stripe(process.env.STRIPE_SECRET_KEY);
  }
  return stripeClient;
};

const clientUrl = () => (process.env.CLIENT_URL || "http://localhost:3000").split(",")[0].trim().replace(/\/$/, "");

/**
 * Marks a transaction + booking as PAID. Safe to call many times (success page,
 * webhook, retries): the partial unique index on transactions(bookingId, status=Paid)
 * and the conditional update make sure money is only ever recorded once.
 */
async function settleSession(session) {
  const transactionId = session.metadata?.transactionId;
  const bookingId = session.metadata?.bookingId;
  if (!transactionId || !bookingId) throw new HttpError(400, "Invalid payment session");

  const txn = await col("transactions").findOne({ transactionId });
  if (!txn || txn.bookingId !== bookingId) throw new HttpError(404, "Transaction not found");
  if (txn.status === P.PAID) return txn;

  if (session.payment_status !== "paid") {
    return txn; // not paid (yet) -> do NOT change anything
  }
  // amount returned by Stripe must match what WE stored (stripe uses smallest unit)
  if (session.amount_total !== Math.round(txn.amount * 100) || session.currency !== CURRENCY) {
    await col("transactions").updateOne({ transactionId }, { $set: { status: P.FAILED, failureReason: "Amount mismatch" } });
    throw new HttpError(400, "Payment amount mismatch");
  }

  try {
    const paidAt = new Date();
    const updated = await col("transactions").findOneAndUpdate(
      { transactionId, status: { $ne: P.PAID } },
      {
        $set: {
          status: P.PAID,
          paidAt,
          stripePaymentIntent: session.payment_intent ? String(session.payment_intent) : null,
          paymentMethod: "Card (Stripe)",
        },
      },
      { returnDocument: "after" }
    );
    if (!updated) return await col("transactions").findOne({ transactionId });

    const booking = await col("bookings").findOneAndUpdate(
      { _id: toObjectId(bookingId), paymentStatus: { $ne: P.PAID } },
      { $set: { paymentStatus: P.PAID, paidAt, transactionId } },
      { returnDocument: "after" }
    );
    if (booking) {
      await notify(booking.customerId, {
        title: "Payment successful",
        message: `We received ৳${txn.amount.toLocaleString()} for "${booking.packageSnapshot.name}". Thank you!`,
        link: `/dashboard/customer/bookings/${bookingId}`,
      });
      await notify(booking.managerId, {
        title: "Payment received",
        message: `${booking.customerName} paid ৳${txn.amount.toLocaleString()} (${transactionId}).`,
        link: "/dashboard/manager/payments",
      });
    }
    return updated;
  } catch (e) {
    if (e.code === 11000) return await col("transactions").findOne({ transactionId }); // already paid
    throw e;
  }
}

// ------------- Create Stripe Checkout session (customer, completed bookings only) -------------
router.post(
  "/checkout",
  verifyJWT,
  requireRole("customer"),
  validate(z.object({ bookingId: z.string().min(1) })),
  asyncHandler(async (req, res) => {
    const _id = toObjectId(req.body.bookingId);
    if (!_id) throw new HttpError(400, "Invalid booking id");
    const booking = await col("bookings").findOne({ _id, customerId: req.user.id });
    if (!booking) throw new HttpError(404, "Booking not found");
    if (booking.status !== S.COMPLETED) throw new HttpError(400, "Payment opens only after the event is completed");
    if (booking.paymentStatus === P.PAID) throw new HttpError(409, "This booking is already paid");

    // reuse a still-open pending checkout instead of creating duplicates
    const open = await col("transactions").findOne({
      bookingId: String(booking._id),
      status: P.PENDING,
      checkoutUrl: { $exists: true },
      expiresAt: { $gt: new Date() },
    });
    if (open) return res.json({ url: open.checkoutUrl, transactionId: open.transactionId });

    // amount = stored, server-calculated total. Nothing comes from the request body.
    const amount = booking.totalAmount;
    const transactionId = generateTransactionId();

    let session;
    try {
      session = await stripe().checkout.sessions.create({
      mode: "payment",
      customer_email: req.user.email,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: CURRENCY,
            unit_amount: Math.round(amount * 100),
            product_data: {
              name: `${booking.packageSnapshot.name} — ${booking.guestCount} guests`,
              description: `Catering on ${new Date(booking.eventDate).toDateString()}`,
            },
          },
        },
      ],
      metadata: { bookingId: String(booking._id), transactionId, customerId: req.user.id },
      success_url: `${clientUrl()}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${clientUrl()}/dashboard/customer/bookings/${booking._id}?payment=cancelled`,
    });
    } catch (e) {
      console.error("Stripe checkout error:", e.message);
      throw new HttpError(502, `Stripe error: ${e.message}`);
    }

    await col("transactions").insertOne({
      transactionId,
      bookingId: String(booking._id),
      packageName: booking.packageSnapshot.name,
      customerId: booking.customerId,
      customerName: booking.customerName,
      customerEmail: booking.customerEmail,
      managerId: booking.managerId,
      managerName: booking.managerName,
      amount,
      currency: CURRENCY.toUpperCase(),
      status: P.PENDING,
      paymentMethod: "Card (Stripe)",
      stripeSessionId: session.id,
      checkoutUrl: session.url,
      expiresAt: new Date(session.expires_at * 1000),
      createdAt: new Date(),
    });

    res.json({ url: session.url, transactionId });
  })
);

// ------------- Verify after redirect (server asks Stripe, never trusts the browser) -------------
router.post(
  "/verify",
  verifyJWT,
  requireRole("customer"),
  validate(z.object({ sessionId: z.string().min(5) })),
  asyncHandler(async (req, res) => {
    const txn = await col("transactions").findOne({ stripeSessionId: req.body.sessionId });
    if (!txn || txn.customerId !== req.user.id) throw new HttpError(404, "Payment not found");

    const session = await stripe().checkout.sessions.retrieve(req.body.sessionId);
    const result = await settleSession(session);
    res.json({
      status: result.status,
      transactionId: result.transactionId,
      bookingId: result.bookingId,
      amount: result.amount,
    });
  })
);

// ------------- Stripe webhook (extra safety net) -------------
export const stripeWebhook = async (req, res) => {
  try {
    const sig = req.headers["stripe-signature"];
    const event = stripe().webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
      const { connectDB } = await import("../config/db.js");
      await connectDB();
      await settleSession(event.data.object);
    }
    if (event.type === "checkout.session.expired") {
      const { connectDB } = await import("../config/db.js");
      await connectDB();
      await col("transactions").updateOne(
        { stripeSessionId: event.data.object.id, status: P.PENDING },
        { $set: { status: P.FAILED, failureReason: "Checkout expired" } }
      );
    }
    res.json({ received: true });
  } catch (e) {
    console.error("webhook error:", e.message);
    res.status(400).send(`Webhook Error: ${e.message}`);
  }
};

// ------------- Lists -------------
router.get(
  "/my",
  verifyJWT,
  requireRole("customer"),
  asyncHandler(async (req, res) => {
    const items = await col("transactions")
      .find({ customerId: req.user.id }, { projection: { checkoutUrl: 0 } })
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ items });
  })
);

router.get(
  "/manager",
  verifyJWT,
  requireRole("manager"),
  asyncHandler(async (req, res) => {
    const items = await col("transactions")
      .find({ managerId: req.user.id }, { projection: { checkoutUrl: 0 } })
      .sort({ createdAt: -1 })
      .toArray();
    const awaiting = await col("bookings")
      .find({ managerId: req.user.id, status: S.COMPLETED, paymentStatus: { $ne: P.PAID } })
      .sort({ eventDate: -1 })
      .toArray();
    res.json({ items, awaiting });
  })
);

router.get(
  "/admin",
  verifyJWT,
  requireRole("admin"),
  asyncHandler(async (req, res) => {
    const filter = {};
    if (req.query.status) filter.status = String(req.query.status);
    const items = await col("transactions")
      .find(filter, { projection: { checkoutUrl: 0 } })
      .sort({ createdAt: -1 })
      .limit(500)
      .toArray();
    const awaiting = await col("bookings")
      .find({ status: S.COMPLETED, paymentStatus: { $ne: P.PAID } })
      .sort({ eventDate: -1 })
      .toArray();
    res.json({ items, awaiting });
  })
);

router.get(
  "/:transactionId",
  verifyJWT,
  asyncHandler(async (req, res) => {
    const t = await col("transactions").findOne(
      { transactionId: req.params.transactionId },
      { projection: { checkoutUrl: 0 } }
    );
    if (!t) throw new HttpError(404, "Transaction not found");
    const ok =
      req.user.role === "admin" ||
      (req.user.role === "customer" && t.customerId === req.user.id) ||
      (req.user.role === "manager" && t.managerId === req.user.id);
    if (!ok) throw new HttpError(403, "You cannot view this transaction");
    res.json(t);
  })
);

export default router;
