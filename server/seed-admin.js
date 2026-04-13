const path = require("path");
const crypto = require("crypto");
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

function hashPassword(password, salt) {
  return crypto.createHash("sha256").update(`${salt}:${password}`).digest("hex");
}

async function seedAdmin() {
  const adminFirstName = process.env.ADMIN_FIRST_NAME || "Super";
  const adminLastName = process.env.ADMIN_LAST_NAME || "Admin";
  const adminEmail = (process.env.ADMIN_EMAIL || "admin@gmail.com")
    .trim()
    .toLowerCase();
  const adminPhone = (process.env.ADMIN_PHONE || "01984419614").trim();
  const adminPassword = process.env.ADMIN_PASSWORD || "12345678";
  const adminAddress =
    process.env.ADMIN_ADDRESS || "Bashundhara City, Panthapath, Dhaka";

  try {
    await client.connect();
    const usersCollection = client.db(dbName).collection("users");

    const existing = await usersCollection.findOne({
      $or: [{ email: adminEmail }, { phone: adminPhone }],
    });

    if (existing) {
      console.log(
        `Admin already exists (${existing.email || existing.phone}). No changes made.`
      );
      return;
    }

    const passwordSalt = crypto.randomBytes(16).toString("hex");
    const passwordHash = hashPassword(adminPassword, passwordSalt);

    const doc = {
      firstName: adminFirstName,
      lastName: adminLastName,
      fullName: `${adminFirstName} ${adminLastName}`.trim(),
      phone: adminPhone,
      email: adminEmail,
      address: adminAddress,
      role: "admin",
      passwordHash,
      passwordSalt,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const result = await usersCollection.insertOne(doc);
    console.log(
      `Admin seeded successfully. id=${String(result.insertedId)} email=${adminEmail}`
    );
  } catch (error) {
    console.error("Admin seed failed:", error);
    process.exitCode = 1;
  } finally {
    await client.close();
  }
}

seedAdmin();
