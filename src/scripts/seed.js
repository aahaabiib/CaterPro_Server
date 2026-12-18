// Usage: npm run seed
// Seeds catering categories. Package demo data is seeded for the first manager found (if any).
import "dotenv/config";
import { MongoClient } from "mongodb";
import crypto from "node:crypto";

const img = (id) => `https://images.unsplash.com/${id}?auto=format&fit=crop&w=1200&q=80`;

const categories = [
  { name: "Wedding Catering", description: "Grand multi-course feasts for your big day, from holud to reception.", image: img("photo-1519741497674-611481863552") },
  { name: "Corporate Catering", description: "Reliable lunches, conference buffets and office celebrations.", image: img("photo-1556761175-5973dc0f32e7") },
  { name: "Birthday Catering", description: "Fun, crowd-pleasing menus for birthdays of every age.", image: img("photo-1530103862676-de8c9debad1d") },
  { name: "Outdoor Catering", description: "Barbecue, picnic and garden-party menus served on location.", image: img("photo-1555939594-58d7cb561ad1") },
  { name: "Family Gathering Catering", description: "Home-style meals for aqiqah, iftar and family get-togethers.", image: img("photo-1414235077428-338989a2e8c0") },
];

const m = (name, category, description, image = "") => ({ id: crypto.randomUUID(), name, category, description, image });

const demoPackages = (manager) => [
  {
    name: "Royal Wedding Feast",
    category: "Wedding Catering",
    shortDescription: "A 9-item traditional Bengali wedding spread with premium biryani and kebabs.",
    description: "A full traditional wedding menu with welcome drinks, kebab starters, kacchi biryani, rezala, roast, borhani and a dessert counter. Includes serving staff and table setup.",
    image: img("photo-1555244162-803834f70033"),
    pricePerPerson: 1200, minGuests: 100,
    menuItems: [
      m("Welcome Sharbat", "Beverage", "Chilled rose and lemon sharbat"),
      m("Seekh Kebab", "Appetizer", "Charcoal-grilled beef seekh kebab"),
      m("Kacchi Biryani", "Main Course", "Dhaka-style mutton kacchi with aromatic rice"),
      m("Chicken Roast", "Main Course", "Slow-cooked roast in a rich white gravy"),
      m("Beef Rezala", "Main Course", "Creamy, mildly spiced beef rezala"),
      m("Borhani", "Beverage", "Spiced yogurt drink"),
      m("Firni", "Dessert", "Cardamom rice pudding"),
      m("Jilapi", "Dessert", "Crisp saffron jilapi"),
    ],
    additionalInfo: "Includes 1 head waiter per 25 guests. Advance notice of 7 days preferred.",
  },
  {
    name: "Corporate Lunch Box Deluxe",
    category: "Corporate Catering",
    shortDescription: "Neat individually boxed lunches for meetings and trainings.",
    description: "Hygienically packed lunch boxes with a main dish, rice or polao, a side, salad and dessert. Delivered on time to your office.",
    image: img("photo-1547592180-85f173990554"),
    pricePerPerson: 450, minGuests: 20,
    menuItems: [
      m("Chicken Polao", "Main Course", "Fragrant polao with tender chicken"),
      m("Mixed Vegetable", "Side Dish", "Seasonal vegetables, lightly spiced"),
      m("Green Salad", "Side Dish", "Cucumber, tomato and carrot"),
      m("Mishti Doi", "Dessert", "Sweet yogurt cup"),
      m("Bottled Water", "Beverage", "500ml mineral water"),
    ],
    additionalInfo: "Free delivery within the city. Eco-friendly boxes.",
  },
  {
    name: "Birthday Bash Buffet",
    category: "Birthday Catering",
    shortDescription: "Kid-and-adult friendly buffet with fried chicken, pasta and cake table.",
    description: "A lively party buffet including crispy fried chicken, creamy pasta, fried rice, soft drinks and dessert. Perfect for birthdays of all ages.",
    image: img("photo-1464349095431-e9a21285b5f3"),
    pricePerPerson: 500, minGuests: 30,
    menuItems: [
      m("Crispy Fried Chicken", "Appetizer", "Golden fried chicken pieces"),
      m("Creamy Chicken Pasta", "Main Course", "Penne in a white sauce"),
      m("Egg Fried Rice", "Main Course", "Wok-tossed rice with vegetables"),
      m("French Fries", "Side Dish", "Crispy salted fries"),
      m("Soft Drinks", "Beverage", "Assorted soft drinks"),
      m("Chocolate Brownie", "Dessert", "Warm fudgy brownie"),
    ],
    additionalInfo: "Cake and decoration not included.",
  },
  {
    name: "Garden BBQ Experience",
    category: "Outdoor Catering",
    shortDescription: "Live grill station with kebabs, naan and fresh salads.",
    description: "A live BBQ setup with a chef, serving marinated meats, naan, dips and salads under your open sky. Includes portable grill equipment.",
    image: img("photo-1529193591184-b1d58069ecdd"),
    pricePerPerson: 800, minGuests: 25,
    menuItems: [
      m("Chicken Tikka", "Appetizer", "Yogurt-marinated grilled chicken"),
      m("Beef Boti Kebab", "Main Course", "Smoky grilled beef cubes"),
      m("Butter Naan", "Side Dish", "Fresh from the tandoor"),
      m("Mint Chutney", "Side Dish", "Cooling mint and coriander dip"),
      m("Lemon Mint Cooler", "Beverage", "Fresh and fizzy"),
    ],
    additionalInfo: "Outside Dhaka city: transport surcharge may apply.",
  },
  {
    name: "Family Iftar & Dawat",
    category: "Family Gathering Catering",
    shortDescription: "Home-style menu for family dawats, aqiqah and iftar gatherings.",
    description: "Comforting home-style dishes including polao, beef curry, dal and seasonal vegetables with traditional sweets.",
    image: img("photo-1585937421612-70a008356fbe"),
    pricePerPerson: 650, minGuests: 15,
    menuItems: [
      m("Plain Polao", "Main Course", "Buttery fragrant rice"),
      m("Beef Bhuna", "Main Course", "Slow-cooked spicy beef"),
      m("Yellow Dal", "Side Dish", "Tempered masoor dal"),
      m("Begun Bhaja", "Appetizer", "Crispy fried eggplant"),
      m("Payesh", "Dessert", "Traditional rice milk pudding"),
    ],
    additionalInfo: "Halal certified kitchen.",
  },
].map((p) => ({
  ...p,
  gallery: [],
  isActive: true,
  isFeatured: true,
  isDeleted: false,
  managerId: String(manager._id),
  managerName: manager.businessName || manager.name,
  createdAt: new Date(),
}));

const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
const db = client.db(process.env.DB_NAME || "caterpro");

for (const c of categories) {
  await db.collection("categories").updateOne({ name: c.name }, { $setOnInsert: { ...c, createdAt: new Date() } }, { upsert: true });
}
console.log(`✅ ${categories.length} categories ready`);

const manager = await db.collection("user").findOne({ role: "manager" });
if (!manager) {
  console.log("ℹ️  No manager yet — skipped demo packages. Make a manager (admin dashboard), then run `npm run seed` again.");
} else if (await db.collection("packages").countDocuments({ managerId: String(manager._id) }) === 0) {
  await db.collection("packages").insertMany(demoPackages(manager));
  console.log(`✅ Demo packages created for manager ${manager.email}`);
} else {
  console.log("ℹ️  Manager already has packages — skipped demo packages.");
}
await client.close();
