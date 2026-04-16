/**
 * Seeds sample vet (doctor) accounts + doctor_profiles for local/demo use.
 *
 * Usage: npm run seed:doctors
 * Env (optional): SEED_DOCTOR_PASSWORD (default: vetdemo1234) — same for all seeded vets unless overridden per row
 *
 * Skips any vet whose email or phone already exists.
 */
const path = require("path");
const crypto = require("crypto");
const { MongoClient, ServerApiVersion } = require("mongodb");

require("dotenv").config({ path: path.join(__dirname, ".env") });
require("dotenv").config({ path: path.join(__dirname, "env") });

const dbUser = encodeURIComponent((process.env.DB_USER || "").trim());
const dbPass = encodeURIComponent((process.env.DB_PASS || "").trim());
const dbName = process.env.DB_NAME || "dogCareDB";
const uri = `mongodb+srv://${dbUser}:${dbPass}@cluster0.nuouh7o.mongodb.net/?appName=Cluster0`;

const sharedPassword = process.env.SEED_DOCTOR_PASSWORD || "vetdemo1234";

function hashPassword(password, salt) {
  return crypto.createHash("sha256").update(`${salt}:${password}`).digest("hex");
}

function defaultWeeklySchedule() {
  const day = [{ start: "10:00", end: "16:00" }];
  return {
    sun: [],
    mon: day,
    tue: day,
    wed: day,
    thu: day,
    fri: day,
    sat: day,
  };
}

/** Demo vets — adjust emails/phones before production use */
const SEED_VETS = [
  {
    firstName: "Ayesha",
    lastName: "Rahman",
    email: "dr.ayesha@pawfect.local",
    phone: "+8801700000001",
    address: "Gulshan 2, Dhaka",
    specialty: "Dermatology & allergies",
    bio: "Skin issues, ear infections, and seasonal allergies in dogs.",
    consultationFee: 800,
    slotDurationMinutes: 30,
  },
  {
    firstName: "Karim",
    lastName: "Hossain",
    email: "dr.karim@pawfect.local",
    phone: "+8801700000002",
    address: "Dhanmondi, Dhaka",
    specialty: "General practice & vaccination",
    bio: "Routine checkups, vaccines, and puppy wellness plans.",
    consultationFee: 600,
    slotDurationMinutes: 30,
  },
  {
    firstName: "Nusrat",
    lastName: "Chowdhury",
    email: "dr.nusrat@pawfect.local",
    phone: "+8801700000003",
    address: "Banani, Dhaka",
    specialty: "Orthopedics & mobility",
    bio: "Limping, arthritis support, and post-injury follow-ups.",
    consultationFee: 950,
    slotDurationMinutes: 45,
  },
];

async function seedDoctors() {
  const client = new MongoClient(uri, {
    serverApi: { version: ServerApiVersion.v1, strict: true, deprecationErrors: true },
  });

  try {
    await client.connect();
    const usersCol = client.db(dbName).collection("users");
    const profilesCol = client.db(dbName).collection("doctor_profiles");

    let created = 0;
    let skipped = 0;

    for (const v of SEED_VETS) {
      const email = String(v.email).trim().toLowerCase();
      const phone = String(v.phone).trim();

      const dup = await usersCol.findOne({
        $or: [{ email }, { phone }],
      });

      if (dup) {
        console.log(`Skip (exists): ${email} / ${phone}`);
        skipped += 1;
        continue;
      }

      const passwordSalt = crypto.randomBytes(16).toString("hex");
      const passwordHash = hashPassword(sharedPassword, passwordSalt);
      const now = new Date();

      const userDoc = {
        firstName: String(v.firstName).trim(),
        lastName: String(v.lastName).trim(),
        fullName: `${String(v.firstName).trim()} ${String(v.lastName).trim()}`.trim(),
        phone,
        email,
        address: v.address ? String(v.address).trim() : "",
        role: "doctor",
        passwordHash,
        passwordSalt,
        createdAt: now,
        updatedAt: now,
      };

      const ins = await usersCol.insertOne(userDoc);
      const userId = ins.insertedId;

      await profilesCol.insertOne({
        userId,
        specialty: String(v.specialty || "General veterinary care").trim(),
        bio: String(v.bio || "").trim(),
        consultationFee: Math.max(0, Number(v.consultationFee) || 0),
        slotDurationMinutes: Math.min(120, Math.max(10, Number(v.slotDurationMinutes) || 30)),
        weeklySchedule: defaultWeeklySchedule(),
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });

      console.log(`Created vet: ${userDoc.fullName} <${email}> id=${String(userId)}`);
      created += 1;
    }

    console.log(
      `\nDone. Created ${created}, skipped ${skipped}. Default login password: ${sharedPassword}`
    );
  } catch (error) {
    console.error("Doctor seed failed:", error);
    process.exitCode = 1;
  } finally {
    await client.close();
  }
}

seedDoctors();
