import { Router } from "express";
import { z } from "zod";
import { col } from "../config/db.js";
import { verifyJWT, requireRole } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { asyncHandler, HttpError, toObjectId, escapeRegex } from "../utils/helpers.js";

const router = Router();
router.use(verifyJWT);

const publicUser = (u) => ({
  _id: u._id,
  name: u.name,
  email: u.email,
  image: u.image || "",
  role: u.role || "customer",
  isActive: u.isActive !== false,
  createdAt: u.createdAt,
});

// ---------- current user ----------
router.get(
  "/me",
  asyncHandler(async (req, res) => {
    const profile = await col("profiles").findOne({ userId: req.user.id });
    res.json({ ...req.user, profile: profile || {} });
  })
);

const profileSchema = z.object({
  phone: z.string().trim().max(20).optional(),
  address: z.string().trim().max(200).optional(),
  // manager business fields
  businessName: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().max(600).optional(),
  businessImage: z.string().trim().url().optional().or(z.literal("")),
});

router.put(
  "/me/profile",
  validate(profileSchema),
  asyncHandler(async (req, res) => {
    const set = { ...req.body, updatedAt: new Date() };
    // only managers may store business fields
    if (req.user.role !== "manager") {
      delete set.businessName;
      delete set.description;
      delete set.businessImage;
    }
    await col("profiles").updateOne(
      { userId: req.user.id },
      { $set: set, $setOnInsert: { userId: req.user.id, createdAt: new Date() } },
      { upsert: true }
    );
    // keep denormalised business name on the manager's packages up to date
    if (req.user.role === "manager" && set.businessName) {
      await col("packages").updateMany({ managerId: req.user.id }, { $set: { managerName: set.businessName } });
    }
    res.json({ message: "Profile updated" });
  })
);

// ---------- admin: customers ----------
router.get(
  "/admin/customers",
  requireRole("admin"),
  asyncHandler(async (req, res) => {
    const filter = { $or: [{ role: "customer" }, { role: { $exists: false } }] };
    if (req.query.search) {
      const rx = { $regex: escapeRegex(String(req.query.search)), $options: "i" };
      filter.$and = [{ $or: [{ name: rx }, { email: rx }] }];
    }
    const users = await col("user").find(filter).sort({ createdAt: -1 }).limit(300).toArray();
    res.json({ items: users.map(publicUser) });
  })
);

router.patch(
  "/admin/:id/role",
  requireRole("admin"),
  validate(z.object({ role: z.enum(["customer", "manager", "admin"]) })),
  asyncHandler(async (req, res) => {
    const _id = toObjectId(req.params.id);
    if (!_id) throw new HttpError(400, "Invalid user id");
    if (String(_id) === req.user.id) throw new HttpError(400, "You cannot change your own role");
    const r = await col("user").updateOne({ _id }, { $set: { role: req.body.role } });
    if (!r.matchedCount) throw new HttpError(404, "User not found");
    res.json({ message: `Role changed to ${req.body.role}` });
  })
);

// ---------- admin: managers ----------
router.get(
  "/admin/managers",
  requireRole("admin"),
  asyncHandler(async (req, res) => {
    const filter = { role: "manager" };
    if (req.query.search) {
      const rx = { $regex: escapeRegex(String(req.query.search)), $options: "i" };
      filter.$or = [{ name: rx }, { email: rx }];
    }
    const users = await col("user").find(filter).sort({ createdAt: -1 }).toArray();
    const ids = users.map((u) => String(u._id));
    const [pkgCounts, bookingCounts, profiles] = await Promise.all([
      col("packages").aggregate([{ $match: { managerId: { $in: ids }, isDeleted: { $ne: true } } }, { $group: { _id: "$managerId", n: { $sum: 1 } } }]).toArray(),
      col("bookings").aggregate([{ $match: { managerId: { $in: ids } } }, { $group: { _id: "$managerId", n: { $sum: 1 } } }]).toArray(),
      col("profiles").find({ userId: { $in: ids } }).toArray(),
    ]);
    const pc = Object.fromEntries(pkgCounts.map((x) => [x._id, x.n]));
    const bc = Object.fromEntries(bookingCounts.map((x) => [x._id, x.n]));
    const pr = Object.fromEntries(profiles.map((x) => [x.userId, x]));
    res.json({
      items: users.map((u) => ({
        ...publicUser(u),
        packages: pc[String(u._id)] || 0,
        bookings: bc[String(u._id)] || 0,
        businessName: pr[String(u._id)]?.businessName || "",
        phone: pr[String(u._id)]?.phone || "",
      })),
    });
  })
);

// authorise an existing registered user as a manager (by email)
router.post(
  "/admin/managers",
  requireRole("admin"),
  validate(z.object({ email: z.string().trim().toLowerCase().email("Enter a valid email"), businessName: z.string().trim().min(2).max(80).optional() })),
  asyncHandler(async (req, res) => {
    const user = await col("user").findOne({ email: req.body.email });
    if (!user) throw new HttpError(404, "No registered user with this email. Ask them to register first.");
    if (user.role === "admin") throw new HttpError(400, "This user is an admin");
    await col("user").updateOne({ _id: user._id }, { $set: { role: "manager", isActive: true } });
    if (req.body.businessName) {
      await col("profiles").updateOne(
        { userId: String(user._id) },
        { $set: { businessName: req.body.businessName }, $setOnInsert: { userId: String(user._id), createdAt: new Date() } },
        { upsert: true }
      );
    }
    res.status(201).json({ message: `${user.name} is now a catering manager` });
  })
);

router.patch(
  "/admin/:id/active",
  requireRole("admin"),
  validate(z.object({ isActive: z.boolean() })),
  asyncHandler(async (req, res) => {
    const _id = toObjectId(req.params.id);
    if (!_id) throw new HttpError(400, "Invalid user id");
    if (String(_id) === req.user.id) throw new HttpError(400, "You cannot deactivate yourself");
    const r = await col("user").updateOne({ _id }, { $set: { isActive: req.body.isActive } });
    if (!r.matchedCount) throw new HttpError(404, "User not found");
    if (!req.body.isActive) {
      // hide a deactivated manager's packages from the marketplace and kill sessions
      await col("packages").updateMany({ managerId: String(_id) }, { $set: { isActive: false } });
      await col("session").deleteMany({ userId: String(_id) }).catch(() => {});
      await col("session").deleteMany({ userId: _id }).catch(() => {});
    }
    res.json({ message: req.body.isActive ? "Account activated" : "Account deactivated" });
  })
);

router.get(
  "/admin/:id",
  requireRole("admin"),
  asyncHandler(async (req, res) => {
    const _id = toObjectId(req.params.id);
    if (!_id) throw new HttpError(400, "Invalid user id");
    const user = await col("user").findOne({ _id });
    if (!user) throw new HttpError(404, "User not found");
    const id = String(_id);
    const [profile, packages, bookings] = await Promise.all([
      col("profiles").findOne({ userId: id }),
      col("packages").find({ managerId: id, isDeleted: { $ne: true } }, { projection: { menuItems: 0 } }).toArray(),
      col("bookings").find({ $or: [{ managerId: id }, { customerId: id }] }).sort({ createdAt: -1 }).limit(50).toArray(),
    ]);
    res.json({ user: publicUser(user), profile: profile || {}, packages, bookings });
  })
);

export default router;
