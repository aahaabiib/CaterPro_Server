import { MongoClient } from "mongodb";

let client;
let db;

export async function connectDB() {
  if (db) return db;
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("MONGODB_URI is not set");
  client = new MongoClient(uri);
  await client.connect();
  db = client.db(process.env.DB_NAME || "caterpro");
  await ensureIndexes(db);
  return db;
}

export const getDB = () => {
  if (!db) throw new Error("Database not connected");
  return db;
};

export const col = (name) => getDB().collection(name);

async function ensureIndexes(database) {
  await Promise.all([
    database.collection("imageLimits").createIndex({expiresAt: 1}, {expireAfterSeconds: 0}),
    database.collection("packages").createIndex({ name: "text" }),
    database.collection("packages").createIndex({ managerId: 1 }),
    database.collection("packages").createIndex({ category: 1, pricePerPerson: 1 }),
    database.collection("bookings").createIndex({ customerId: 1 }),
    database.collection("bookings").createIndex({ managerId: 1, status: 1 }),
    database.collection("transactions").createIndex({ transactionId: 1 }, { unique: true }),
    // guarantees only ONE successful payment per booking, even under race conditions
    database
      .collection("transactions")
      .createIndex(
        { bookingId: 1 },
        { unique: true, partialFilterExpression: { status: "Paid" } }
      ),
    database.collection("categories").createIndex({ name: 1 }, { unique: true }),
    database.collection("profiles").createIndex({ userId: 1 }, { unique: true }),
  ]);
}
