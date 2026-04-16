/**
 * Seeds categories and accessories into MongoDB (same DB as index.js).
 * Image URLs are paths served from the Next.js app public/ folder, e.g. /accessories/bed.jpg
 *
 * Usage:
 *   node seed-catalog.js
 *   SEED_RESET=true node seed-catalog.js   # delete all categories + accessories, then insert
 *
 * Requires .env with DB_USER, DB_PASS (and optional DB_NAME).
 */

const path = require("path");
const { MongoClient, ServerApiVersion } = require("mongodb");

require("dotenv").config({ path: path.join(__dirname, ".env") });
require("dotenv").config({ path: path.join(__dirname, "env") });

const dbUser = encodeURIComponent((process.env.DB_USER || "").trim());
const dbPass = encodeURIComponent((process.env.DB_PASS || "").trim());
const dbName = process.env.DB_NAME || "dogCareDB";

const uri = `mongodb+srv://${dbUser}:${dbPass}@cluster0.nuouh7o.mongodb.net/?appName=Cluster0`;

const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

/** Public URL path for a file under client/public/accessories/ */
function accessoryPublicPath(filename) {
  const safe = String(filename).trim();
  return `/accessories/${encodeURIComponent(safe)}`;
}

/** Categories: aligned with client/data/categories.ts slugs (Walk, Rest, Play, Care) */
const CATEGORY_SEEDS = [
  {
    slug: "walk",
    name: "Walk & wear",
    image: "/images/dog-2.jpg",
    position: 1,
  },
  {
    slug: "rest",
    name: "Rest & relax",
    image: "/images/dog-1.jpg",
    position: 2,
  },
  {
    slug: "play",
    name: "Play & chew",
    image: "/images/dog-4.jpg",
    position: 3,
  },
  {
    slug: "care",
    name: "Food & wellness",
    image: "/images/Dog-3.jpg",
    position: 4,
  },
];

/**
 * Accessories per category slug — filenames must exist under client/public/accessories/
 */
const ACCESSORY_SEEDS = [
  {
    itemId: "retractable-leash",
    slug: "walk",
    name: "Retractable dog leash",
    file: "1pc Automatic Retractable Pet Leash, Outdoor Automatic Retractable Dog Leash.jpg",
    price: 2990,
    discount: 5,
    short_des: "Outdoor automatic retractable leash for walks.",
    description:
      "Outdoor automatic retractable leash for walks. Comfortable grip and smooth cord for daily adventures.",
    status: "active",
    color: "Black",
  },
  {
    itemId: "collar-belt",
    slug: "walk",
    name: "Adjustable collar belt",
    file: "belt.jpg",
    price: 2090,
    discount: 0,
    short_des: "Secure fit for daily wear.",
    description: "Adjustable collar belt with secure fit for daily wear and training.",
    status: "active",
    color: "Brown",
  },
  {
    itemId: "feeder-2in1",
    slug: "rest",
    name: "2-in-1 pet feeder",
    file: "2 in 1 Pet Feeder.jpg",
    price: 3790,
    discount: 10,
    short_des: "Food and water in one compact station.",
    description: "Food and water in one compact station — ideal for kitchens and patios.",
    status: "active",
    color: "Gray",
  },
  {
    itemId: "bed-classic",
    slug: "rest",
    name: "Classic pet bed",
    file: "bed.jpg",
    price: 4650,
    discount: 0,
    short_des: "Soft-sided bed for naps and lounging.",
    description: "Soft-sided bed for naps and lounging after long play days.",
    status: "active",
    color: "Beige",
  },
  {
    itemId: "bed-plus",
    slug: "rest",
    name: "Plush bolster bed",
    file: "bed-1.jpg",
    price: 6050,
    discount: 8,
    short_des: "Extra cushioning for deep sleep.",
    description: "Plush bolster bed with extra cushioning for deep sleep.",
    status: "active",
    color: "Gray",
  },
  {
    itemId: "cave-bed",
    slug: "rest",
    name: "Velvet cave bed + toy",
    file: "Cama Cueva Para Gatos Y Perros Tercipelo Con Pelota Incluida Gris.jpg",
    price: 5290,
    discount: 0,
    short_des: "Cozy cave style with plush toy included.",
    description: "Velvet cave bed with plush toy included — cozy hideaway for cats and small dogs.",
    status: "active",
    color: "Gray",
  },
  {
    itemId: "feeder-ideas-set",
    slug: "rest",
    name: "Modern feeder refresh set",
    file: "Cinco ideas para renovar el comedero de tu mascota y aliviarle la cuarentena.jpg",
    price: 3190,
    discount: 5,
    short_des: "Upgrade mealtime with this feeder bundle.",
    description: "Modern feeder refresh set to upgrade mealtime and brighten your pet’s space.",
    status: "active",
    color: "White",
  },
  {
    itemId: "kit-essentials",
    slug: "play",
    name: "Accessory starter kit",
    file: "accessories-1.jpg",
    price: 2190,
    discount: 0,
    short_des: "Everyday kit for new pet parents.",
    description: "Accessory starter kit — everyday essentials for new pet parents.",
    status: "active",
    color: "Multi",
  },
  {
    itemId: "snacks-mix",
    slug: "play",
    name: "Dog snacks",
    file: "snacks.jpg",
    price: 1390,
    discount: 0,
    short_des: "Reward training or snack time.",
    description: "Dog snacks for reward training or snack time — tasty and convenient.",
    status: "active",
    color: "Brown",
  },
  {
    itemId: "chappi-food",
    slug: "care",
    name: "Chappi dry food",
    file: "chappi.jpg",
    price: 1570,
    discount: 0,
    short_des: "Balanced nutrition for adult dogs.",
    description: "Chappi dry food — balanced nutrition for adult dogs.",
    status: "active",
    color: "Multi",
  },
  {
    itemId: "delidog-pouch",
    slug: "care",
    name: "DeliDog turkey pouches",
    file: "CHUNKY POUCH DELIDOG PAVO X 100 GR.jpg",
    price: 1090,
    discount: 5,
    short_des: "Chunky wet food pouches — 100g.",
    description: "DeliDog chunky turkey pouches — 100g wet food portions.",
    status: "active",
    color: "Multi",
  },
];

async function seed() {
  const reset =
    process.env.SEED_RESET === "1" ||
    process.env.SEED_RESET === "true" ||
    process.env.SEED_RESET === "yes";

  try {
    await client.connect();
    const db = client.db(dbName);
    const categoriesCollection = db.collection("categories");
    const accessoriesCollection = db.collection("accessories");

    if (reset) {
      const accDel = await accessoriesCollection.deleteMany({});
      const catDel = await categoriesCollection.deleteMany({});
      console.log(
        `SEED_RESET: removed ${accDel.deletedCount} accessories, ${catDel.deletedCount} categories.`
      );
    }

    const slugToCategoryId = new Map();

    for (const cat of CATEGORY_SEEDS) {
      const existing = await categoriesCollection.findOne({
        name: { $regex: `^${cat.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" },
      });

      if (existing) {
        slugToCategoryId.set(cat.slug, existing._id);
        console.log(`Category exists: ${cat.name} (${String(existing._id)})`);
        continue;
      }

      const now = new Date();
      const doc = {
        name: cat.name,
        image: cat.image,
        position: cat.position,
        createdAt: now,
        updatedAt: now,
      };
      const result = await categoriesCollection.insertOne(doc);
      slugToCategoryId.set(cat.slug, result.insertedId);
      console.log(`Inserted category: ${cat.name} (${String(result.insertedId)})`);
    }

    let inserted = 0;
    let skipped = 0;

    for (const row of ACCESSORY_SEEDS) {
      const categoryId = slugToCategoryId.get(row.slug);
      if (!categoryId) {
        console.error(`Missing category for slug ${row.slug}, skip ${row.itemId}`);
        continue;
      }

      const exists = await accessoriesCollection.findOne({ itemId: row.itemId });
      if (exists && !reset) {
        skipped += 1;
        console.log(`Accessory exists, skip: ${row.itemId}`);
        continue;
      }

      if (exists && reset) {
        await accessoriesCollection.deleteOne({ itemId: row.itemId });
      }

      const now = new Date();
      const image = accessoryPublicPath(row.file);
      const doc = {
        itemId: row.itemId,
        name: row.name,
        category_id: categoryId,
        short_des: row.short_des,
        description: row.description,
        price: row.price,
        discount: row.discount,
        status: row.status,
        color: row.color,
        image,
        createdAt: now,
        updatedAt: now,
      };

      await accessoriesCollection.insertOne(doc);
      inserted += 1;
      console.log(`Inserted accessory: ${row.itemId} (${image})`);
    }

    console.log(`Done. Inserted ${inserted} accessories, skipped ${skipped} (already present).`);
  } catch (error) {
    console.error("Catalog seed failed:", error);
    process.exitCode = 1;
  } finally {
    await client.close();
  }
}

seed();
