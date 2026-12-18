import { Router } from "express";
import { col } from "../config/db.js";
import { verifyJWT, requireRole } from "../middleware/auth.js";
import { asyncHandler } from "../utils/helpers.js";

const router = Router();

const monthlyRevenuePipeline = (match = {}) => [
  { $match: { status: "Paid", ...match } },
  {
    $group: {
      _id: { y: { $year: "$paidAt" }, m: { $month: "$paidAt" } },
      revenue: { $sum: "$amount" },
      transactions: { $sum: 1 },
    },
  },
  { $sort: { "_id.y": 1, "_id.m": 1 } },
  {
    $project: {
      _id: 0,
      month: {
        $concat: [
          { $toString: "$_id.y" },
          "-",
          { $cond: [{ $lt: ["$_id.m", 10] }, { $concat: ["0", { $toString: "$_id.m" }] }, { $toString: "$_id.m" }] },
        ],
      },
      revenue: 1,
      transactions: 1,
    },
  },
];

const statusDistributionPipeline = (match = {}) => [
  { $match: match },
  { $group: { _id: "$status", count: { $sum: 1 } } },
  { $project: { _id: 0, status: "$_id", count: 1 } },
  { $sort: { count: -1 } },
];

const popularPackagesPipeline = (match = {}, limit = 5) => [
  { $match: match },
  {
    $group: {
      _id: "$packageId",
      name: { $first: "$packageSnapshot.name" },
      image: { $first: "$packageSnapshot.image" },
      bookings: { $sum: 1 },
      guests: { $sum: "$guestCount" },
    },
  },
  { $sort: { bookings: -1 } },
  { $limit: limit },
  { $project: { _id: 0, packageId: "$_id", name: 1, image: 1, bookings: 1, guests: 1 } },
];

// ---------------- MANAGER ----------------
router.get(
  "/manager",
  verifyJWT,
  requireRole("manager"),
  asyncHandler(async (req, res) => {
    const managerId = req.user.id;
    const [totalPackages, bookingFacet, revenueAgg, monthlyRevenue, awaitingList] = await Promise.all([
      col("packages").countDocuments({ managerId, isDeleted: { $ne: true } }),
      col("bookings")
        .aggregate([
          { $match: { managerId } },
          {
            $facet: {
              total: [{ $count: "n" }],
              confirmed: [{ $match: { status: { $in: ["Confirmed", "Preparation", "In Progress"] } } }, { $count: "n" }],
              completed: [{ $match: { status: "Completed" } }, { $count: "n" }],
              awaitingPayment: [
                { $match: { status: "Completed", paymentStatus: { $ne: "Paid" } } },
                { $group: { _id: null, n: { $sum: 1 }, amount: { $sum: "$totalAmount" } } },
              ],
              statusDistribution: [
                { $group: { _id: "$status", count: { $sum: 1 } } },
                { $project: { _id: 0, status: "$_id", count: 1 } },
              ],
              popular: [
                { $group: { _id: "$packageId", name: { $first: "$packageSnapshot.name" }, bookings: { $sum: 1 } } },
                { $sort: { bookings: -1 } },
                { $limit: 5 },
                { $project: { _id: 0, packageId: "$_id", name: 1, bookings: 1 } },
              ],
            },
          },
        ])
        .toArray(),
      col("transactions")
        .aggregate([
          { $match: { managerId, status: "Paid" } },
          { $group: { _id: null, revenue: { $sum: "$amount" }, transactions: { $sum: 1 } } },
        ])
        .toArray(),
      col("transactions").aggregate(monthlyRevenuePipeline({ managerId })).toArray(),
      col("bookings")
        .find({ managerId, status: "Completed", paymentStatus: { $ne: "Paid" } })
        .sort({ eventDate: -1 })
        .limit(5)
        .toArray(),
    ]);

    const f = bookingFacet[0];
    res.json({
      totalPackages,
      totalBookings: f.total[0]?.n || 0,
      confirmedBookings: f.confirmed[0]?.n || 0,
      completedEvents: f.completed[0]?.n || 0,
      awaitingPayment: { count: f.awaitingPayment[0]?.n || 0, amount: f.awaitingPayment[0]?.amount || 0 },
      totalRevenue: revenueAgg[0]?.revenue || 0,
      successfulTransactions: revenueAgg[0]?.transactions || 0,
      statusDistribution: f.statusDistribution,
      popularPackages: f.popular,
      monthlyRevenue,
      awaitingList,
    });
  })
);

// ---------------- CUSTOMER ----------------
router.get(
  "/customer",
  verifyJWT,
  requireRole("customer"),
  asyncHandler(async (req, res) => {
    const customerId = req.user.id;
    const [facet, paid, recent] = await Promise.all([
      col("bookings")
        .aggregate([
          { $match: { customerId } },
          {
            $facet: {
              total: [{ $count: "n" }],
              pending: [{ $match: { status: "Pending" } }, { $count: "n" }],
              confirmed: [{ $match: { status: { $in: ["Confirmed", "Preparation", "In Progress"] } } }, { $count: "n" }],
              completed: [{ $match: { status: "Completed" } }, { $count: "n" }],
              statusDistribution: [
                { $group: { _id: "$status", count: { $sum: 1 } } },
                { $project: { _id: 0, status: "$_id", count: 1 } },
              ],
            },
          },
        ])
        .toArray(),
      col("transactions")
        .aggregate([{ $match: { customerId, status: "Paid" } }, { $group: { _id: null, total: { $sum: "$amount" } } }])
        .toArray(),
      col("bookings").find({ customerId }).sort({ createdAt: -1 }).limit(5).toArray(),
    ]);
    const f = facet[0];
    res.json({
      totalBookings: f.total[0]?.n || 0,
      pendingRequests: f.pending[0]?.n || 0,
      confirmedBookings: f.confirmed[0]?.n || 0,
      completedEvents: f.completed[0]?.n || 0,
      totalPaid: paid[0]?.total || 0,
      statusDistribution: f.statusDistribution,
      recentBookings: recent,
    });
  })
);

// ---------------- ADMIN ----------------
router.get(
  "/admin",
  verifyJWT,
  requireRole("admin"),
  asyncHandler(async (_req, res) => {
    const [customers, managers, packages, bookingFacet, revenue, monthlyRevenue, perManager, awaiting] =
      await Promise.all([
        col("user").countDocuments({ role: "customer" }),
        col("user").countDocuments({ role: "manager" }),
        col("packages").countDocuments({ isDeleted: { $ne: true } }),
        col("bookings")
          .aggregate([
            {
              $facet: {
                total: [{ $count: "n" }],
                completed: [{ $match: { status: "Completed" } }, { $count: "n" }],
                statusDistribution: statusDistributionPipeline().slice(1),
                popular: popularPackagesPipeline({}).slice(1),
              },
            },
          ])
          .toArray(),
        col("transactions")
          .aggregate([{ $match: { status: "Paid" } }, { $group: { _id: null, total: { $sum: "$amount" } } }])
          .toArray(),
        col("transactions").aggregate(monthlyRevenuePipeline()).toArray(),
        col("bookings")
          .aggregate([
            {
              $group: {
                _id: "$managerId",
                managerName: { $first: "$managerName" },
                totalBookings: { $sum: 1 },
                completed: { $sum: { $cond: [{ $eq: ["$status", "Completed"] }, 1, 0] } },
              },
            },
            { $sort: { totalBookings: -1 } },
            { $limit: 10 },
            { $project: { _id: 0, managerId: "$_id", managerName: 1, totalBookings: 1, completed: 1 } },
          ])
          .toArray(),
        col("bookings")
          .aggregate([
            { $match: { status: "Completed", paymentStatus: { $ne: "Paid" } } },
            { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: "$totalAmount" } } },
          ])
          .toArray(),
      ]);

    const f = bookingFacet[0];
    res.json({
      totalCustomers: customers,
      totalManagers: managers,
      totalPackages: packages,
      totalBookings: f.total[0]?.n || 0,
      completedEvents: f.completed[0]?.n || 0,
      totalRevenue: revenue[0]?.total || 0,
      statusDistribution: f.statusDistribution,
      popularPackages: f.popular,
      monthlyRevenue,
      bookingsPerManager: perManager,
      awaitingPayment: { count: awaiting[0]?.count || 0, amount: awaiting[0]?.amount || 0 },
    });
  })
);

export default router;
