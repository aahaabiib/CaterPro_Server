// Usage: npm run make-admin -- you@example.com
// Register on the website first, then run this to promote that account to Admin.
import "dotenv/config";
import { MongoClient } from "mongodb";

const email = (process.argv[2] || "").toLowerCase().trim();
if (!email) {
  console.error("Usage: npm run make-admin -- <email>");
  process.exit(1);
}

const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
const db = client.db(process.env.DB_NAME || "caterpro");
const r = await db.collection("user").updateOne({ email }, { $set: { role: "admin", isActive: true } });
console.log(r.matchedCount ? `✅ ${email} is now an admin` : `❌ No user found with email ${email}. Register first.`);
await client.close();
