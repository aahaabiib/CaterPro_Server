import { Router } from "express";
import { z } from "zod";
import { col } from "../config/db.js";
import { verifyJWT, requireRole } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { asyncHandler, HttpError, toObjectId } from "../utils/helpers.js";

const router = Router();

const schema = z.object({
  name: z.string().trim().min(2, "Category name is required").max(60),
  description: z.string().trim().min(5, "Description is required").max(300),
  image: z.string().trim().url("A valid image URL is required"),
});

router.get(
  "/",
  asyncHandler(async (_req, res) => {
    const items = await col("categories").find().sort({ name: 1 }).toArray();
    res.json({ items });
  })
);

router.post(
  "/",
  verifyJWT,
  requireRole("admin"),
  validate(schema),
  asyncHandler(async (req, res) => {
    try {
      const doc = { ...req.body, createdAt: new Date() };
      const r = await col("categories").insertOne(doc);
      res.status(201).json({ ...doc, _id: r.insertedId });
    } catch (e) {
      if (e.code === 11000) throw new HttpError(409, "A category with this name already exists");
      throw e;
    }
  })
);

router.put(
  "/:id",
  verifyJWT,
  requireRole("admin"),
  validate(schema),
  asyncHandler(async (req, res) => {
    const _id = toObjectId(req.params.id);
    if (!_id) throw new HttpError(400, "Invalid category id");
    const existing = await col("categories").findOne({ _id });
    if (!existing) throw new HttpError(404, "Category not found");
    try {
      await col("categories").updateOne({ _id }, { $set: { ...req.body, updatedAt: new Date() } });
    } catch (e) {
      if (e.code === 11000) throw new HttpError(409, "A category with this name already exists");
      throw e;
    }
    // keep packages' denormalised category name in sync
    if (existing.name !== req.body.name) {
      await col("packages").updateMany({ category: existing.name }, { $set: { category: req.body.name } });
    }
    res.json({ message: "Category updated" });
  })
);

router.delete(
  "/:id",
  verifyJWT,
  requireRole("admin"),
  asyncHandler(async (req, res) => {
    const _id = toObjectId(req.params.id);
    if (!_id) throw new HttpError(400, "Invalid category id");
    const existing = await col("categories").findOne({ _id });
    if (!existing) throw new HttpError(404, "Category not found");
    const inUse = await col("packages").countDocuments({ category: existing.name, isDeleted: { $ne: true } });
    if (inUse > 0) {
      throw new HttpError(409, `Cannot delete: ${inUse} package(s) still use this category`);
    }
    await col("categories").deleteOne({ _id });
    res.json({ message: "Category deleted" });
  })
);

export default router;
