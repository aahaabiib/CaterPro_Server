import { Router } from "express";
import { z } from "zod";
import { col } from "../config/db.js";
import { verifyJWT, requireRole } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import {
  asyncHandler,
  HttpError,
  toObjectId,
  escapeRegex,
  BOOKING_STATUS as S,
  PAYMENT_STATUS as P,
  EVENT_FLOW,
} from "../utils/helpers.js";
import { notify } from "../utils/notify.js";

const router = Router();

const createSchema = z.object({
  packageId: z.string().min(1, "Package is required"),
  eventType: z.string().trim().min(2, "Event type is required").max(60),
  eventDate: z.string().refine((d) => !isNaN(Date.parse(d)), "Enter a valid event date"),
  location: z.string().trim().min(5, "Event location is required").max(200),
  guestCount: z.coerce.number().int("Guest count must be a whole number").min(1).max(10000),
  contactPhone: z.string().trim().min(6, "Contact number is required").max(20),
  specialInstructions: z.string().trim().max(1000).optional().default(""),
  // NOTE: no price / total fields are accepted from the client on purpose
});

const startOfTomorrow = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + 1);
  return d;
};

// ---------------- CUSTOMER ----------------
router.post(
  "/",
  verifyJWT,
  requireRole("customer"),
  validate(createSchema),
  asyncHandler(async (req, res) => {
    const b = req.body;
    const _id = toObjectId(b.packageId);
    if (!_id) throw new HttpError(400, "Invalid package");
    const pkg = await col("packages").findOne({ _id, isActive: true, isDeleted: { $ne: true } });
    if (!pkg) throw new HttpError(404, "This package is not available");

    const eventDate = new Date(b.eventDate);
    if (eventDate < startOfTomorrow()) {
      throw new HttpError(400, "Event date must be at least one day in the future");
    }
    if (b.guestCount < pkg.minGuests) {
      throw new HttpError(400, `This package requires at least ${pkg.minGuests} guests`);
    }

    // price is ALWAYS read from the database and the total is computed here
    const pricePerPerson = pkg.pricePerPerson;
    const totalAmount = Math.round(pricePerPerson * b.guestCount * 100) / 100;

    const doc = {
      packageId: String(pkg._id),
      packageSnapshot: {
        name: pkg.name,
        image: pkg.image,
        category: pkg.category,
        shortDescription: pkg.shortDescription,
        menuItems: pkg.menuItems,
        minGuests: pkg.minGuests,
      },
      managerId: pkg.managerId,
      managerName: pkg.managerName,
      customerId: req.user.id,
      customerName: req.user.name,
      customerEmail: req.user.email,
      contactPhone: b.contactPhone,
      eventType: b.eventType,
      eventDate,
      location: b.location,
      guestCount: b.guestCount,
      specialInstructions: b.specialInstructions,
      pricePerPerson,
      totalAmount,
      status: S.PENDING,
      paymentStatus: P.PENDING,
      statusHistory: [{ status: S.PENDING, at: new Date() }],
      createdAt: new Date(),
    };
    const r = await col("bookings").insertOne(doc);

    await notify(pkg.managerId, {
      title: "New booking request",
      message: `${req.user.name} requested "${pkg.name}" for ${b.guestCount} guests.`,
      link: "/dashboard/manager/bookings",
    });
    res.status(201).json({ ...doc, _id: r.insertedId });
  })
);

router.get(
  "/my",
  verifyJWT,
  requireRole("customer"),
  asyncHandler(async (req, res) => {
    const items = await col("bookings")
      .find({ customerId: req.user.id })
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ items });
  })
);

router.patch(
  "/:id/cancel",
  verifyJWT,
  requireRole("customer"),
  asyncHandler(async (req, res) => {
    const _id = toObjectId(req.params.id);
    if (!_id) throw new HttpError(400, "Invalid booking id");
    // atomic: only the owner can cancel, and only while Pending
    const r = await col("bookings").findOneAndUpdate(
      { _id, customerId: req.user.id, status: S.PENDING },
      {
        $set: { status: S.CANCELLED },
        $push: { statusHistory: { status: S.CANCELLED, at: new Date() } },
      },
      { returnDocument: "after" }
    );
    if (!r) throw new HttpError(400, "Only your own pending bookings can be cancelled");
    await notify(r.managerId, {
      title: "Booking cancelled",
      message: `${req.user.name} cancelled the request for "${r.packageSnapshot.name}".`,
      link: "/dashboard/manager/bookings",
    });
    res.json({ message: "Booking cancelled" });
  })
);

// ---------------- MANAGER ----------------
router.get(
  "/manager/requests",
  verifyJWT,
  requireRole("manager"),
  asyncHandler(async (req, res) => {
    const filter = { managerId: req.user.id };
    if (req.query.status) filter.status = String(req.query.status);
    const items = await col("bookings").find(filter).sort({ createdAt: -1 }).toArray();
    res.json({ items });
  })
);

router.get(
  "/manager/events",
  verifyJWT,
  requireRole("manager"),
  asyncHandler(async (req, res) => {
    const items = await col("bookings")
      .find({ managerId: req.user.id, status: { $in: EVENT_FLOW } })
      .sort({ eventDate: 1 })
      .toArray();
    res.json({ items });
  })
);

router.patch(
  "/:id/decision",
  verifyJWT,
  requireRole("manager"),
  validate(z.object({ decision: z.enum(["accept", "reject"]) })),
  asyncHandler(async (req, res) => {
    const _id = toObjectId(req.params.id);
    if (!_id) throw new HttpError(400, "Invalid booking id");
    const next = req.body.decision === "accept" ? S.CONFIRMED : S.REJECTED;
    const r = await col("bookings").findOneAndUpdate(
      { _id, managerId: req.user.id, status: S.PENDING },
      { $set: { status: next }, $push: { statusHistory: { status: next, at: new Date() } } },
      { returnDocument: "after" }
    );
    if (!r) throw new HttpError(400, "Only your own pending requests can be accepted or rejected");
    await notify(r.customerId, {
      title: `Booking ${next.toLowerCase()}`,
      message: `Your request for "${r.packageSnapshot.name}" was ${next.toLowerCase()}.`,
      link: `/dashboard/customer/bookings/${r._id}`,
    });
    res.json({ message: `Booking ${next.toLowerCase()}` });
  })
);

router.patch(
  "/:id/progress",
  verifyJWT,
  requireRole("manager"),
  validate(z.object({ status: z.enum(["Preparation", "In Progress", "Completed"]) })),
  asyncHandler(async (req, res) => {
    const _id = toObjectId(req.params.id);
    if (!_id) throw new HttpError(400, "Invalid booking id");
    const booking = await col("bookings").findOne({ _id, managerId: req.user.id });
    if (!booking) throw new HttpError(404, "Booking not found");

    // only one step forward at a time: Confirmed -> Preparation -> In Progress -> Completed
    const currentIdx = EVENT_FLOW.indexOf(booking.status);
    const nextIdx = EVENT_FLOW.indexOf(req.body.status);
    if (currentIdx === -1 || nextIdx !== currentIdx + 1) {
      throw new HttpError(
        400,
        `Invalid transition from "${booking.status}" to "${req.body.status}"`
      );
    }
    const r = await col("bookings").findOneAndUpdate(
      { _id, managerId: req.user.id, status: booking.status },
      {
        $set: { status: req.body.status },
        $push: { statusHistory: { status: req.body.status, at: new Date() } },
      },
      { returnDocument: "after" }
    );
    if (!r) throw new HttpError(409, "Booking changed, please refresh");
    await notify(r.customerId, {
      title: req.body.status === "Completed" ? "Event completed — payment is now open" : "Event update",
      message:
        req.body.status === "Completed"
          ? `"${r.packageSnapshot.name}" has been delivered. You can now pay ৳${r.totalAmount.toLocaleString()}.`
          : `Your event is now: ${req.body.status}.`,
      link: `/dashboard/customer/bookings/${r._id}`,
    });
    res.json({ message: `Event marked as ${req.body.status}` });
  })
);

// ---------------- ADMIN ----------------
router.get(
  "/admin/all",
  verifyJWT,
  requireRole("admin"),
  asyncHandler(async (req, res) => {
    const { search, managerId, status, paymentStatus, from, to } = req.query;
    const filter = {};
    if (search) filter.customerName = { $regex: escapeRegex(String(search)), $options: "i" };
    if (managerId) filter.managerId = String(managerId);
    if (status) filter.status = String(status);
    if (paymentStatus) filter.paymentStatus = String(paymentStatus);
    if (from || to) {
      filter.eventDate = {};
      if (from) filter.eventDate.$gte = new Date(String(from));
      if (to) filter.eventDate.$lte = new Date(String(to));
    }
    const items = await col("bookings").find(filter).sort({ createdAt: -1 }).limit(500).toArray();
    res.json({ items });
  })
);

router.patch(
  "/:id/flag",
  verifyJWT,
  requireRole("admin"),
  validate(z.object({ flagged: z.boolean(), note: z.string().trim().max(300).optional() })),
  asyncHandler(async (req, res) => {
    const _id = toObjectId(req.params.id);
    if (!_id) throw new HttpError(400, "Invalid booking id");
    await col("bookings").updateOne(
      { _id },
      { $set: { flagged: req.body.flagged, flagNote: req.body.note || "" } }
    );
    res.json({ message: req.body.flagged ? "Booking flagged" : "Flag removed" });
  })
);

router.patch(
  "/:id/admin-cancel",
  verifyJWT,
  requireRole("admin"),
  asyncHandler(async (req, res) => {
    const _id = toObjectId(req.params.id);
    if (!_id) throw new HttpError(400, "Invalid booking id");
    const r = await col("bookings").findOneAndUpdate(
      { _id, status: { $in: [S.PENDING, S.CONFIRMED] }, paymentStatus: { $ne: P.PAID } },
      { $set: { status: S.CANCELLED }, $push: { statusHistory: { status: S.CANCELLED, at: new Date() } } },
      { returnDocument: "after" }
    );
    if (!r) throw new HttpError(400, "Only pending/confirmed unpaid bookings can be cancelled by admin");
    await notify(r.customerId, { title: "Booking cancelled by admin", message: `"${r.packageSnapshot.name}" was cancelled by the platform.`, link: `/dashboard/customer/bookings/${r._id}` });
    res.json({ message: "Booking cancelled" });
  })
);

// ---------------- SHARED: single booking (owner, its manager, or admin) ----------------
router.get(
  "/:id",
  verifyJWT,
  asyncHandler(async (req, res) => {
    const _id = toObjectId(req.params.id);
    if (!_id) throw new HttpError(400, "Invalid booking id");
    const b = await col("bookings").findOne({ _id });
    if (!b) throw new HttpError(404, "Booking not found");
    const allowed =
      req.user.role === "admin" ||
      (req.user.role === "customer" && b.customerId === req.user.id) ||
      (req.user.role === "manager" && b.managerId === req.user.id);
    if (!allowed) throw new HttpError(403, "You cannot access this booking");

    const transaction = await col("transactions").findOne(
      { bookingId: String(b._id), status: { $in: ["Paid", "Pending", "Failed", "Refunded"] } },
      { sort: { createdAt: -1 } }
    );
    const review = await col("reviews").findOne({ bookingId: String(b._id) });
    res.json({ ...b, transaction, review });
  })
);

export default router;
