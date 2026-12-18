import { Router } from "express";
import crypto from "node:crypto";
import { z } from "zod";
import { col } from "../config/db.js";
import { verifyJWT, requireRole, optionalAuth } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { asyncHandler, HttpError, toObjectId, escapeRegex } from "../utils/helpers.js";

const router = Router();

const menuItemSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(2, "Menu item name is required").max(80),
  description: z.string().trim().min(3, "Menu item description is required").max(200),
  category: z.enum(["Appetizer", "Main Course", "Side Dish", "Dessert", "Beverage"]),
  image: z.string().trim().url().optional().or(z.literal("")),
});

const packageSchema = z.object({
  name: z.string().trim().min(3, "Package name must be at least 3 characters").max(100),
  shortDescription: z.string().trim().min(10, "Short description is required").max(160),
  description: z.string().trim().min(30, "Description must be at least 30 characters").max(2000),
  category: z.string().trim().min(2, "Category is required"),
  image: z.string().trim().url("A valid cover image URL is required"),
  gallery: z.array(z.string().url()).max(6).optional().default([]),
  pricePerPerson: z.coerce.number().positive("Price must be greater than 0").max(100000),
  minGuests: z.coerce.number().int().min(1, "Minimum guests must be at least 1").max(10000),
  menuItems: z.array(menuItemSchema).min(1, "Add at least one menu item").max(60),
  additionalInfo: z.string().trim().max(1000).optional().default(""),
  isActive: z.boolean().optional().default(true),
});

const normalizeMenu = (items) =>
  items.map((i) => ({ ...i, id: i.id || crypto.randomUUID(), image: i.image || "" }));

// ---------- PUBLIC: search / filter / sort / paginate (all in MongoDB) ----------
router.get(
  "/",
  asyncHandler(async (req, res) => {
    const { search, category, minPrice, maxPrice, sort, featured } = req.query;
    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 9, 1), 50);

    const filter = { isActive: true, isDeleted: { $ne: true } };
    if (search) filter.name = { $regex: escapeRegex(String(search).trim()), $options: "i" };
    if (category) filter.category = String(category);
    if (featured === "true") filter.isFeatured = true;
    if (minPrice || maxPrice) {
      filter.pricePerPerson = {};
      if (minPrice !== undefined && minPrice !== "" && !isNaN(minPrice)) filter.pricePerPerson.$gte = Number(minPrice);
      if (maxPrice !== undefined && maxPrice !== "" && !isNaN(maxPrice)) filter.pricePerPerson.$lte = Number(maxPrice);
      if (!Object.keys(filter.pricePerPerson).length) delete filter.pricePerPerson;
    }

    const sortMap = {
      price_asc: { pricePerPerson: 1 },
      price_desc: { pricePerPerson: -1 },
    };
    const sortBy = sortMap[sort] || { createdAt: -1 };

    const [items, total] = await Promise.all([
      col("packages")
        .find(filter, { projection: { menuItems: 0, description: 0 } })
        .sort(sortBy)
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray(),
      col("packages").countDocuments(filter),
    ]);

    res.json({ items, total, page, limit, totalPages: Math.ceil(total / limit) });
  })
);

// ---------- MANAGER: own packages ----------
router.get(
  "/mine/list",
  verifyJWT,
  requireRole("manager"),
  asyncHandler(async (req, res) => {
    const items = await col("packages")
      .find({ managerId: req.user.id, isDeleted: { $ne: true } })
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ items });
  })
);

// ---------- ADMIN: all packages ----------
router.get(
  "/admin/all",
  verifyJWT,
  requireRole("admin"),
  asyncHandler(async (req, res) => {
    const { search, category, status } = req.query;
    const filter = { isDeleted: { $ne: true } };
    if (search) filter.name = { $regex: escapeRegex(String(search)), $options: "i" };
    if (category) filter.category = String(category);
    if (status === "active") filter.isActive = true;
    if (status === "hidden") filter.isActive = false;
    const items = await col("packages").find(filter).sort({ createdAt: -1 }).toArray();
    res.json({ items });
  })
);

router.get(
  "/:id",
  optionalAuth,
  asyncHandler(async (req, res) => {
    const _id = toObjectId(req.params.id);
    if (!_id) throw new HttpError(400, "Invalid package id");
    const pkg = await col("packages").findOne({ _id, isDeleted: { $ne: true } });
    if (!pkg) throw new HttpError(404, "Package not found");
    const privileged = req.user && (req.user.role === "admin" || req.user.id === pkg.managerId);
    if (!pkg.isActive && !privileged) throw new HttpError(404, "Package not found");

    const profile = await col("profiles").findOne({ userId: pkg.managerId });
    const reviews = await col("reviews")
      .find({ packageId: String(pkg._id) })
      .sort({ createdAt: -1 })
      .limit(10)
      .toArray();
    res.json({
      ...pkg,
      manager: {
        id: pkg.managerId,
        businessName: profile?.businessName || pkg.managerName,
        description: profile?.description || "",
        phone: profile?.phone || "",
        address: profile?.address || "",
        image: profile?.businessImage || "",
      },
      reviews,
    });
  })
);

router.post(
  "/",
  verifyJWT,
  requireRole("manager"),
  validate(packageSchema),
  asyncHandler(async (req, res) => {
    const cat = await col("categories").findOne({ name: req.body.category });
    if (!cat) throw new HttpError(400, "Selected category does not exist");
    const profile = await col("profiles").findOne({ userId: req.user.id });
    const doc = {
      ...req.body,
      menuItems: normalizeMenu(req.body.menuItems),
      managerId: req.user.id,
      managerName: profile?.businessName || req.user.name,
      isFeatured: false,
      isDeleted: false,
      createdAt: new Date(),
    };
    const r = await col("packages").insertOne(doc);
    res.status(201).json({ ...doc, _id: r.insertedId });
  })
);

async function loadEditable(req) {
  const _id = toObjectId(req.params.id);
  if (!_id) throw new HttpError(400, "Invalid package id");
  const pkg = await col("packages").findOne({ _id, isDeleted: { $ne: true } });
  if (!pkg) throw new HttpError(404, "Package not found");
  // managers can only touch their OWN packages; admins can touch any
  if (req.user.role !== "admin" && pkg.managerId !== req.user.id) {
    throw new HttpError(403, "You can only modify your own packages");
  }
  return pkg;
}

router.put(
  "/:id",
  verifyJWT,
  requireRole("manager", "admin"),
  validate(packageSchema),
  asyncHandler(async (req, res) => {
    const pkg = await loadEditable(req);
    const cat = await col("categories").findOne({ name: req.body.category });
    if (!cat) throw new HttpError(400, "Selected category does not exist");
    await col("packages").updateOne(
      { _id: pkg._id },
      { $set: { ...req.body, menuItems: normalizeMenu(req.body.menuItems), updatedAt: new Date() } }
    );
    res.json({ message: "Package updated" });
  })
);

// visibility + featured flags (admin controls featured; manager/admin control visibility)
router.patch(
  "/:id/visibility",
  verifyJWT,
  requireRole("manager", "admin"),
  validate(z.object({ isActive: z.boolean() })),
  asyncHandler(async (req, res) => {
    const pkg = await loadEditable(req);
    await col("packages").updateOne({ _id: pkg._id }, { $set: { isActive: req.body.isActive } });
    res.json({ message: req.body.isActive ? "Package is now visible" : "Package hidden" });
  })
);

router.patch(
  "/:id/featured",
  verifyJWT,
  requireRole("admin"),
  validate(z.object({ isFeatured: z.boolean() })),
  asyncHandler(async (req, res) => {
    const _id = toObjectId(req.params.id);
    if (!_id) throw new HttpError(400, "Invalid package id");
    await col("packages").updateOne({ _id }, { $set: { isFeatured: req.body.isFeatured } });
    res.json({ message: "Featured flag updated" });
  })
);

router.delete(
  "/:id",
  verifyJWT,
  requireRole("manager", "admin"),
  asyncHandler(async (req, res) => {
    const pkg = await loadEditable(req);
    const hasBookings = await col("bookings").countDocuments({ packageId: String(pkg._id) });
    if (hasBookings > 0) {
      // soft delete: historical bookings keep their own package snapshot
      await col("packages").updateOne(
        { _id: pkg._id },
        { $set: { isDeleted: true, isActive: false, deletedAt: new Date() } }
      );
      return res.json({ message: "Package removed (booking history preserved)" });
    }
    await col("packages").deleteOne({ _id: pkg._id });
    res.json({ message: "Package deleted" });
  })
);

export default router;
