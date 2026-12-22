import wishlist from "./wishlist.js";
import upload from "./upload.js";
import { Router } from "express";
import categories from "./categories.js";
import packages from "./packages.js";
import bookings from "./bookings.js";
import payments from "./payments.js";
import analytics from "./analytics.js";
import users from "./users.js";
import ai from "./ai.js";
import { reviews, notifications, publicRoutes } from "./extras.js";

const router = Router();

router.get("/health", (_req, res) => res.json({ ok: true, time: new Date().toISOString() }));
router.use("/public", publicRoutes);
router.use("/categories", categories);
router.use("/packages", packages);
router.use("/bookings", bookings);
router.use("/payments", payments);
router.use("/analytics", analytics);
router.use("/users", users);
router.use("/reviews", reviews);
router.use("/notifications", notifications);
router.use("/ai", ai);
router.use("/wishlist",wishlist);
router.use("/upload", upload);

export default router;
