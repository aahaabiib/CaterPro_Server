import { Router } from "express";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { z } from "zod";
import { col } from "../config/db.js";
import { validate } from "../middleware/validate.js";
import { asyncHandler, HttpError } from "../utils/helpers.js";

const router = Router();

const schema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().trim().min(1).max(1500),
      })
    )
    .min(1)
    .max(20),
});

const PLATFORM_FAQ = `
CaterPro platform facts (always true):
- Customers browse fixed-price catering packages (price is per person) and submit a booking request with event date, location, guest count and special instructions.
- The total is calculated automatically: price per person x number of guests. There is NO negotiation, NO quotation exchange, NO advance or partial payment.
- A catering manager accepts or rejects the request. Accepted bookings become "Confirmed" and need no payment yet.
- The manager updates progress: Confirmed -> Preparation -> In Progress -> Completed.
- Only AFTER the manager marks the event "Completed" can the customer pay the full amount once, online by card (Stripe). Then the payment shows as "Paid" after server-side verification.
- Customers may cancel a booking only while it is still "Pending".
- After a completed event, customers can leave a review.
- Guest count must be at least the package's minimum guest requirement. Event date must be in the future.
`;

// pull a small, relevant slice of real packages so the model never invents data
async function relevantPackages(text) {
  const nums = (text.match(/\d[\d,]*/g) || []).map((n) => Number(n.replace(/,/g, ""))).filter(Boolean);
  const budget = nums.find((n) => n >= 3000);
  const guests = nums.find((n) => n >= 5 && n < 3000);

  const cats = await col("categories").find().toArray();
  const lower = text.toLowerCase();
  const catMatch = cats.find((c) => {
    const key = c.name.toLowerCase().replace(/catering|event|party/g, "").trim();
    return key && lower.includes(key);
  });

  const filter = { isActive: true, isDeleted: { $ne: true } };
  if (catMatch) filter.category = catMatch.name;
  if (guests) filter.minGuests = { $lte: guests };
  if (budget && guests) filter.pricePerPerson = { $lte: Math.ceil(budget / guests) };

  let pkgs = await col("packages").find(filter).sort({ pricePerPerson: 1 }).limit(8).toArray();
  if (!pkgs.length) pkgs = await col("packages").find({ isActive: true, isDeleted: { $ne: true } }).sort({ pricePerPerson: 1 }).limit(8).toArray();

  return {
    categories: cats.map((c) => c.name),
    packages: pkgs.map((p) => ({
      id: String(p._id),
      name: p.name,
      category: p.category,
      pricePerPerson: p.pricePerPerson,
      minGuests: p.minGuests,
      business: p.managerName,
      summary: p.shortDescription,
      menu: p.menuItems.map((m) => `${m.name} (${m.category})`),
      link: `/packages/${p._id}`,
    })),
    budget,
    guests,
  };
}

router.post(
  "/chat",
  validate(schema),
  asyncHandler(async (req, res) => {
    if (!process.env.GEMINI_API_KEY) throw new HttpError(503, "The assistant is not configured yet");
    const { messages } = req.body;
    const last = messages[messages.length - 1];
    if (last.role !== "user") throw new HttpError(400, "Last message must be from the user");

    const context = await relevantPackages(messages.filter((m) => m.role === "user").map((m) => m.content).join(" "));

    const system = `You are "CaterPro Assistant", a friendly, concise assistant for CaterPro, an online catering marketplace in Bangladesh. Currency is BDT (৳).

STRICT RULES:
1. Recommend ONLY packages that appear in the PACKAGE DATA below. Never invent packages, prices, menu items, availability or discounts.
2. Quote prices exactly as given. Total estimate = pricePerPerson x guests; show the arithmetic. Check it against the customer's budget and the package's minGuests.
3. If nothing fits the budget, say so honestly and show the closest options or suggest adjusting guests/budget.
4. When recommending, mention the package name, category, price per person, minimum guests, a few menu highlights and give its link as a path like /packages/<id>.
5. You may suggest menu combinations, but only from items that exist in a package's menu.
6. For booking/payment questions use only the PLATFORM FACTS. If you do not know something, say so and suggest the Contact page.
7. Do not discuss unrelated topics. Keep answers short (under 180 words), use short lists when helpful.

${PLATFORM_FAQ}

CATEGORIES: ${context.categories.join(", ") || "none yet"}
PACKAGE DATA (live from database, JSON):
${JSON.stringify(context.packages)}`;

    try {
      const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
      const model = genAI.getGenerativeModel({
        model: process.env.GEMINI_MODEL || "gemini-2.0-flash",
        systemInstruction: system,
        generationConfig: { temperature: 0.4, maxOutputTokens: 600 },
      });

      const history = messages.slice(0, -1).map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      }));
      // Gemini history must start with a user turn
      while (history.length && history[0].role !== "user") history.shift();

      const chat = model.startChat({ history });
      const result = await chat.sendMessage(last.content);
      const reply = result.response.text();
      res.json({ reply, suggested: context.packages.slice(0, 3).map((p) => p.id) });
    } catch (e) {
      console.error("Gemini error:", e.message);
      throw new HttpError(502, "The assistant is busy right now. Please try again in a moment.");
    }
  })
);

export default router;
