import { Router } from "express";
import { col } from "../config/db.js";
import { verifyJWT, requireRole } from "../middleware/auth.js";
import { asyncHandler, HttpError, toObjectId } from "../utils/helpers.js";

const router = Router();
router.use(verifyJWT, requireRole("customer"));
const visible = { isActive: true, isDeleted: { $ne: true } };
router.get(
  "/",
  asyncHandler(async (req, res) => {
    const entries = await col("wishlist")
      .find({ customerId: req.user.id })
      .sort({ createdAt: -1 })
      .toArray();
    const packages = await col("packages")
      .find(
        { ...visible, _id: { $in: entries.map((e) => e.packageId) } },
        {
          projection: {
            image: 1,
            name: 1,
            shortDescription: 1,
            category: 1,
            minGuests: 1,
            pricePerPerson: 1,
          },
        },
      )
      .toArray();
    const map = new Map(packages.map((p) => [String(p._id), p]));
    res.json({
      items: entries.map(
        (e) =>
          map.get(String(e.packageId)) || {
            _id: e.packageId,
            unavailable: true,
          },
      ),
    });
  }),
);
router
  .route("/:id")
  .put(
    asyncHandler(async (req, res) => {
      const packageId = toObjectId(req.params.id),
        customerId = req.user.id;
      if (
        !packageId ||
        !(await col("packages").findOne({ _id: packageId, ...visible }))
      )
        throw new HttpError(404, "Package unavailable");
      await col("wishlist").updateOne(
        { _id: customerId + ":" + packageId },
        { $setOnInsert: { customerId, packageId, createdAt: new Date() } },
        { upsert: true },
      );
      res.json({ saved: true });
    }),
  )
  .delete(
    asyncHandler(async (req, res) => {
      await col("wishlist").deleteOne({
        _id: req.user.id + ":" + req.params.id,
        customerId: req.user.id,
      });
      res.json({ saved: false });
    }),
  );
export default router;
