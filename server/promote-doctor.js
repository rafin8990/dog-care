/**
 * Promotes an existing user (by email) to role "doctor" and ensures doctor_profiles exists.
 * Usage: node promote-doctor.js
 * Env: same DB_* as server, plus DOCTOR_EMAIL=vet@example.com
 */
const path = require("path");
const { MongoClient, ServerApiVersion } = require("mongodb");

require("dotenv").config({ path: path.join(__dirname, ".env") });
require("dotenv").config({ path: path.join(__dirname, "env") });

const dbUser = encodeURIComponent((process.env.DB_USER || "").trim());
const dbPass = encodeURIComponent((process.env.DB_PASS || "").trim());
const dbName = process.env.DB_NAME || "dogCareDB";
const uri = `mongodb+srv://${dbUser}:${dbPass}@cluster0.nuouh7o.mongodb.net/?appName=Cluster0`;

const email = (process.env.DOCTOR_EMAIL || "").trim().toLowerCase();
if (!email) {
  console.error("Set DOCTOR_EMAIL in env");
  process.exit(1);
}

function defaultWeeklySchedule() {
  const day = [{ start: "10:00", end: "16:00" }];
  return { sun: [], mon: day, tue: day, wed: day, thu: day, fri: day, sat: day };
}

async function main() {
  const client = new MongoClient(uri, {
    serverApi: { version: ServerApiVersion.v1, strict: true, deprecationErrors: true },
  });
  try {
    await client.connect();
    const users = client.db(dbName).collection("users");
    const profiles = client.db(dbName).collection("doctor_profiles");

    const user = await users.findOne({ email });
    if (!user) {
      console.error(`No user with email ${email}`);
      process.exit(1);
    }

    await users.updateOne({ _id: user._id }, { $set: { role: "doctor", updatedAt: new Date() } });

    const existing = await profiles.findOne({ userId: user._id });
    if (!existing) {
      const now = new Date();
      await profiles.insertOne({
        userId: user._id,
        specialty: "General veterinary care",
        bio: "",
        consultationFee: 0,
        slotDurationMinutes: 30,
        weeklySchedule: defaultWeeklySchedule(),
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });
    } else {
      await profiles.updateOne(
        { userId: user._id },
        { $set: { isActive: true, updatedAt: new Date() } }
      );
    }

    console.log(`OK: ${email} is now a vet (doctor). id=${String(user._id)}`);
  } catch (e) {
    console.error(e);
    process.exit(1);
  } finally {
    await client.close();
  }
}

main();
