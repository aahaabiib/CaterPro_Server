import { col } from "../config/db.js";

export async function notify(userId, { title, message, link = "" }) {
  try {
    await col("notifications").insertOne({
      userId: String(userId),
      title,
      message,
      link,
      read: false,
      createdAt: new Date(),
    });
  } catch (e) {
    console.error("notify failed", e.message);
  }
}
