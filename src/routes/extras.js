import { Router } from "express";
import { z } from "zod";
import { col } from "../config/db.js";
import { verifyJWT, requireRole } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { asyncHandler, HttpError, toObjectId } from "../utils/helpers.js";

// ---------------- Reviews ----------------
export const reviews = Router();

reviews.get(
  "/",
  asyncHandler(async (req, res) => {
    const limit = Math.min(parseInt(req.query.limit) || 6, 30);
    const items = await col("reviews").find().sort({ createdAt: -1 }).limit(limit).toArray();
    res.json({ items });
  })
);

reviews.post(
  "/",
  verifyJWT,
  requireRole("customer"),
  validate(
    z.object({
      bookingId: z.string().min(1),
      rating: z.coerce.number().int().min(1, "Choose a rating").max(5),
      comment: z.string().trim().min(10, "Please write at least 10 characters").max(600),
    })
  ),
  asyncHandler(async (req, res) => {
    const _id = toObjectId(req.body.bookingId);
    if (!_id) throw new HttpError(400, "Invalid booking id");
    const booking = await col("bookings").findOne({ _id, customerId: req.user.id });
    if (!booking) throw new HttpError(404, "Booking not found");
    if (booking.status !== "Completed") throw new HttpError(400, "You can review only completed events");
    if (await col("reviews").findOne({ bookingId: String(_id) })) {
      throw new HttpError(409, "You have already reviewed this booking");
    }
    const doc = {
      bookingId: String(_id),
      packageId: booking.packageId,
      packageName: booking.packageSnapshot.name,
      managerId: booking.managerId,
      customerId: req.user.id,
      customerName: req.user.name,
      customerImage: req.user.image || "",
      rating: req.body.rating,
      comment: req.body.comment,
      createdAt: new Date(),
    };
    await col("reviews").insertOne(doc);
    res.status(201).json({ message: "Thanks for your review!" });
  })
);

// ---------------- Notifications ----------------
export const notifications = Router();
notifications.use(verifyJWT);

notifications.get(
  "/",
  asyncHandler(async (req, res) => {
    const items = await col("notifications").find({ userId: req.user.id }).sort({ createdAt: -1 }).limit(30).toArray();
    res.json({ items, unread: items.filter((n) => !n.read).length });
  })
);

notifications.patch(
  "/read-all",
  asyncHandler(async (req, res) => {
    await col("notifications").updateMany({ userId: req.user.id, read: false }, { $set: { read: true } });
    res.json({ message: "All notifications marked as read" });
  })
);

// ---------------- Public stats + contact ----------------
export const publicRoutes = Router();

publicRoutes.get(
  "/stats",
  asyncHandler(async (_req, res) => {
    const [packages, managers, events] = await Promise.all([
      col("packages").countDocuments({ isActive: true, isDeleted: { $ne: true } }),
      col("user").countDocuments({ role: "manager", isActive: { $ne: false } }),
      col("bookings").countDocuments({ status: "Completed" }),
    ]);
    res.json({ packages, managers, events });
  })
);

publicRoutes.post(
  "/contact",
  validate(
    z.object({
      name: z.string().trim().min(2, "Name is required").max(80),
      email: z.string().trim().email("Enter a valid email"),
      message: z.string().trim().min(10, "Message must be at least 10 characters").max(1500),
    })
  ),
  asyncHandler(async (req, res) => {
    await col("contacts").insertOne({ ...req.body, createdAt: new Date() });
    res.status(201).json({ message: "Message received. We will get back to you soon." });
  })
);
