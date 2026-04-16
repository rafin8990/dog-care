const path = require('path');
const express = require('express');
const app = express();
const cors = require('cors');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const multer = require('multer');
require('dotenv').config({ path: path.join(__dirname, '.env'), override: true });
require('dotenv').config({ path: path.join(__dirname, 'env'), override: true });
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const port = process.env.PORT || 5000;
const jwtSecret = process.env.JWT_SECRET || 'dev_jwt_secret_change_me';
const jwtExpiresIn = process.env.JWT_EXPIRES_IN || '7d';

app.use(cors());
app.use(express.json({ limit: '10mb' }));

const uploadDogImage = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
        if (!allowed.includes(file.mimetype)) {
            return cb(new Error('Only JPEG, PNG, WebP, or GIF images are allowed'));
        }
        return cb(null, true);
    }
});



const dbUser = encodeURIComponent((process.env.DB_USER || '').trim());
const dbPass = encodeURIComponent((process.env.DB_PASS || '').trim());
const uri = `mongodb+srv://${dbUser}:${dbPass}@cluster0.nuouh7o.mongodb.net/?appName=Cluster0`;

// Create a MongoClient with a MongoClientOptions object to set the Stable API version
const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  }
});

let usersCollection;
let categoriesCollection;
let accessoriesCollection;
let dogsForSaleCollection;
let cartsCollection;
let ordersCollection;
let revokedTokensCollection;
let dogsCollection;
let doctorProfilesCollection;
let appointmentsCollection;
let doctorSlotsCollection;

async function run() {
  try {
    // Keep a single shared connection for API handlers.
    await client.connect();
    const dbName = process.env.DB_NAME || 'dogCareDB';
    const db = client.db(dbName);
    usersCollection = db.collection('users');
    categoriesCollection = db.collection('categories');
    accessoriesCollection = db.collection('accessories');
    dogsForSaleCollection = db.collection('dogs_for_sale');
    cartsCollection = db.collection('carts');
    ordersCollection = db.collection('orders');
    revokedTokensCollection = db.collection('revoked_tokens');
    dogsCollection = db.collection('dogs');
    doctorProfilesCollection = db.collection('doctor_profiles');
    appointmentsCollection = db.collection('appointments');
    doctorSlotsCollection = db.collection('doctor_slots');

    await setupVetIndexes();

    console.log('MongoDB connected');
  } catch (error) {
    console.error('MongoDB connection failed:', error);
  }
}
run().catch(error => console.error(error));

async function verifyToken(req, res, next) {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : '';

    if (!token) {
        return res.status(401).json({ message: 'Unauthorized: token missing' });
    }

    try {
        const decoded = jwt.verify(token, jwtSecret);
        if (decoded?.jti && revokedTokensCollection) {
            const revoked = await revokedTokensCollection.findOne({ jti: decoded.jti });
            if (revoked) {
                return res.status(401).json({ message: 'Unauthorized: token has been logged out' });
            }
        }
        req.authUser = decoded;
        req.authToken = token;
        return next();
    } catch (error) {
        return res.status(401).json({ message: 'Unauthorized: invalid or expired token' });
    }
}

function requireAdmin(req, res, next) {
    if (req.authUser?.role !== 'admin') {
        return res.status(403).json({ message: 'Forbidden: admin only' });
    }
    return next();
}

function escapeRegex(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Bangladesh (no DST): slots stored as UTC instants from wall-clock times in Dhaka. */
const DHAKA_TZ_LABEL = 'Asia/Dhaka';

function mapUserRole(role) {
    if (role === 'admin') return 'admin';
    if (role === 'doctor') return 'doctor';
    return 'user';
}

function defaultWeeklySchedule() {
    const day = [{ start: '10:00', end: '16:00' }];
    return {
        sun: [],
        mon: day,
        tue: day,
        wed: day,
        thu: day,
        fri: day,
        sat: day
    };
}

function dhakaWeekdayKey(dateStr) {
    const safe = String(dateStr || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(safe)) return 'mon';
    const noon = new Date(`${safe}T12:00:00+06:00`);
    const wk = new Intl.DateTimeFormat('en-US', {
        timeZone: DHAKA_TZ_LABEL,
        weekday: 'short'
    }).format(noon);
    const map = { Sun: 'sun', Mon: 'mon', Tue: 'tue', Wed: 'wed', Thu: 'thu', Fri: 'fri', Sat: 'sat' };
    return map[wk] || 'mon';
}

function timeToMinutes(hhmm) {
    const [a, b] = String(hhmm || '0:0').split(':');
    const h = Number(a);
    const m = Number(b);
    if (Number.isNaN(h) || Number.isNaN(m)) return 0;
    return h * 60 + m;
}

function minutesToHHMM(total) {
    const h = Math.floor(total / 60);
    const m = total % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function dhakaLocalToUtcDate(dateStr, hhmm) {
    const [h, m] = String(hhmm).split(':').map(Number);
    if (Number.isNaN(h) || Number.isNaN(m)) return null;
    const pad = (n) => String(n).padStart(2, '0');
    return new Date(`${dateStr}T${pad(h)}:${pad(m)}:00+06:00`);
}

function getDhakaDateKey(dateValue) {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: DHAKA_TZ_LABEL,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(dateValue);
}

function getDhakaDayRange(dateStr) {
    const dayStart = new Date(`${dateStr}T00:00:00+06:00`);
    return {
        dayStart,
        dayEnd: new Date(dayStart.getTime() + 24 * 60 * 60 * 1000)
    };
}

function getDhakaTimeHHMM(dateValue) {
    return new Intl.DateTimeFormat('en-GB', {
        timeZone: DHAKA_TZ_LABEL,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    }).format(dateValue);
}

async function setupVetIndexes() {
    try {
        if (doctorProfilesCollection) {
            await doctorProfilesCollection.createIndex({ userId: 1 }, { unique: true });
        }
        if (dogsCollection) {
            await dogsCollection.createIndex({ userId: 1, createdAt: -1 });
        }
        if (appointmentsCollection) {
            await appointmentsCollection.createIndex({ doctorUserId: 1, startUtc: -1 });
            await appointmentsCollection.createIndex({ patientUserId: 1, startUtc: -1 });
            await appointmentsCollection.createIndex(
                { doctorUserId: 1, startUtc: 1 },
                {
                    unique: true,
                    partialFilterExpression: {
                        status: { $in: ['pending', 'confirmed'] }
                    }
                }
            );
        }
        if (doctorSlotsCollection) {
            try {
                await doctorSlotsCollection.dropIndex('doctorUserId_1_startUtc_1');
            } catch (error) {
                if (error?.codeName !== 'IndexNotFound') {
                    console.error('Drop legacy doctor slot index warning:', error.message);
                }
            }
            try {
                await doctorSlotsCollection.dropIndex('doctorUserId_1_dateKey_1_startUtc_1');
            } catch (error) {
                if (error?.codeName !== 'IndexNotFound') {
                    console.error('Drop legacy doctor slot date index warning:', error.message);
                }
            }
            await doctorSlotsCollection.createIndex(
                { doctorUserId: 1, weekdayKey: 1, startTime: 1 },
                {
                    unique: true,
                    partialFilterExpression: {
                        weekdayKey: { $exists: true },
                        startTime: { $exists: true }
                    }
                }
            );
            await doctorSlotsCollection.createIndex({ doctorUserId: 1, weekdayKey: 1, startTime: 1 });
        }
    } catch (error) {
        console.error('Vet indexes setup warning:', error.message);
    }
}

function requireDoctor(req, res, next) {
    const r = req.authUser?.role;
    if (r !== 'doctor') {
        return res.status(403).json({ message: 'Forbidden: vet account required' });
    }
    return next();
}

function requireCustomer(req, res, next) {
    if (req.authUser?.role !== 'user') {
        return res.status(403).json({ message: 'Forbidden: this action requires a customer account' });
    }
    return next();
}

async function ensureDoctorProfileForUserId(userId) {
    if (!doctorProfilesCollection || !ObjectId.isValid(userId)) return null;
    const existing = await doctorProfilesCollection.findOne({ userId: new ObjectId(userId) });
    if (existing) return existing;
    const now = new Date();
    const doc = {
        userId: new ObjectId(userId),
        specialty: 'General veterinary care',
        bio: '',
        consultationFee: 0,
        slotDurationMinutes: 30,
        weeklySchedule: defaultWeeklySchedule(),
        isActive: true,
        createdAt: now,
        updatedAt: now
    };
    await doctorProfilesCollection.insertOne(doc);
    return doc;
}

/** Returns candidate slot start instants (Date) for a doctor on dateStr (YYYY-MM-DD, Dhaka calendar). */
function computeSlotStartsFromProfile(profile, dateStr) {
    const slotMin = Math.min(120, Math.max(10, Number(profile.slotDurationMinutes) || 30));
    const schedule = profile.weeklySchedule || {};
    const key = dhakaWeekdayKey(dateStr);
    const blocks = Array.isArray(schedule[key]) ? schedule[key] : [];
    const out = [];
    for (const block of blocks) {
        if (!block?.start || !block?.end) continue;
        let cur = timeToMinutes(block.start);
        const endM = timeToMinutes(block.end);
        if (endM <= cur) continue;
        while (cur + slotMin <= endM) {
            const hhmm = minutesToHHMM(cur);
            const inst = dhakaLocalToUtcDate(dateStr, hhmm);
            if (inst) out.push(inst);
            cur += slotMin;
        }
    }
    return out;
}

async function buildAvailabilityForDoctor(doctorUserId, profile, dateStr) {
    const now = new Date();
    const weekdayKey = dhakaWeekdayKey(dateStr);
    const recurringSlots = await doctorSlotsCollection
        .find({
            doctorUserId: new ObjectId(doctorUserId),
            weekdayKey,
            isActive: { $ne: false }
        })
        .sort({ startTime: 1 })
        .toArray();
    if (recurringSlots.length > 0) {
        const bookedRows = await appointmentsCollection
            .find({
                doctorUserId: new ObjectId(doctorUserId),
                startUtc: { $gte: getDhakaDayRange(dateStr).dayStart, $lt: getDhakaDayRange(dateStr).dayEnd },
                status: { $in: ['pending', 'confirmed'] }
            })
            .project({ startUtc: 1 })
            .toArray();
        const booked = new Set(bookedRows.map((row) => row.startUtc.getTime()));
        return recurringSlots
            .map((slot) => {
                const startUtc = dhakaLocalToUtcDate(dateStr, slot.startTime);
                const endUtc = dhakaLocalToUtcDate(dateStr, slot.endTime);
                if (!startUtc || !endUtc) return null;
                return {
                    id: String(slot._id),
                    startUtc: startUtc.toISOString(),
                    endUtc: endUtc.toISOString()
                };
            })
            .filter(Boolean)
            .filter((slot) => new Date(slot.startUtc).getTime() >= now.getTime() - 1000)
            .filter((slot) => !booked.has(new Date(slot.startUtc).getTime()));
    }

    const { dayStart, dayEnd } = getDhakaDayRange(dateStr);
    const legacyDaySlots = await doctorSlotsCollection
        .find({
            doctorUserId: new ObjectId(doctorUserId),
            startUtc: { $gte: dayStart, $lt: dayEnd },
            status: 'available'
        })
        .sort({ startUtc: 1 })
        .toArray();
    if (legacyDaySlots.length > 0) {
        return legacyDaySlots
            .filter((slot) => slot.startUtc.getTime() >= now.getTime() - 1000)
            .map((slot) => ({
                id: String(slot._id),
                startUtc: slot.startUtc.toISOString(),
                endUtc: slot.endUtc.toISOString()
            }));
    }

    const candidates = computeSlotStartsFromProfile(profile, dateStr);
    const bookedRows = await appointmentsCollection
        .find({
            doctorUserId: new ObjectId(doctorUserId),
            startUtc: { $gte: dayStart, $lt: dayEnd },
            status: { $in: ['pending', 'confirmed'] }
        })
        .project({ startUtc: 1 })
        .toArray();
    const booked = new Set(bookedRows.map((row) => row.startUtc.getTime()));
    const slotMin = Math.min(120, Math.max(10, Number(profile.slotDurationMinutes) || 30));
    return candidates
        .filter((startUtc) => startUtc.getTime() >= now.getTime() - 1000 && !booked.has(startUtc.getTime()))
        .map((startUtc) => ({
            startUtc: startUtc.toISOString(),
            endUtc: new Date(startUtc.getTime() + slotMin * 60 * 1000).toISOString()
        }));
}

function makeAccessoryId(name) {
    const slug = String(name || '')
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 28) || 'item';
    const suffix = crypto.randomBytes(3).toString('hex');
    return `acc-${slug}-${suffix}`;
}

function parsePositiveInt(value, fallback = 1) {
    const n = Number(value);
    if (Number.isNaN(n) || n < 1) return fallback;
    return Math.floor(n);
}

async function findAccessoryByAnyId(identifier) {
    if (!accessoriesCollection) return null;
    const id = String(identifier || '').trim();
    if (!id) return null;
    const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { itemId: id };
    return accessoriesCollection.findOne(query);
}

async function findDogForSaleByAnyId(identifier) {
    if (!dogsForSaleCollection) return null;
    const id = String(identifier || '').trim();
    if (!id) return null;
    const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { itemId: id };
    return dogsForSaleCollection.findOne(query);
}

function serializeDogForSale(dog) {
    return {
        id: String(dog._id),
        itemId: dog.itemId,
        productType: 'dog',
        name: dog.name,
        breed: dog.breed || '',
        ageMonths: dog.ageMonths != null ? Number(dog.ageMonths) : null,
        gender: dog.gender || '',
        price: Number(dog.price) || 0,
        image: dog.image || '',
        short_des: dog.short_des || '',
        description: dog.description || '',
        vaccinated: Boolean(dog.vaccinated),
        color: dog.color || '',
        location: dog.location || '',
        status: dog.status || 'active',
        stock: Number(dog.stock) || 1,
        createdAt: dog.createdAt,
        updatedAt: dog.updatedAt
    };
}

async function resolveCatalogProduct(productType, productId) {
    const normalizedType = String(productType || 'accessory').trim().toLowerCase();
    if (normalizedType === 'dog') {
        const dog = await findDogForSaleByAnyId(productId);
        if (!dog) return null;
        return {
            productType: 'dog',
            productId: String(dog._id),
            itemId: dog.itemId,
            name: dog.name,
            image: dog.image || '',
            status: dog.status || 'inactive',
            unitPrice: Number(dog.price) || 0,
            discountPercent: 0,
            quantityLimit: Math.max(0, Number(dog.stock) || 0),
            metadata: {
                breed: dog.breed || '',
                color: dog.color || '',
                location: dog.location || '',
                vaccinated: Boolean(dog.vaccinated)
            }
        };
    }
    const accessory = await findAccessoryByAnyId(productId);
    if (!accessory) return null;
    return {
        productType: 'accessory',
        productId: String(accessory._id),
        itemId: accessory.itemId,
        name: accessory.name,
        image: accessory.image || '',
        status: accessory.status || 'inactive',
        unitPrice: Number(accessory.price) || 0,
        discountPercent: Number(accessory.discount) || 0,
        quantityLimit: null,
        metadata: {
            category_id: String(accessory.category_id),
            color: accessory.color || ''
        }
    };
}

async function getOrCreateUserCart(userId) {
    let cart = await cartsCollection.findOne({ userId: new ObjectId(userId) });
    if (!cart) {
        const now = new Date();
        const doc = {
            userId: new ObjectId(userId),
            items: [],
            createdAt: now,
            updatedAt: now
        };
        const result = await cartsCollection.insertOne(doc);
        cart = { ...doc, _id: result.insertedId };
    }
    return cart;
}

async function buildCartDetails(cartItems) {
    const detailedItems = [];
    let subtotal = 0;
    let discountTotal = 0;

    for (const row of cartItems || []) {
        const resolved = await resolveCatalogProduct(row.productType || 'accessory', row.productId || row.accessoryId);
        const product = resolved;
        if (!product) continue;

        const quantity = parsePositiveInt(row.quantity, 1);
        const unitPrice = Number(product.unitPrice) || 0;
        const discountPercent = Number(product.discountPercent) || 0;
        const unitDiscount = (unitPrice * discountPercent) / 100;
        const discountedUnit = Math.max(0, unitPrice - unitDiscount);

        const lineSubtotal = unitPrice * quantity;
        const lineTotal = discountedUnit * quantity;
        const lineDiscount = lineSubtotal - lineTotal;

        subtotal += lineSubtotal;
        discountTotal += lineDiscount;

        detailedItems.push({
            productId: product.productId,
            productType: product.productType,
            accessoryId: product.productType === 'accessory' ? product.productId : '',
            itemId: product.itemId,
            name: product.name,
            category_id: product.metadata?.category_id || '',
            color: product.metadata?.color || '',
            breed: product.metadata?.breed || '',
            location: product.metadata?.location || '',
            vaccinated: product.metadata?.vaccinated || false,
            image: product.image || '',
            status: product.status,
            quantity,
            unitPrice,
            discountPercent,
            lineSubtotal,
            lineDiscount,
            lineTotal
        });
    }

    return {
        items: detailedItems,
        summary: {
            itemsCount: detailedItems.reduce((sum, i) => sum + i.quantity, 0),
            subtotal,
            discountTotal,
            total: subtotal - discountTotal
        }
    };
}



app.get('/', (req, res) => {
    res.send('Hello World');
});

app.post('/users', async (req, res) => {
    try {
        if (!usersCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const {
            firstName,
            lastName,
            phone,
            email,
            address,
            password,
            role
        } = req.body || {};

        const missingFields = [];
        if (!firstName) missingFields.push('firstName');
        if (!lastName) missingFields.push('lastName');
        if (!phone) missingFields.push('phone');
        if (!email) missingFields.push('email');
        if (!password) missingFields.push('password');

        if (missingFields.length) {
            return res.status(400).json({
                message: 'Missing required fields',
                missingFields
            });
        }

        const normalizedEmail = String(email).trim().toLowerCase();
        const normalizedPhone = String(phone).trim();
        const userRole = role === 'admin' ? 'admin' : 'user';

        const existingUser = await usersCollection.findOne({
            $or: [{ email: normalizedEmail }, { phone: normalizedPhone }]
        });

        if (existingUser) {
            return res.status(409).json({
                message: 'User already exists with this email or phone'
            });
        }

        // NOTE: For production auth, use bcrypt; this uses SHA-256 with salt only to avoid plain text storage.
        const passwordSalt = crypto.randomBytes(16).toString('hex');
        const passwordHash = crypto
            .createHash('sha256')
            .update(`${passwordSalt}:${String(password)}`)
            .digest('hex');

        const newUser = {
            firstName: String(firstName).trim(),
            lastName: String(lastName).trim(),
            fullName: `${String(firstName).trim()} ${String(lastName).trim()}`.trim(),
            phone: normalizedPhone,
            email: normalizedEmail,
            address: address ? String(address).trim() : '',
            role: userRole,
            passwordHash,
            passwordSalt,
            createdAt: new Date(),
            updatedAt: new Date()
        };

        const result = await usersCollection.insertOne(newUser);

        return res.status(201).json({
            message: 'User created successfully',
            user: {
                id: result.insertedId,
                firstName: newUser.firstName,
                lastName: newUser.lastName,
                fullName: newUser.fullName,
                phone: newUser.phone,
                email: newUser.email,
                address: newUser.address,
                role: mapUserRole(newUser.role),
                createdAt: newUser.createdAt
            }
        });
    } catch (error) {
        console.error('Create user failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.post('/auth/login', async (req, res) => {
    try {
        if (!usersCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const { emailOrPhone, password } = req.body || {};

        if (!emailOrPhone || !password) {
            return res.status(400).json({
                message: 'emailOrPhone and password are required'
            });
        }

        const identity = String(emailOrPhone).trim();
        const normalizedEmail = identity.toLowerCase();

        const user = await usersCollection.findOne({
            $or: [{ email: normalizedEmail }, { phone: identity }]
        });

        if (!user) {
            return res.status(401).json({ message: 'Invalid credentials' });
        }

        const attemptedHash = crypto
            .createHash('sha256')
            .update(`${user.passwordSalt}:${String(password)}`)
            .digest('hex');

        if (attemptedHash !== user.passwordHash) {
            return res.status(401).json({ message: 'Invalid credentials' });
        }

        const payload = {
            sub: String(user._id),
            email: user.email,
            phone: user.phone,
            role: user.role,
            jti: crypto.randomBytes(12).toString('hex')
        };

        const token = jwt.sign(payload, jwtSecret, { expiresIn: jwtExpiresIn });

        return res.status(200).json({
            message: 'Login successful',
            token,
            user: {
                id: user._id,
                firstName: user.firstName,
                lastName: user.lastName,
                fullName: user.fullName,
                phone: user.phone,
                email: user.email,
                address: user.address || '',
                role: mapUserRole(user.role),
                createdAt: user.createdAt
            }
        });
    } catch (error) {
        console.error('Login failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.post('/auth/logout', verifyToken, async (req, res) => {
    try {
        if (!revokedTokensCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const now = new Date();
        const decoded = req.authUser || {};
        const jti = decoded?.jti;
        const exp = decoded?.exp;

        if (!jti) {
            return res.status(400).json({ message: 'Invalid token payload for logout' });
        }

        const expiresAt = typeof exp === 'number' ? new Date(exp * 1000) : new Date(now.getTime() + 7 * 24 * 3600 * 1000);
        await revokedTokensCollection.updateOne(
            { jti },
            {
                $set: {
                    jti,
                    userId: decoded?.sub ? String(decoded.sub) : null,
                    revokedAt: now,
                    expiresAt
                }
            },
            { upsert: true }
        );

        return res.status(200).json({ message: 'Logout successful' });
    } catch (error) {
        console.error('Logout failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.patch('/users/profile', verifyToken, async (req, res) => {
    try {
        if (!usersCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const userId = req.authUser?.sub;
        if (!userId || !ObjectId.isValid(userId)) {
            return res.status(401).json({ message: 'Invalid auth token payload' });
        }

        const {
            firstName,
            lastName,
            phone,
            email,
            address,
            currentPassword,
            newPassword
        } = req.body || {};

        const user = await usersCollection.findOne({ _id: new ObjectId(userId) });
        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }

        const updates = { updatedAt: new Date() };

        if (firstName !== undefined) updates.firstName = String(firstName).trim();
        if (lastName !== undefined) updates.lastName = String(lastName).trim();
        if (address !== undefined) updates.address = String(address).trim();

        if (updates.firstName || updates.lastName) {
            updates.fullName = `${updates.firstName || user.firstName} ${updates.lastName || user.lastName}`.trim();
        }

        if (email !== undefined) {
            const normalizedEmail = String(email).trim().toLowerCase();
            if (!normalizedEmail) {
                return res.status(400).json({ message: 'Email cannot be empty' });
            }
            const emailOwner = await usersCollection.findOne({
                email: normalizedEmail,
                _id: { $ne: new ObjectId(userId) }
            });
            if (emailOwner) {
                return res.status(409).json({ message: 'Email already in use' });
            }
            updates.email = normalizedEmail;
        }

        if (phone !== undefined) {
            const normalizedPhone = String(phone).trim();
            if (!normalizedPhone) {
                return res.status(400).json({ message: 'Phone cannot be empty' });
            }
            const phoneOwner = await usersCollection.findOne({
                phone: normalizedPhone,
                _id: { $ne: new ObjectId(userId) }
            });
            if (phoneOwner) {
                return res.status(409).json({ message: 'Phone already in use' });
            }
            updates.phone = normalizedPhone;
        }

        if (newPassword !== undefined) {
            if (!currentPassword) {
                return res.status(400).json({
                    message: 'currentPassword is required to set newPassword'
                });
            }
            const nextPlain = String(newPassword);
            if (nextPlain.length < 6) {
                return res.status(400).json({ message: 'New password must be at least 6 characters' });
            }
            const currentHash = crypto
                .createHash('sha256')
                .update(`${user.passwordSalt}:${String(currentPassword)}`)
                .digest('hex');

            if (currentHash !== user.passwordHash) {
                return res.status(401).json({ message: 'Current password is incorrect' });
            }

            const nextSalt = crypto.randomBytes(16).toString('hex');
            const nextHash = crypto
                .createHash('sha256')
                .update(`${nextSalt}:${nextPlain}`)
                .digest('hex');

            updates.passwordSalt = nextSalt;
            updates.passwordHash = nextHash;
        }

        const result = await usersCollection.findOneAndUpdate(
            { _id: new ObjectId(userId) },
            { $set: updates },
            { returnDocument: 'after' }
        );

        const updatedUser = result?.value || result;
        if (!updatedUser) {
            return res.status(404).json({ message: 'User not found after update' });
        }

        return res.status(200).json({
            message: 'Profile updated successfully',
            user: {
                id: updatedUser._id,
                firstName: updatedUser.firstName,
                lastName: updatedUser.lastName,
                fullName: updatedUser.fullName,
                phone: updatedUser.phone,
                email: updatedUser.email,
                address: updatedUser.address || '',
                role: mapUserRole(updatedUser.role),
                updatedAt: updatedUser.updatedAt
            }
        });
    } catch (error) {
        console.error('Profile update failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.post('/categories', async (req, res) => {
    try {
        if (!categoriesCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const { name, image, position } = req.body || {};

        if (!name || position === undefined) {
            return res.status(400).json({
                message: 'name and position are required'
            });
        }

        const normalizedName = String(name).trim();
        const normalizedImage = image != null ? String(image).trim() : '';
        const parsedPosition = Number(position);

        if (!normalizedName || Number.isNaN(parsedPosition)) {
            return res.status(400).json({
                message: 'Invalid category input values'
            });
        }

        const existing = await categoriesCollection.findOne({
            name: { $regex: `^${normalizedName}$`, $options: 'i' }
        });
        if (existing) {
            return res.status(409).json({ message: 'Category name already exists' });
        }

        const newCategory = {
            name: normalizedName,
            image: normalizedImage,
            position: parsedPosition,
            createdAt: new Date(),
            updatedAt: new Date()
        };

        const result = await categoriesCollection.insertOne(newCategory);

        return res.status(201).json({
            message: 'Category created successfully',
            category: {
                id: result.insertedId,
                ...newCategory
            }
        });
    } catch (error) {
        console.error('Create category failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.get('/categories', async (req, res) => {
    try {
        if (!categoriesCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const categories = await categoriesCollection
            .find({})
            .sort({ position: 1, createdAt: -1 })
            .toArray();

        return res.status(200).json(categories);
    } catch (error) {
        console.error('Get categories failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.get('/categories/:id', async (req, res) => {
    try {
        if (!categoriesCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const { id } = req.params;
        if (!ObjectId.isValid(id)) {
            return res.status(400).json({ message: 'Invalid category id' });
        }

        const category = await categoriesCollection.findOne({ _id: new ObjectId(id) });
        if (!category) {
            return res.status(404).json({ message: 'Category not found' });
        }

        return res.status(200).json(category);
    } catch (error) {
        console.error('Get category failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.patch('/categories/:id', async (req, res) => {
    try {
        if (!categoriesCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const { id } = req.params;
        if (!ObjectId.isValid(id)) {
            return res.status(400).json({ message: 'Invalid category id' });
        }

        const { name, image, position } = req.body || {};
        if (name === undefined && image === undefined && position === undefined) {
            return res.status(400).json({ message: 'At least one field is required to update' });
        }

        const updates = { updatedAt: new Date() };

        if (name !== undefined) {
            const normalizedName = String(name).trim();
            if (!normalizedName) {
                return res.status(400).json({ message: 'name cannot be empty' });
            }
            const sameName = await categoriesCollection.findOne({
                name: { $regex: `^${normalizedName}$`, $options: 'i' },
                _id: { $ne: new ObjectId(id) }
            });
            if (sameName) {
                return res.status(409).json({ message: 'Category name already exists' });
            }
            updates.name = normalizedName;
        }

        if (image !== undefined) {
            const normalizedImage = String(image).trim();
            updates.image = normalizedImage;
        }

        if (position !== undefined) {
            const parsedPosition = Number(position);
            if (Number.isNaN(parsedPosition)) {
                return res.status(400).json({ message: 'position must be a number' });
            }
            updates.position = parsedPosition;
        }

        const result = await categoriesCollection.findOneAndUpdate(
            { _id: new ObjectId(id) },
            { $set: updates },
            { returnDocument: 'after' }
        );

        const updatedCategory = result?.value || result;
        if (!updatedCategory) {
            return res.status(404).json({ message: 'Category not found' });
        }

        return res.status(200).json({
            message: 'Category updated successfully',
            category: updatedCategory
        });
    } catch (error) {
        console.error('Update category failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.delete('/categories/:id', async (req, res) => {
    try {
        if (!categoriesCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const { id } = req.params;
        if (!ObjectId.isValid(id)) {
            return res.status(400).json({ message: 'Invalid category id' });
        }

        const result = await categoriesCollection.deleteOne({ _id: new ObjectId(id) });
        if (!result.deletedCount) {
            return res.status(404).json({ message: 'Category not found' });
        }

        return res.status(200).json({ message: 'Category deleted successfully' });
    } catch (error) {
        console.error('Delete category failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.post('/accessories', async (req, res) => {
    try {
        if (!accessoriesCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const {
            id,
            name,
            category_id,
            short_des,
            description,
            price,
            discount,
            status,
            color,
            image
        } = req.body || {};

        const missing = [];
        if (!name) missing.push('name');
        if (!category_id) missing.push('category_id');
        if (!short_des) missing.push('short_des');
        if (!description) missing.push('description');
        if (price === undefined) missing.push('price');
        if (discount === undefined) missing.push('discount');
        if (!status) missing.push('status');
        if (!color) missing.push('color');
        if (!image) missing.push('image');

        if (missing.length) {
            return res.status(400).json({ message: 'Missing required fields', missingFields: missing });
        }

        if (!ObjectId.isValid(String(category_id))) {
            return res.status(400).json({ message: 'category_id must be a valid ObjectId string' });
        }

        const parsedPrice = Number(price);
        const parsedDiscount = Number(discount);
        if (Number.isNaN(parsedPrice) || parsedPrice < 0) {
            return res.status(400).json({ message: 'price must be a non-negative number' });
        }
        if (Number.isNaN(parsedDiscount) || parsedDiscount < 0 || parsedDiscount > 100) {
            return res.status(400).json({ message: 'discount must be a number between 0 and 100' });
        }

        const normalizedStatus = String(status).trim().toLowerCase();
        const allowedStatuses = ['active', 'inactive', 'out_of_stock'];
        if (!allowedStatuses.includes(normalizedStatus)) {
            return res.status(400).json({
                message: `status must be one of: ${allowedStatuses.join(', ')}`
            });
        }

        const itemId = String(id || makeAccessoryId(name)).trim();
        const idOwner = await accessoriesCollection.findOne({ itemId });
        if (idOwner) {
            return res.status(409).json({ message: 'Accessory id already exists' });
        }

        const doc = {
            itemId,
            name: String(name).trim(),
            category_id: new ObjectId(String(category_id)),
            short_des: String(short_des).trim(),
            description: String(description).trim(),
            price: parsedPrice,
            discount: parsedDiscount,
            status: normalizedStatus,
            color: String(color).trim(),
            image: String(image).trim(),
            createdAt: new Date(),
            updatedAt: new Date()
        };

        const result = await accessoriesCollection.insertOne(doc);
        return res.status(201).json({
            message: 'Accessory created successfully',
            accessory: {
                id: result.insertedId,
                ...doc,
                category_id: String(doc.category_id)
            }
        });
    } catch (error) {
        console.error('Create accessory failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.get('/accessories', async (req, res) => {
    try {
        if (!accessoriesCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const {
            q,
            category_id,
            status,
            color,
            min_price,
            max_price,
            has_discount,
            page = 1,
            limit = 20,
            sort_by = 'createdAt',
            sort_order = 'desc'
        } = req.query;

        const query = {};

        if (q) {
            const safe = escapeRegex(String(q).trim());
            query.$or = [
                { name: { $regex: safe, $options: 'i' } },
                { short_des: { $regex: safe, $options: 'i' } },
                { description: { $regex: safe, $options: 'i' } }
            ];
        }

        if (category_id) {
            if (!ObjectId.isValid(String(category_id))) {
                return res.status(400).json({ message: 'Invalid category_id filter' });
            }
            query.category_id = new ObjectId(String(category_id));
        }

        if (status) {
            query.status = String(status).trim().toLowerCase();
        }

        if (color) {
            query.color = { $regex: `^${escapeRegex(String(color).trim())}$`, $options: 'i' };
        }

        const minPriceNum = min_price !== undefined ? Number(min_price) : undefined;
        const maxPriceNum = max_price !== undefined ? Number(max_price) : undefined;
        if ((min_price !== undefined && Number.isNaN(minPriceNum)) || (max_price !== undefined && Number.isNaN(maxPriceNum))) {
            return res.status(400).json({ message: 'min_price/max_price must be numbers' });
        }
        if (minPriceNum !== undefined || maxPriceNum !== undefined) {
            query.price = {};
            if (minPriceNum !== undefined) query.price.$gte = minPriceNum;
            if (maxPriceNum !== undefined) query.price.$lte = maxPriceNum;
        }

        if (has_discount !== undefined) {
            const hasDiscountBool = String(has_discount).toLowerCase() === 'true';
            query.discount = hasDiscountBool ? { $gt: 0 } : { $eq: 0 };
        }

        const allowedSortFields = ['createdAt', 'updatedAt', 'price', 'discount', 'name'];
        const sortField = allowedSortFields.includes(String(sort_by)) ? String(sort_by) : 'createdAt';
        const sortDirection = String(sort_order).toLowerCase() === 'asc' ? 1 : -1;

        const parsedPage = Math.max(1, Number(page) || 1);
        const parsedLimit = Math.min(100, Math.max(1, Number(limit) || 20));
        const skip = (parsedPage - 1) * parsedLimit;

        const [items, total] = await Promise.all([
            accessoriesCollection
                .find(query)
                .sort({ [sortField]: sortDirection })
                .skip(skip)
                .limit(parsedLimit)
                .toArray(),
            accessoriesCollection.countDocuments(query)
        ]);

        const mapped = items.map((item) => ({
            ...item,
            category_id: String(item.category_id)
        }));

        return res.status(200).json({
            data: mapped,
            pagination: {
                total,
                page: parsedPage,
                limit: parsedLimit,
                totalPages: Math.ceil(total / parsedLimit)
            }
        });
    } catch (error) {
        console.error('Get accessories failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.get('/accessories/:id', async (req, res) => {
    try {
        if (!accessoriesCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const { id } = req.params;
        const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { itemId: id };

        const item = await accessoriesCollection.findOne(query);
        if (!item) {
            return res.status(404).json({ message: 'Accessory not found' });
        }

        return res.status(200).json({
            ...item,
            category_id: String(item.category_id)
        });
    } catch (error) {
        console.error('Get accessory failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.patch('/accessories/:id', async (req, res) => {
    try {
        if (!accessoriesCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const { id } = req.params;
        const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { itemId: id };

        const {
            itemId,
            name,
            category_id,
            short_des,
            description,
            price,
            discount,
            status,
            color,
            image
        } = req.body || {};

        if (
            itemId === undefined &&
            name === undefined &&
            category_id === undefined &&
            short_des === undefined &&
            description === undefined &&
            price === undefined &&
            discount === undefined &&
            status === undefined &&
            color === undefined
        ) {
            return res.status(400).json({ message: 'At least one field is required to update' });
        }

        const updates = { updatedAt: new Date() };

        if (itemId !== undefined) {
            const normalizedItemId = String(itemId).trim();
            if (!normalizedItemId) {
                return res.status(400).json({ message: 'itemId cannot be empty' });
            }
            const sameId = await accessoriesCollection.findOne({
                itemId: normalizedItemId,
                ...((ObjectId.isValid(id) && { _id: { $ne: new ObjectId(id) } }))
            });
            if (sameId) {
                return res.status(409).json({ message: 'Accessory id already exists' });
            }
            updates.itemId = normalizedItemId;
        }

        if (name !== undefined) updates.name = String(name).trim();
        if (short_des !== undefined) updates.short_des = String(short_des).trim();
        if (description !== undefined) updates.description = String(description).trim();
        if (color !== undefined) updates.color = String(color).trim();
        if (image !== undefined) updates.image = String(image).trim();

        if (category_id !== undefined) {
            if (!ObjectId.isValid(String(category_id))) {
                return res.status(400).json({ message: 'category_id must be a valid ObjectId string' });
            }
            updates.category_id = new ObjectId(String(category_id));
        }

        if (price !== undefined) {
            const parsedPrice = Number(price);
            if (Number.isNaN(parsedPrice) || parsedPrice < 0) {
                return res.status(400).json({ message: 'price must be a non-negative number' });
            }
            updates.price = parsedPrice;
        }

        if (discount !== undefined) {
            const parsedDiscount = Number(discount);
            if (Number.isNaN(parsedDiscount) || parsedDiscount < 0 || parsedDiscount > 100) {
                return res.status(400).json({ message: 'discount must be a number between 0 and 100' });
            }
            updates.discount = parsedDiscount;
        }

        if (status !== undefined) {
            const normalizedStatus = String(status).trim().toLowerCase();
            const allowedStatuses = ['active', 'inactive', 'out_of_stock'];
            if (!allowedStatuses.includes(normalizedStatus)) {
                return res.status(400).json({
                    message: `status must be one of: ${allowedStatuses.join(', ')}`
                });
            }
            updates.status = normalizedStatus;
        }

        const result = await accessoriesCollection.findOneAndUpdate(
            query,
            { $set: updates },
            { returnDocument: 'after' }
        );

        const updated = result?.value || result;
        if (!updated) {
            return res.status(404).json({ message: 'Accessory not found' });
        }

        return res.status(200).json({
            message: 'Accessory updated successfully',
            accessory: {
                ...updated,
                category_id: String(updated.category_id)
            }
        });
    } catch (error) {
        console.error('Update accessory failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.delete('/accessories/:id', async (req, res) => {
    try {
        if (!accessoriesCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const { id } = req.params;
        const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { itemId: id };
        const result = await accessoriesCollection.deleteOne(query);

        if (!result.deletedCount) {
            return res.status(404).json({ message: 'Accessory not found' });
        }

        return res.status(200).json({ message: 'Accessory deleted successfully' });
    } catch (error) {
        console.error('Delete accessory failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.post('/admin/dogs-for-sale', verifyToken, requireAdmin, async (req, res) => {
    try {
        if (!dogsForSaleCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }
        const {
            itemId,
            name,
            breed,
            ageMonths,
            gender,
            price,
            image,
            short_des,
            description,
            vaccinated,
            color,
            location,
            status,
            stock
        } = req.body || {};
        const missing = [];
        if (!name) missing.push('name');
        if (!breed) missing.push('breed');
        if (ageMonths === undefined) missing.push('ageMonths');
        if (!gender) missing.push('gender');
        if (price === undefined) missing.push('price');
        if (!image) missing.push('image');
        if (!short_des) missing.push('short_des');
        if (!description) missing.push('description');
        if (!location) missing.push('location');
        if (!status) missing.push('status');
        if (stock === undefined) missing.push('stock');
        if (missing.length) {
            return res.status(400).json({ message: 'Missing required fields', missingFields: missing });
        }
        const parsedPrice = Number(price);
        const parsedAgeMonths = Number(ageMonths);
        const parsedStock = Math.max(0, parsePositiveInt(stock, 1));
        if (Number.isNaN(parsedPrice) || parsedPrice < 0) {
            return res.status(400).json({ message: 'price must be a non-negative number' });
        }
        if (Number.isNaN(parsedAgeMonths) || parsedAgeMonths < 0) {
            return res.status(400).json({ message: 'ageMonths must be a non-negative number' });
        }
        const normalizedStatus = String(status).trim().toLowerCase();
        const allowedStatuses = ['active', 'inactive', 'sold'];
        if (!allowedStatuses.includes(normalizedStatus)) {
            return res.status(400).json({ message: `status must be one of: ${allowedStatuses.join(', ')}` });
        }
        const normalizedItemId = String(itemId || `dog-${crypto.randomBytes(3).toString('hex')}`).trim();
        const existing = await dogsForSaleCollection.findOne({ itemId: normalizedItemId });
        if (existing) {
            return res.status(409).json({ message: 'Dog listing id already exists' });
        }
        const doc = {
            itemId: normalizedItemId,
            name: String(name).trim(),
            breed: String(breed).trim(),
            ageMonths: parsedAgeMonths,
            gender: String(gender).trim(),
            price: parsedPrice,
            image: String(image).trim(),
            short_des: String(short_des).trim(),
            description: String(description).trim(),
            vaccinated: Boolean(vaccinated),
            color: String(color || '').trim(),
            location: String(location).trim(),
            status: normalizedStatus,
            stock: parsedStock,
            createdAt: new Date(),
            updatedAt: new Date()
        };
        const result = await dogsForSaleCollection.insertOne(doc);
        return res.status(201).json({ message: 'Dog listing created successfully', dog: serializeDogForSale({ ...doc, _id: result.insertedId }) });
    } catch (error) {
        console.error('Create dog listing failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.get('/dogs-for-sale', async (req, res) => {
    try {
        if (!dogsForSaleCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }
        const { status, q, limit = 30 } = req.query;
        const parsedLimit = Math.min(100, Math.max(1, Number(limit) || 30));
        const query = {};
        if (status) query.status = String(status).trim().toLowerCase();
        if (q) {
            const safe = escapeRegex(String(q).trim());
            query.$or = [
                { name: { $regex: safe, $options: 'i' } },
                { breed: { $regex: safe, $options: 'i' } },
                { short_des: { $regex: safe, $options: 'i' } },
                { description: { $regex: safe, $options: 'i' } }
            ];
        }
        const dogs = await dogsForSaleCollection.find(query).sort({ createdAt: -1 }).limit(parsedLimit).toArray();
        return res.status(200).json({ data: dogs.map(serializeDogForSale) });
    } catch (error) {
        console.error('List dogs for sale failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.get('/cart', verifyToken, async (req, res) => {
    try {
        if (!cartsCollection || !accessoriesCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const userId = req.authUser?.sub;
        if (!userId || !ObjectId.isValid(userId)) {
            return res.status(401).json({ message: 'Invalid auth token payload' });
        }

        const cart = await getOrCreateUserCart(userId);
        const { items, summary } = await buildCartDetails(cart.items || []);

        return res.status(200).json({
            cartId: String(cart._id),
            userId,
            items,
            summary
        });
    } catch (error) {
        console.error('Get cart failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.post('/cart/items', verifyToken, async (req, res) => {
    try {
        if (!cartsCollection || !accessoriesCollection || !dogsForSaleCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const userId = req.authUser?.sub;
        if (!userId || !ObjectId.isValid(userId)) {
            return res.status(401).json({ message: 'Invalid auth token payload' });
        }

        const { productId, productType = 'accessory', quantity = 1 } = req.body || {};
        if (!productId) {
            return res.status(400).json({ message: 'productId is required' });
        }

        const product = await resolveCatalogProduct(productType, productId);
        if (!product) {
            return res.status(404).json({ message: 'Product not found' });
        }

        if (product.status !== 'active' || (product.quantityLimit !== null && product.quantityLimit < 1)) {
            return res.status(400).json({ message: `${product.name} is not purchasable right now` });
        }

        const qty = parsePositiveInt(quantity, 1);
        const cart = await getOrCreateUserCart(userId);
        const currentItems = [...(cart.items || [])];

        const idx = currentItems.findIndex(
            (item) => String(item.productType || 'accessory') === product.productType && String(item.productId || item.accessoryId) === product.productId
        );
        const nextQuantity = idx === -1 ? qty : parsePositiveInt(currentItems[idx].quantity + qty, 1);
        if (product.quantityLimit !== null && nextQuantity > product.quantityLimit) {
            return res.status(400).json({ message: `Only ${product.quantityLimit} available for ${product.name}` });
        }
        if (idx === -1) {
            currentItems.push({ productType: product.productType, productId: product.productId, quantity: qty });
        } else {
            currentItems[idx].quantity = nextQuantity;
        }

        await cartsCollection.updateOne(
            { _id: cart._id },
            { $set: { items: currentItems, updatedAt: new Date() } }
        );

        const { items, summary } = await buildCartDetails(currentItems);
        return res.status(200).json({
            message: 'Item added to cart',
            items,
            summary
        });
    } catch (error) {
        console.error('Add to cart failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.patch('/cart/items/:productId', verifyToken, async (req, res) => {
    try {
        if (!cartsCollection || !accessoriesCollection || !dogsForSaleCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const userId = req.authUser?.sub;
        if (!userId || !ObjectId.isValid(userId)) {
            return res.status(401).json({ message: 'Invalid auth token payload' });
        }

        const { productId } = req.params;
        const { quantity, productType = 'accessory' } = req.body || {};
        const qty = Number(quantity);
        if (Number.isNaN(qty)) {
            return res.status(400).json({ message: 'quantity must be a number' });
        }

        const product = await resolveCatalogProduct(productType, productId);
        if (!product) {
            return res.status(404).json({ message: 'Product not found' });
        }

        const cart = await getOrCreateUserCart(userId);
        const currentItems = [...(cart.items || [])];
        const idx = currentItems.findIndex(
            (item) => String(item.productType || 'accessory') === product.productType && String(item.productId || item.accessoryId) === product.productId
        );
        if (idx === -1) {
            return res.status(404).json({ message: 'Item not found in cart' });
        }

        if (qty <= 0) {
            currentItems.splice(idx, 1);
        } else {
            if (product.quantityLimit !== null && qty > product.quantityLimit) {
                return res.status(400).json({ message: `Only ${product.quantityLimit} available for ${product.name}` });
            }
            currentItems[idx].quantity = parsePositiveInt(qty, 1);
        }

        await cartsCollection.updateOne(
            { _id: cart._id },
            { $set: { items: currentItems, updatedAt: new Date() } }
        );

        const { items, summary } = await buildCartDetails(currentItems);
        return res.status(200).json({
            message: 'Cart item updated',
            items,
            summary
        });
    } catch (error) {
        console.error('Update cart item failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.delete('/cart/items/:productId', verifyToken, async (req, res) => {
    try {
        if (!cartsCollection || !accessoriesCollection || !dogsForSaleCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const userId = req.authUser?.sub;
        if (!userId || !ObjectId.isValid(userId)) {
            return res.status(401).json({ message: 'Invalid auth token payload' });
        }

        const { productId } = req.params;
        const productType = String(req.query.productType || 'accessory');
        const product = await resolveCatalogProduct(productType, productId);
        if (!product) {
            return res.status(404).json({ message: 'Product not found' });
        }

        const cart = await getOrCreateUserCart(userId);
        const currentItems = (cart.items || []).filter(
            (item) => !(String(item.productType || 'accessory') === product.productType && String(item.productId || item.accessoryId) === product.productId)
        );

        await cartsCollection.updateOne(
            { _id: cart._id },
            { $set: { items: currentItems, updatedAt: new Date() } }
        );

        const { items, summary } = await buildCartDetails(currentItems);
        return res.status(200).json({
            message: 'Item removed from cart',
            items,
            summary
        });
    } catch (error) {
        console.error('Remove cart item failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.delete('/cart', verifyToken, async (req, res) => {
    try {
        if (!cartsCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const userId = req.authUser?.sub;
        if (!userId || !ObjectId.isValid(userId)) {
            return res.status(401).json({ message: 'Invalid auth token payload' });
        }

        const cart = await getOrCreateUserCart(userId);
        await cartsCollection.updateOne(
            { _id: cart._id },
            { $set: { items: [], updatedAt: new Date() } }
        );

        return res.status(200).json({ message: 'Cart cleared' });
    } catch (error) {
        console.error('Clear cart failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.post('/checkout', verifyToken, async (req, res) => {
    try {
        if (!cartsCollection || !ordersCollection || !usersCollection || !dogsForSaleCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const userId = req.authUser?.sub;
        if (!userId || !ObjectId.isValid(userId)) {
            return res.status(401).json({ message: 'Invalid auth token payload' });
        }

        const user = await usersCollection.findOne({ _id: new ObjectId(userId) });
        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }

        const cart = await getOrCreateUserCart(userId);
        const { items, summary } = await buildCartDetails(cart.items || []);
        if (!items.length) {
            return res.status(400).json({ message: 'Cart is empty' });
        }

        for (const item of items) {
            if (item.status !== 'active') {
                return res.status(400).json({
                    message: `Product is not purchasable: ${item.name}`
                });
            }
        }

        const {
            shippingAddress,
            phone,
            paymentMethod = 'COD',
            note = ''
        } = req.body || {};

        const shippingFee = summary.total >= 5000 ? 0 : 120;
        const grandTotal = summary.total + shippingFee;

        const orderNumber = `ORD-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
        const orderDoc = {
            orderNumber,
            userId: new ObjectId(userId),
            customer: {
                firstName: user.firstName,
                lastName: user.lastName,
                fullName: user.fullName,
                email: user.email,
                phone: String(phone || user.phone || '').trim(),
                address: String(shippingAddress || user.address || '').trim()
            },
            items,
            amounts: {
                subtotal: summary.subtotal,
                discountTotal: summary.discountTotal,
                shippingFee,
                total: grandTotal
            },
            payment: {
                method: String(paymentMethod),
                status: 'pending'
            },
            orderStatus: 'pending',
            note: String(note || '').trim(),
            timeline: [
                { status: 'pending', at: new Date(), text: 'Order placed' }
            ],
            createdAt: new Date(),
            updatedAt: new Date()
        };

        const insertOrder = await ordersCollection.insertOne(orderDoc);

        for (const item of items) {
            if (item.productType === 'dog') {
                await dogsForSaleCollection.updateOne(
                    { _id: new ObjectId(item.productId) },
                    {
                        $inc: { stock: -item.quantity },
                        $set: { updatedAt: new Date() }
                    }
                );
                const updatedDog = await dogsForSaleCollection.findOne({ _id: new ObjectId(item.productId) });
                if (updatedDog && Number(updatedDog.stock) <= 0) {
                    await dogsForSaleCollection.updateOne(
                        { _id: updatedDog._id },
                        { $set: { status: 'sold', updatedAt: new Date(), stock: 0 } }
                    );
                }
            }
        }

        await cartsCollection.updateOne(
            { _id: cart._id },
            { $set: { items: [], updatedAt: new Date() } }
        );

        return res.status(201).json({
            message: 'Checkout completed, order created',
            order: {
                id: insertOrder.insertedId,
                orderNumber: orderDoc.orderNumber,
                orderStatus: orderDoc.orderStatus,
                amounts: orderDoc.amounts,
                itemsCount: summary.itemsCount,
                createdAt: orderDoc.createdAt
            }
        });
    } catch (error) {
        console.error('Checkout failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.get('/orders', verifyToken, async (req, res) => {
    try {
        if (!ordersCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const userId = req.authUser?.sub;
        if (!userId || !ObjectId.isValid(userId)) {
            return res.status(401).json({ message: 'Invalid auth token payload' });
        }

        const {
            status,
            page = 1,
            limit = 20,
            sort_order = 'desc'
        } = req.query;

        const query = { userId: new ObjectId(userId) };
        if (status) query.orderStatus = String(status).trim().toLowerCase();

        const parsedPage = Math.max(1, Number(page) || 1);
        const parsedLimit = Math.min(100, Math.max(1, Number(limit) || 20));
        const skip = (parsedPage - 1) * parsedLimit;
        const sortDirection = String(sort_order).toLowerCase() === 'asc' ? 1 : -1;

        const [orders, total] = await Promise.all([
            ordersCollection
                .find(query)
                .sort({ createdAt: sortDirection })
                .skip(skip)
                .limit(parsedLimit)
                .toArray(),
            ordersCollection.countDocuments(query)
        ]);

        return res.status(200).json({
            data: orders,
            pagination: {
                total,
                page: parsedPage,
                limit: parsedLimit,
                totalPages: Math.ceil(total / parsedLimit)
            }
        });
    } catch (error) {
        console.error('Get orders failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.get('/orders/:id', verifyToken, async (req, res) => {
    try {
        if (!ordersCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const userId = req.authUser?.sub;
        if (!userId || !ObjectId.isValid(userId)) {
            return res.status(401).json({ message: 'Invalid auth token payload' });
        }

        const { id } = req.params;
        const query = ObjectId.isValid(id)
            ? { _id: new ObjectId(id), userId: new ObjectId(userId) }
            : { orderNumber: id, userId: new ObjectId(userId) };

        const order = await ordersCollection.findOne(query);
        if (!order) {
            return res.status(404).json({ message: 'Order not found' });
        }

        return res.status(200).json(order);
    } catch (error) {
        console.error('Get order failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.patch('/orders/:id/cancel', verifyToken, async (req, res) => {
    try {
        if (!ordersCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const userId = req.authUser?.sub;
        if (!userId || !ObjectId.isValid(userId)) {
            return res.status(401).json({ message: 'Invalid auth token payload' });
        }

        const { id } = req.params;
        const query = ObjectId.isValid(id)
            ? { _id: new ObjectId(id), userId: new ObjectId(userId) }
            : { orderNumber: id, userId: new ObjectId(userId) };

        const order = await ordersCollection.findOne(query);
        if (!order) {
            return res.status(404).json({ message: 'Order not found' });
        }

        const cancellableStatuses = ['pending', 'confirmed'];
        if (!cancellableStatuses.includes(order.orderStatus)) {
            return res.status(400).json({ message: 'Order cannot be cancelled at current status' });
        }

        const now = new Date();
        await ordersCollection.updateOne(query, {
            $set: { orderStatus: 'cancelled', updatedAt: now },
            $push: { timeline: { status: 'cancelled', at: now, text: 'Cancelled by customer' } }
        });

        return res.status(200).json({ message: 'Order cancelled successfully' });
    } catch (error) {
        console.error('Cancel order failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.get('/admin/orders', verifyToken, requireAdmin, async (req, res) => {
    try {
        if (!ordersCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const {
            status,
            q,
            page = 1,
            limit = 30
        } = req.query;

        const query = {};
        if (status) query.orderStatus = String(status).trim().toLowerCase();
        if (q) {
            const safe = escapeRegex(String(q).trim());
            query.$or = [
                { orderNumber: { $regex: safe, $options: 'i' } },
                { 'customer.fullName': { $regex: safe, $options: 'i' } },
                { 'customer.phone': { $regex: safe, $options: 'i' } }
            ];
        }

        const parsedPage = Math.max(1, Number(page) || 1);
        const parsedLimit = Math.min(100, Math.max(1, Number(limit) || 30));
        const skip = (parsedPage - 1) * parsedLimit;

        const [orders, total] = await Promise.all([
            ordersCollection.find(query).sort({ createdAt: -1 }).skip(skip).limit(parsedLimit).toArray(),
            ordersCollection.countDocuments(query)
        ]);

        return res.status(200).json({
            data: orders,
            pagination: {
                total,
                page: parsedPage,
                limit: parsedLimit,
                totalPages: Math.ceil(total / parsedLimit)
            }
        });
    } catch (error) {
        console.error('Admin get orders failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.get('/admin/orders/:id', verifyToken, requireAdmin, async (req, res) => {
    try {
        if (!ordersCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const { id } = req.params;
        const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { orderNumber: id };
        const order = await ordersCollection.findOne(query);
        if (!order) {
            return res.status(404).json({ message: 'Order not found' });
        }

        return res.status(200).json(order);
    } catch (error) {
        console.error('Admin get order failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.patch('/admin/orders/:id', verifyToken, requireAdmin, async (req, res) => {
    try {
        if (!ordersCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const { id } = req.params;
        const { adminNote, paymentStatus } = req.body || {};

        if (adminNote === undefined && paymentStatus === undefined) {
            return res.status(400).json({
                message: 'Provide adminNote and/or paymentStatus'
            });
        }

        const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { orderNumber: id };
        const now = new Date();
        const $set = { updatedAt: now };

        if (adminNote !== undefined) {
            $set.adminNote = String(adminNote).trim();
        }

        if (paymentStatus !== undefined) {
            const ps = String(paymentStatus).trim().toLowerCase();
            const allowedPayment = ['pending', 'paid', 'failed', 'refunded'];
            if (!allowedPayment.includes(ps)) {
                return res.status(400).json({
                    message: `paymentStatus must be one of: ${allowedPayment.join(', ')}`
                });
            }
            $set['payment.status'] = ps;
        }

        const updateResult = await ordersCollection.findOneAndUpdate(
            query,
            { $set },
            { returnDocument: 'after' }
        );

        const updated = updateResult?.value || updateResult;
        if (!updated) {
            return res.status(404).json({ message: 'Order not found' });
        }

        return res.status(200).json({
            message: 'Order updated',
            order: updated
        });
    } catch (error) {
        console.error('Admin patch order failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.get('/admin/users', verifyToken, requireAdmin, async (req, res) => {
    try {
        if (!usersCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const {
            q,
            role,
            page = 1,
            limit = 20,
            sort_order = 'desc'
        } = req.query;

        const query = {};
        if (role === 'admin' || role === 'user' || role === 'doctor') {
            query.role = role;
        }

        if (q) {
            const safe = escapeRegex(String(q).trim());
            query.$or = [
                { email: { $regex: safe, $options: 'i' } },
                { phone: { $regex: safe, $options: 'i' } },
                { fullName: { $regex: safe, $options: 'i' } },
                { firstName: { $regex: safe, $options: 'i' } },
                { lastName: { $regex: safe, $options: 'i' } }
            ];
        }

        const parsedPage = Math.max(1, Number(page) || 1);
        const parsedLimit = Math.min(100, Math.max(1, Number(limit) || 20));
        const skip = (parsedPage - 1) * parsedLimit;
        const sortDirection = String(sort_order).toLowerCase() === 'asc' ? 1 : -1;

        const projection = {
            passwordHash: 0,
            passwordSalt: 0
        };

        const [rows, total] = await Promise.all([
            usersCollection
                .find(query, { projection })
                .sort({ createdAt: sortDirection })
                .skip(skip)
                .limit(parsedLimit)
                .toArray(),
            usersCollection.countDocuments(query)
        ]);

        const data = rows.map((u) => ({
            id: String(u._id),
            firstName: u.firstName,
            lastName: u.lastName,
            fullName: u.fullName,
            phone: u.phone,
            email: u.email,
            address: u.address || '',
            role: mapUserRole(u.role),
            createdAt: u.createdAt,
            updatedAt: u.updatedAt
        }));

        return res.status(200).json({
            data,
            pagination: {
                total,
                page: parsedPage,
                limit: parsedLimit,
                totalPages: Math.ceil(total / parsedLimit)
            }
        });
    } catch (error) {
        console.error('Admin get users failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.post('/admin/users', verifyToken, requireAdmin, async (req, res) => {
    try {
        if (!usersCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const {
            firstName,
            lastName,
            phone,
            email,
            address,
            password
        } = req.body || {};

        const missingFields = [];
        if (!firstName) missingFields.push('firstName');
        if (!lastName) missingFields.push('lastName');
        if (!phone) missingFields.push('phone');
        if (!email) missingFields.push('email');
        if (!password) missingFields.push('password');

        if (missingFields.length) {
            return res.status(400).json({
                message: 'Missing required fields',
                missingFields
            });
        }

        const normalizedEmail = String(email).trim().toLowerCase();
        const normalizedPhone = String(phone).trim();

        const existingUser = await usersCollection.findOne({
            $or: [{ email: normalizedEmail }, { phone: normalizedPhone }]
        });

        if (existingUser) {
            return res.status(409).json({
                message: 'User already exists with this email or phone'
            });
        }

        const passwordSalt = crypto.randomBytes(16).toString('hex');
        const passwordHash = crypto
            .createHash('sha256')
            .update(`${passwordSalt}:${String(password)}`)
            .digest('hex');

        const newUser = {
            firstName: String(firstName).trim(),
            lastName: String(lastName).trim(),
            fullName: `${String(firstName).trim()} ${String(lastName).trim()}`.trim(),
            phone: normalizedPhone,
            email: normalizedEmail,
            address: address ? String(address).trim() : '',
            role: 'admin',
            passwordHash,
            passwordSalt,
            createdAt: new Date(),
            updatedAt: new Date()
        };

        const result = await usersCollection.insertOne(newUser);

        return res.status(201).json({
            message: 'Admin user created successfully',
            user: {
                id: String(result.insertedId),
                firstName: newUser.firstName,
                lastName: newUser.lastName,
                fullName: newUser.fullName,
                phone: newUser.phone,
                email: newUser.email,
                address: newUser.address,
                role: newUser.role,
                createdAt: newUser.createdAt
            }
        });
    } catch (error) {
        console.error('Admin create user failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.patch('/admin/users/:id', verifyToken, requireAdmin, async (req, res) => {
    try {
        if (!usersCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const { id } = req.params;
        if (!ObjectId.isValid(id)) {
            return res.status(400).json({ message: 'Invalid user id' });
        }

        const { role } = req.body || {};
        if (role !== 'admin' && role !== 'user' && role !== 'doctor') {
            return res.status(400).json({ message: 'role must be "admin", "user", or "doctor"' });
        }

        const target = await usersCollection.findOne({ _id: new ObjectId(id) });
        if (!target) {
            return res.status(404).json({ message: 'User not found' });
        }

        const currentRole = mapUserRole(target.role);
        if (currentRole === role) {
            return res.status(200).json({
                message: 'No changes',
                user: {
                    id: String(target._id),
                    firstName: target.firstName,
                    lastName: target.lastName,
                    fullName: target.fullName,
                    phone: target.phone,
                    email: target.email,
                    address: target.address || '',
                    role: currentRole,
                    updatedAt: target.updatedAt
                }
            });
        }

        if (currentRole === 'admin' && role !== 'admin') {
            const adminCount = await usersCollection.countDocuments({ role: 'admin' });
            if (adminCount <= 1) {
                return res.status(400).json({ message: 'Cannot remove the last admin' });
            }
        }

        const now = new Date();
        const result = await usersCollection.findOneAndUpdate(
            { _id: new ObjectId(id) },
            { $set: { role, updatedAt: now } },
            { returnDocument: 'after', projection: { passwordHash: 0, passwordSalt: 0 } }
        );

        const updated = result?.value || result;
        if (!updated) {
            return res.status(404).json({ message: 'User not found' });
        }

        if (mapUserRole(updated.role) === 'doctor') {
            await ensureDoctorProfileForUserId(String(updated._id));
        } else if (doctorProfilesCollection) {
            await doctorProfilesCollection.updateOne(
                { userId: new ObjectId(id) },
                { $set: { isActive: false, updatedAt: now } }
            );
        }

        return res.status(200).json({
            message: 'User updated successfully',
            user: {
                id: String(updated._id),
                firstName: updated.firstName,
                lastName: updated.lastName,
                fullName: updated.fullName,
                phone: updated.phone,
                email: updated.email,
                address: updated.address || '',
                role: mapUserRole(updated.role),
                updatedAt: updated.updatedAt
            }
        });
    } catch (error) {
        console.error('Admin update user failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.delete('/admin/users/:id', verifyToken, requireAdmin, async (req, res) => {
    try {
        if (!usersCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const { id } = req.params;
        if (!ObjectId.isValid(id)) {
            return res.status(400).json({ message: 'Invalid user id' });
        }

        const actorId = req.authUser?.sub ? String(req.authUser.sub) : '';
        if (actorId && actorId === id) {
            return res.status(400).json({ message: 'You cannot delete your own account' });
        }

        const target = await usersCollection.findOne({ _id: new ObjectId(id) });
        if (!target) {
            return res.status(404).json({ message: 'User not found' });
        }

        const targetIsAdmin = target.role === 'admin';
        if (targetIsAdmin) {
            const adminCount = await usersCollection.countDocuments({ role: 'admin' });
            if (adminCount <= 1) {
                return res.status(400).json({ message: 'Cannot delete the last admin' });
            }
        }

        const deleteResult = await usersCollection.deleteOne({ _id: new ObjectId(id) });
        if (!deleteResult.deletedCount) {
            return res.status(404).json({ message: 'User not found' });
        }

        if (cartsCollection) {
            await cartsCollection.deleteMany({ userId: new ObjectId(id) });
        }

        return res.status(200).json({
            message: 'User deleted successfully',
            id
        });
    } catch (error) {
        console.error('Admin delete user failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.patch('/admin/orders/:id/status', verifyToken, requireAdmin, async (req, res) => {
    try {
        if (!ordersCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const { id } = req.params;
        const { status } = req.body || {};
        const nextStatus = String(status || '').trim().toLowerCase();
        const allowed = ['pending', 'confirmed', 'packed', 'shipped', 'delivered', 'cancelled'];

        if (!allowed.includes(nextStatus)) {
            return res.status(400).json({ message: `status must be one of: ${allowed.join(', ')}` });
        }

        const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { orderNumber: id };
        const now = new Date();
        const updateResult = await ordersCollection.findOneAndUpdate(
            query,
            {
                $set: { orderStatus: nextStatus, updatedAt: now },
                $push: { timeline: { status: nextStatus, at: now, text: `Updated by admin to ${nextStatus}` } }
            },
            { returnDocument: 'after' }
        );

        const updated = updateResult?.value || updateResult;
        if (!updated) {
            return res.status(404).json({ message: 'Order not found' });
        }

        return res.status(200).json({
            message: 'Order status updated',
            order: updated
        });
    } catch (error) {
        console.error('Admin update order status failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.get('/admin/customers', verifyToken, requireAdmin, async (req, res) => {
    try {
        if (!ordersCollection || !usersCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const {
            q,
            page = 1,
            limit = 20
        } = req.query;

        const parsedPage = Math.max(1, Number(page) || 1);
        const parsedLimit = Math.min(100, Math.max(1, Number(limit) || 20));
        const skip = (parsedPage - 1) * parsedLimit;

        const searchStages = [];
        if (q && String(q).trim()) {
            const safe = escapeRegex(String(q).trim());
            searchStages.push({
                $match: {
                    $or: [
                        { 'userDoc.fullName': { $regex: safe, $options: 'i' } },
                        { 'userDoc.email': { $regex: safe, $options: 'i' } },
                        { 'userDoc.phone': { $regex: safe, $options: 'i' } }
                    ]
                }
            });
        }

        const pipeline = [
            { $match: { userId: { $exists: true } } },
            {
                $group: {
                    _id: '$userId',
                    totalOrders: { $sum: 1 },
                    lifetimeValue: {
                        $sum: {
                            $cond: [
                                { $ne: ['$orderStatus', 'cancelled'] },
                                { $ifNull: ['$amounts.total', 0] },
                                0
                            ]
                        }
                    },
                    lastOrder: { $max: '$createdAt' }
                }
            },
            {
                $lookup: {
                    from: 'users',
                    localField: '_id',
                    foreignField: '_id',
                    as: 'userDoc'
                }
            },
            { $unwind: { path: '$userDoc', preserveNullAndEmptyArrays: true } },
            {
                $match: {
                    $nor: [{ 'userDoc.role': 'admin' }]
                }
            },
            ...searchStages,
            {
                $facet: {
                    total: [{ $count: 'count' }],
                    rows: [
                        { $sort: { lifetimeValue: -1, lastOrder: -1 } },
                        { $skip: skip },
                        { $limit: parsedLimit }
                    ]
                }
            }
        ];

        const agg = await ordersCollection.aggregate(pipeline).toArray();
        const bucket = agg[0] || { total: [], rows: [] };
        const total = bucket.total[0]?.count || 0;
        const rows = bucket.rows || [];

        function segmentLabel(totalOrders, lifetimeValue) {
            const ltv = Number(lifetimeValue) || 0;
            const n = Number(totalOrders) || 0;
            if (ltv >= 20000 || n >= 8) return 'VIP';
            if (ltv >= 10000 || n >= 5) return 'Loyal';
            if (n >= 2) return 'Repeat';
            return 'New';
        }

        const data = rows.map((row) => {
            const u = row.userDoc;
            const fullName = u
                ? (u.fullName || `${u.firstName || ''} ${u.lastName || ''}`.trim())
                : 'Unknown customer';
            return {
                userId: String(row._id),
                name: fullName,
                email: u?.email || '',
                phone: u?.phone || '',
                totalOrders: row.totalOrders,
                lifetimeValue: row.lifetimeValue,
                lastOrder: row.lastOrder,
                segment: segmentLabel(row.totalOrders, row.lifetimeValue)
            };
        });

        return res.status(200).json({
            data,
            pagination: {
                total,
                page: parsedPage,
                limit: parsedLimit,
                totalPages: Math.ceil(total / parsedLimit)
            }
        });
    } catch (error) {
        console.error('Admin get customers failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

/* ---- Vet care: dogs, doctor profiles, appointments ---- */

function serializeDog(d) {
    return {
        id: String(d._id),
        userId: String(d.userId),
        name: d.name,
        breed: d.breed || '',
        ageYears: d.ageYears != null ? Number(d.ageYears) : null,
        gender: d.gender || '',
        notes: d.notes || '',
        createdAt: d.createdAt,
        updatedAt: d.updatedAt
    };
}

function serializeAppointment(a, extras = {}) {
    return {
        id: String(a._id),
        doctorUserId: String(a.doctorUserId),
        patientUserId: String(a.patientUserId),
        dogId: String(a.dogId),
        slotId: a.slotId ? String(a.slotId) : '',
        startUtc: a.startUtc,
        endUtc: a.endUtc,
        status: a.status,
        reason: a.reason || '',
        doctorNotes: a.doctorNotes || '',
        createdAt: a.createdAt,
        updatedAt: a.updatedAt,
        ...extras
    };
}

function serializeDoctorSlot(slot, extras = {}) {
    return {
        id: String(slot._id),
        doctorUserId: String(slot.doctorUserId),
        weekdayKey: slot.weekdayKey || '',
        startTime: slot.startTime || '',
        endTime: slot.endTime || '',
        isActive: slot.isActive !== false,
        createdAt: slot.createdAt,
        updatedAt: slot.updatedAt,
        ...extras
    };
}

async function releaseDoctorSlotForAppointment(appt) {
    return;
}

app.get('/doctors', async (req, res) => {
    try {
        if (!doctorProfilesCollection || !usersCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }
        const { q, page = 1, limit = 12 } = req.query;
        const parsedPage = Math.max(1, Number(page) || 1);
        const parsedLimit = Math.min(50, Math.max(1, Number(limit) || 12));
        const skip = (parsedPage - 1) * parsedLimit;

        const profQuery = { isActive: true };
        const doctors = await doctorProfilesCollection.find(profQuery).toArray();
        const userIds = doctors.map((p) => p.userId);
        const users = await usersCollection
            .find({ _id: { $in: userIds } })
            .project({ firstName: 1, lastName: 1, fullName: 1, email: 1, phone: 1, role: 1 })
            .toArray();
        const userMap = new Map(users.map((u) => [String(u._id), u]));

        let combined = doctors
            .map((p) => {
                const u = userMap.get(String(p.userId));
                if (!u || mapUserRole(u.role) !== 'doctor') return null;
                return {
                    profile: p,
                    user: u
                };
            })
            .filter(Boolean);

        if (q && String(q).trim()) {
            const safe = escapeRegex(String(q).trim());
            const rx = new RegExp(safe, 'i');
            combined = combined.filter(
                ({ profile: p, user: u }) =>
                    rx.test(p.specialty || '') ||
                    rx.test(u.fullName || '') ||
                    rx.test(p.bio || '')
            );
        }

        const total = combined.length;
        const slice = combined.sort((a, b) => (a.user.fullName || '').localeCompare(b.user.fullName || '')).slice(skip, skip + parsedLimit);

        const data = slice.map(({ profile: p, user: u }) => ({
            id: String(u._id),
            fullName: u.fullName,
            email: u.email,
            phone: u.phone,
            specialty: p.specialty || '',
            bio: p.bio || '',
            consultationFee: Number(p.consultationFee) || 0,
            slotDurationMinutes: Math.min(120, Math.max(10, Number(p.slotDurationMinutes) || 30)),
            isActive: Boolean(p.isActive)
        }));

        return res.status(200).json({
            data,
            pagination: {
                total,
                page: parsedPage,
                limit: parsedLimit,
                totalPages: Math.ceil(total / parsedLimit) || 1
            }
        });
    } catch (error) {
        console.error('List doctors failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.get('/doctors/:id', async (req, res) => {
    try {
        if (!doctorProfilesCollection || !usersCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }
        const { id } = req.params;
        if (!ObjectId.isValid(id)) {
            return res.status(400).json({ message: 'Invalid doctor id' });
        }
        const u = await usersCollection.findOne({ _id: new ObjectId(id) });
        if (!u || mapUserRole(u.role) !== 'doctor') {
            return res.status(404).json({ message: 'Doctor not found' });
        }
        const p = await doctorProfilesCollection.findOne({ userId: new ObjectId(id) });
        if (!p || !p.isActive) {
            return res.status(404).json({ message: 'Doctor not found' });
        }
        return res.status(200).json({
            doctor: {
                id: String(u._id),
                fullName: u.fullName,
                email: u.email,
                phone: u.phone,
                specialty: p.specialty || '',
                bio: p.bio || '',
                consultationFee: Number(p.consultationFee) || 0,
                slotDurationMinutes: Math.min(120, Math.max(10, Number(p.slotDurationMinutes) || 30)),
                weeklySchedule: p.weeklySchedule || defaultWeeklySchedule()
            }
        });
    } catch (error) {
        console.error('Get doctor failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.get('/doctors/:id/availability', async (req, res) => {
    try {
        if (!doctorProfilesCollection || !usersCollection || !doctorSlotsCollection || !appointmentsCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }
        const { id } = req.params;
        const { date } = req.query;
        if (!ObjectId.isValid(id)) {
            return res.status(400).json({ message: 'Invalid doctor id' });
        }
        const dateStr = String(date || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
            return res.status(400).json({ message: 'date query must be YYYY-MM-DD' });
        }
        const u = await usersCollection.findOne({ _id: new ObjectId(id) });
        if (!u || mapUserRole(u.role) !== 'doctor') {
            return res.status(404).json({ message: 'Doctor not found' });
        }
        const p = await doctorProfilesCollection.findOne({ userId: new ObjectId(id) });
        if (!p || !p.isActive) {
            return res.status(404).json({ message: 'Doctor not found' });
        }
        const slots = await buildAvailabilityForDoctor(id, p, dateStr);
        return res.status(200).json({ date: dateStr, slots });
    } catch (error) {
        console.error('Doctor availability failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.get('/doctor/slots', verifyToken, requireDoctor, async (req, res) => {
    try {
        if (!doctorSlotsCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }
        const doctorUserId = req.authUser?.sub;
        const weekdayKey = String(req.query.weekday || dhakaWeekdayKey(getDhakaDateKey(new Date()))).trim();
        if (!['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].includes(weekdayKey)) {
            return res.status(400).json({ message: 'weekday query must be one of sun, mon, tue, wed, thu, fri, sat' });
        }
        const rows = await doctorSlotsCollection
            .find({
                doctorUserId: new ObjectId(doctorUserId),
                weekdayKey
            })
            .sort({ startTime: 1 })
            .toArray();
        return res.status(200).json({
            weekdayKey,
            data: rows.map((slot) => serializeDoctorSlot(slot))
        });
    } catch (error) {
        console.error('Doctor list slots failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.post('/doctor/slots', verifyToken, requireDoctor, async (req, res) => {
    try {
        if (!doctorSlotsCollection || !doctorProfilesCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }
        const doctorUserId = req.authUser?.sub;
        const { weekdayKey, startTime } = req.body || {};
        const dayKey = String(weekdayKey || '').trim();
        const timeStr = String(startTime || '').trim();
        if (!['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].includes(dayKey) || !/^\d{2}:\d{2}$/.test(timeStr)) {
            return res.status(400).json({ message: 'weekdayKey and startTime are required' });
        }
        const profile = (await doctorProfilesCollection.findOne({ userId: new ObjectId(doctorUserId) })) || (await ensureDoctorProfileForUserId(doctorUserId));
        const slotMin = Math.min(120, Math.max(10, Number(profile?.slotDurationMinutes) || 30));
        const now = new Date();
        const endMinutes = timeToMinutes(timeStr) + slotMin;
        if (endMinutes > 24 * 60) {
            return res.status(400).json({ message: 'Slot exceeds end of day' });
        }
        const doc = {
            doctorUserId: new ObjectId(doctorUserId),
            weekdayKey: dayKey,
            startTime: timeStr,
            endTime: minutesToHHMM(endMinutes),
            isActive: true,
            createdAt: now,
            updatedAt: now
        };
        const existing = await doctorSlotsCollection.findOne({
            doctorUserId: new ObjectId(doctorUserId),
            weekdayKey: dayKey,
            startTime: timeStr
        });
        if (existing) {
            if (existing.isActive === false) {
                const result = await doctorSlotsCollection.findOneAndUpdate(
                    { _id: existing._id },
                    {
                        $set: {
                            endTime: doc.endTime,
                            isActive: true,
                            updatedAt: now
                        }
                    },
                    { returnDocument: 'after' }
                );
                const slot = result?.value || result;
                return res.status(200).json({ slot: serializeDoctorSlot(slot) });
            }
            return res.status(409).json({ message: 'A slot already exists at this time' });
        }
        try {
            const result = await doctorSlotsCollection.insertOne(doc);
            return res.status(201).json({ slot: serializeDoctorSlot({ ...doc, _id: result.insertedId }) });
        } catch (error) {
            if (error && error.code === 11000) {
                return res.status(409).json({ message: 'A slot already exists at this time' });
            }
            throw error;
        }
    } catch (error) {
        console.error('Doctor create slot failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.patch('/doctor/slots/:id/cancel', verifyToken, requireDoctor, async (req, res) => {
    try {
        if (!doctorSlotsCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }
        const doctorUserId = req.authUser?.sub;
        const { id } = req.params;
        if (!ObjectId.isValid(id)) {
            return res.status(400).json({ message: 'Invalid slot id' });
        }
        const existing = await doctorSlotsCollection.findOne({ _id: new ObjectId(id) });
        if (!existing || String(existing.doctorUserId) !== String(doctorUserId)) {
            return res.status(404).json({ message: 'Slot not found' });
        }
        const result = await doctorSlotsCollection.findOneAndUpdate(
            { _id: new ObjectId(id) },
            { $set: { isActive: false, updatedAt: new Date() } },
            { returnDocument: 'after' }
        );
        const slot = result?.value || result;
        return res.status(200).json({ slot: serializeDoctorSlot(slot) });
    } catch (error) {
        console.error('Doctor cancel slot failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.get('/dogs/me', verifyToken, requireCustomer, async (req, res) => {
    try {
        if (!dogsCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }
        const userId = req.authUser?.sub;
        if (!userId || !ObjectId.isValid(userId)) {
            return res.status(401).json({ message: 'Invalid auth token payload' });
        }
        const rows = await dogsCollection
            .find({ userId: new ObjectId(userId) })
            .sort({ createdAt: -1 })
            .toArray();
        return res.status(200).json({ data: rows.map(serializeDog) });
    } catch (error) {
        console.error('List dogs failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.post('/dogs', verifyToken, requireCustomer, async (req, res) => {
    try {
        if (!dogsCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }
        const userId = req.authUser?.sub;
        const { name, breed, ageYears, gender, notes } = req.body || {};
        if (!name || !String(name).trim()) {
            return res.status(400).json({ message: 'name is required' });
        }
        const now = new Date();
        const doc = {
            userId: new ObjectId(userId),
            name: String(name).trim(),
            breed: breed != null ? String(breed).trim() : '',
            ageYears: ageYears != null && ageYears !== '' ? Number(ageYears) : null,
            gender: gender != null ? String(gender).trim() : '',
            notes: notes != null ? String(notes).trim() : '',
            createdAt: now,
            updatedAt: now
        };
        const result = await dogsCollection.insertOne(doc);
        const created = { ...doc, _id: result.insertedId };
        return res.status(201).json({ dog: serializeDog(created) });
    } catch (error) {
        console.error('Create dog failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.patch('/dogs/:id', verifyToken, requireCustomer, async (req, res) => {
    try {
        if (!dogsCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }
        const userId = req.authUser?.sub;
        const { id } = req.params;
        if (!ObjectId.isValid(id)) {
            return res.status(400).json({ message: 'Invalid id' });
        }
        const existing = await dogsCollection.findOne({ _id: new ObjectId(id) });
        if (!existing || String(existing.userId) !== String(userId)) {
            return res.status(404).json({ message: 'Dog not found' });
        }
        const { name, breed, ageYears, gender, notes } = req.body || {};
        const $set = { updatedAt: new Date() };
        if (name !== undefined) $set.name = String(name).trim();
        if (breed !== undefined) $set.breed = String(breed).trim();
        if (ageYears !== undefined) {
            $set.ageYears = ageYears === null || ageYears === '' ? null : Number(ageYears);
        }
        if (gender !== undefined) $set.gender = String(gender).trim();
        if (notes !== undefined) $set.notes = String(notes).trim();
        const result = await dogsCollection.findOneAndUpdate(
            { _id: new ObjectId(id) },
            { $set },
            { returnDocument: 'after' }
        );
        const doc = result?.value || result;
        return res.status(200).json({ dog: serializeDog(doc) });
    } catch (error) {
        console.error('Update dog failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.delete('/dogs/:id', verifyToken, requireCustomer, async (req, res) => {
    try {
        if (!dogsCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }
        const userId = req.authUser?.sub;
        const { id } = req.params;
        if (!ObjectId.isValid(id)) {
            return res.status(400).json({ message: 'Invalid id' });
        }
        const del = await dogsCollection.deleteOne({
            _id: new ObjectId(id),
            userId: new ObjectId(userId)
        });
        if (!del.deletedCount) {
            return res.status(404).json({ message: 'Dog not found' });
        }
        return res.status(200).json({ message: 'Deleted' });
    } catch (error) {
        console.error('Delete dog failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.post('/appointments', verifyToken, requireCustomer, async (req, res) => {
    try {
        if (
            !appointmentsCollection ||
            !doctorSlotsCollection ||
            !dogsCollection ||
            !doctorProfilesCollection ||
            !usersCollection
        ) {
            return res.status(503).json({ message: 'Database not ready' });
        }
        const patientUserId = req.authUser?.sub;
        const { doctorId, dogId, startUtc, reason } = req.body || {};
        if (!doctorId || !dogId || !startUtc) {
            return res.status(400).json({ message: 'doctorId, dogId, and startUtc are required' });
        }
        if (!ObjectId.isValid(doctorId) || !ObjectId.isValid(dogId)) {
            return res.status(400).json({ message: 'Invalid doctorId or dogId' });
        }
        const docUser = await usersCollection.findOne({ _id: new ObjectId(doctorId) });
        if (!docUser || mapUserRole(docUser.role) !== 'doctor') {
            return res.status(404).json({ message: 'Doctor not found' });
        }
        const profile = await doctorProfilesCollection.findOne({ userId: new ObjectId(doctorId) });
        if (!profile || !profile.isActive) {
            return res.status(400).json({ message: 'This vet is not accepting bookings' });
        }
        const dog = await dogsCollection.findOne({
            _id: new ObjectId(dogId),
            userId: new ObjectId(patientUserId)
        });
        if (!dog) {
            return res.status(404).json({ message: 'Dog not found on your account' });
        }
        const start = new Date(String(startUtc));
        if (Number.isNaN(start.getTime())) {
            return res.status(400).json({ message: 'Invalid startUtc' });
        }
        const now = new Date();
        if (start.getTime() < now.getTime()) {
            return res.status(400).json({ message: 'Cannot book a past time' });
        }
        const dateStr = getDhakaDateKey(start);
        const { dayStart, dayEnd } = getDhakaDayRange(dateStr);
        const existingSameDayAppointment = await appointmentsCollection.findOne({
            patientUserId: new ObjectId(patientUserId),
            startUtc: { $gte: dayStart, $lt: dayEnd },
            status: { $in: ['pending', 'confirmed'] }
        });
        if (existingSameDayAppointment) {
            return res.status(409).json({ message: 'You already have an appointment on this date' });
        }
        const weekdayKey = dhakaWeekdayKey(dateStr);
        const startTime = getDhakaTimeHHMM(start);
        let slotDoc = await doctorSlotsCollection.findOne({
            doctorUserId: new ObjectId(doctorId),
            weekdayKey,
            startTime,
            isActive: { $ne: false }
        });
        let endUtc = null;
        if (slotDoc) {
            endUtc = dhakaLocalToUtcDate(dateStr, slotDoc.endTime);
        } else {
            const candidates = computeSlotStartsFromProfile(profile, dateStr);
            const match = candidates.find((d) => Math.abs(d.getTime() - start.getTime()) < 2);
            if (!match) {
                return res.status(400).json({ message: 'Selected time is not an available slot' });
            }
            const slotMin = Math.min(120, Math.max(10, Number(profile.slotDurationMinutes) || 30));
            endUtc = new Date(match.getTime() + slotMin * 60 * 1000);
        }
        if (!endUtc || Number.isNaN(endUtc.getTime())) {
            return res.status(400).json({ message: 'Selected slot has invalid end time' });
        }
        const apptDoc = {
            doctorUserId: new ObjectId(doctorId),
            patientUserId: new ObjectId(patientUserId),
            dogId: new ObjectId(dogId),
            slotId: slotDoc?._id,
            startUtc: start,
            endUtc,
            status: 'pending',
            reason: reason != null ? String(reason).trim() : '',
            doctorNotes: '',
            createdAt: now,
            updatedAt: now
        };
        try {
            const ins = await appointmentsCollection.insertOne(apptDoc);
            const row = { ...apptDoc, _id: ins.insertedId };
            return res.status(201).json({ appointment: serializeAppointment(row) });
        } catch (e) {
            if (e && e.code === 11000) {
                return res.status(409).json({ message: 'This slot is already booked' });
            }
            throw e;
        }
    } catch (error) {
        console.error('Create appointment failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.get('/appointments/me', verifyToken, requireCustomer, async (req, res) => {
    try {
        if (!appointmentsCollection || !usersCollection || !dogsCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }
        const patientUserId = req.authUser?.sub;
        const { status, page = 1, limit = 20 } = req.query;
        const parsedPage = Math.max(1, Number(page) || 1);
        const parsedLimit = Math.min(100, Math.max(1, Number(limit) || 20));
        const skip = (parsedPage - 1) * parsedLimit;
        const query = { patientUserId: new ObjectId(patientUserId) };
        if (status && typeof status === 'string') {
            query.status = String(status).trim();
        }
        const [rows, total] = await Promise.all([
            appointmentsCollection
                .find(query)
                .sort({ startUtc: -1 })
                .skip(skip)
                .limit(parsedLimit)
                .toArray(),
            appointmentsCollection.countDocuments(query)
        ]);
        const doctorIds = [...new Set(rows.map((r) => String(r.doctorUserId)))].map((x) => new ObjectId(x));
        let dogIds = [...new Set(rows.map((r) => String(r.dogId)))].map((x) => new ObjectId(x));
        const docs = await usersCollection.find({ _id: { $in: doctorIds } }).toArray();
        const dmap = new Map(docs.map((d) => [String(d._id), d]));
        const dogDocs = await dogsCollection.find({ _id: { $in: dogIds } }).toArray();
        const dogMap = new Map(dogDocs.map((d) => [String(d._id), d]));
        const data = rows.map((a) =>
            serializeAppointment(a, {
                doctorId: String(a.doctorUserId),
                doctorName: dmap.get(String(a.doctorUserId))?.fullName || 'Vet',
                dogName: dogMap.get(String(a.dogId))?.name || 'Dog',
                dog: dogMap.get(String(a.dogId)) ? serializeDog(dogMap.get(String(a.dogId))) : null
            })
        );
        return res.status(200).json({
            data,
            pagination: {
                total,
                page: parsedPage,
                limit: parsedLimit,
                totalPages: Math.ceil(total / parsedLimit) || 1
            }
        });
    } catch (error) {
        console.error('List my appointments failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.get('/appointments/me/:id', verifyToken, requireCustomer, async (req, res) => {
    try {
        if (!appointmentsCollection || !usersCollection || !dogsCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }
        const patientUserId = req.authUser?.sub;
        const { id } = req.params;
        if (!ObjectId.isValid(id)) {
            return res.status(400).json({ message: 'Invalid id' });
        }
        const appt = await appointmentsCollection.findOne({
            _id: new ObjectId(id),
            patientUserId: new ObjectId(patientUserId)
        });
        if (!appt) {
            return res.status(404).json({ message: 'Appointment not found' });
        }
        const [doctor, dog] = await Promise.all([
            usersCollection.findOne({ _id: appt.doctorUserId }),
            dogsCollection.findOne({ _id: appt.dogId })
        ]);
        return res.status(200).json({
            appointment: serializeAppointment(appt, {
                doctorId: String(appt.doctorUserId),
                doctorName: doctor?.fullName || 'Vet',
                dogName: dog?.name || 'Dog',
                dog: dog ? serializeDog(dog) : null
            })
        });
    } catch (error) {
        console.error('Get my appointment failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.patch('/appointments/me/:id/cancel', verifyToken, requireCustomer, async (req, res) => {
    try {
        if (!appointmentsCollection || !doctorSlotsCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }
        const patientUserId = req.authUser?.sub;
        const { id } = req.params;
        if (!ObjectId.isValid(id)) {
            return res.status(400).json({ message: 'Invalid id' });
        }
        const existing = await appointmentsCollection.findOne({ _id: new ObjectId(id) });
        if (!existing || String(existing.patientUserId) !== String(patientUserId)) {
            return res.status(404).json({ message: 'Appointment not found' });
        }
        if (!['pending', 'confirmed'].includes(existing.status)) {
            return res.status(400).json({ message: 'This visit cannot be cancelled' });
        }
        if (existing.startUtc.getTime() < Date.now() - 60000) {
            return res.status(400).json({ message: 'Cannot cancel a visit that already started' });
        }
        const now = new Date();
        const result = await appointmentsCollection.findOneAndUpdate(
            { _id: new ObjectId(id) },
            { $set: { status: 'cancelled', updatedAt: now } },
            { returnDocument: 'after' }
        );
        const doc = result?.value || result;
        await releaseDoctorSlotForAppointment(doc);
        return res.status(200).json({ appointment: serializeAppointment(doc) });
    } catch (error) {
        console.error('Cancel appointment failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.get('/doctor/overview', verifyToken, requireDoctor, async (req, res) => {
    try {
        if (!appointmentsCollection || !usersCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }
        const doctorUserId = req.authUser?.sub;
        const from = req.query.from ? new Date(String(req.query.from)) : new Date(Date.now() - 90 * 86400000);
        const until = req.query.until ? new Date(String(req.query.until)) : new Date(Date.now() + 365 * 86400000);
        const base = {
            doctorUserId: new ObjectId(doctorUserId),
            startUtc: { $gte: from, $lte: until }
        };
        const pipeline = [
            { $match: base },
            {
                $group: {
                    _id: '$status',
                    count: { $sum: 1 }
                }
            }
        ];
        const byStatus = await appointmentsCollection.aggregate(pipeline).toArray();
        const statusCounts = { pending: 0, confirmed: 0, cancelled: 0, completed: 0, no_show: 0 };
        for (const row of byStatus) {
            if (statusCounts[row._id] !== undefined) statusCounts[row._id] = row.count;
        }
        const upcoming = await appointmentsCollection.countDocuments({
            doctorUserId: new ObjectId(doctorUserId),
            status: { $in: ['pending', 'confirmed'] },
            startUtc: { $gte: new Date() }
        });
        const todayStr = new Intl.DateTimeFormat('en-CA', {
            timeZone: DHAKA_TZ_LABEL,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }).format(new Date());
        const dayStart = new Date(`${todayStr}T00:00:00+06:00`);
        const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
        const todayCount = await appointmentsCollection.countDocuments({
            doctorUserId: new ObjectId(doctorUserId),
            status: { $in: ['pending', 'confirmed'] },
            startUtc: { $gte: dayStart, $lt: dayEnd }
        });
        return res.status(200).json({
            statusCounts,
            upcoming,
            todayCount,
            range: { from, until }
        });
    } catch (error) {
        console.error('Doctor overview failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.get('/doctor/appointments', verifyToken, requireDoctor, async (req, res) => {
    try {
        if (!appointmentsCollection || !usersCollection || !dogsCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }
        const doctorUserId = req.authUser?.sub;
        const { status, from, to, page = 1, limit = 25 } = req.query;
        const parsedPage = Math.max(1, Number(page) || 1);
        const parsedLimit = Math.min(100, Math.max(1, Number(limit) || 25));
        const skip = (parsedPage - 1) * parsedLimit;
        const query = { doctorUserId: new ObjectId(doctorUserId) };
        if (status && typeof status === 'string') {
            query.status = String(status).trim();
        }
        if (from || to) {
            query.startUtc = {};
            if (from) query.startUtc.$gte = new Date(String(from));
            if (to) query.startUtc.$lte = new Date(String(to));
        }
        const [rows, total] = await Promise.all([
            appointmentsCollection
                .find(query)
                .sort({ startUtc: 1 })
                .skip(skip)
                .limit(parsedLimit)
                .toArray(),
            appointmentsCollection.countDocuments(query)
        ]);
        const patientIds = [...new Set(rows.map((r) => String(r.patientUserId)))].map((i) => new ObjectId(i));
        const dogIdList = [...new Set(rows.map((r) => String(r.dogId)))].map((i) => new ObjectId(i));
        const pUsers = await usersCollection.find({ _id: { $in: patientIds } }).toArray();
        const pmap = new Map(pUsers.map((u) => [String(u._id), u]));
        const dogs = await dogsCollection.find({ _id: { $in: dogIdList } }).toArray();
        const dogMap = new Map(dogs.map((d) => [String(d._id), d]));
        const data = rows.map((a) =>
            serializeAppointment(a, {
                patientName: pmap.get(String(a.patientUserId))?.fullName || 'Owner',
                patientPhone: pmap.get(String(a.patientUserId))?.phone || '',
                patientEmail: pmap.get(String(a.patientUserId))?.email || '',
                dog: dogMap.get(String(a.dogId)) ? serializeDog(dogMap.get(String(a.dogId))) : null
            })
        );
        return res.status(200).json({
            data,
            pagination: {
                total,
                page: parsedPage,
                limit: parsedLimit,
                totalPages: Math.ceil(total / parsedLimit) || 1
            }
        });
    } catch (error) {
        console.error('Doctor list appointments failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.patch('/doctor/appointments/:id', verifyToken, requireDoctor, async (req, res) => {
    try {
        if (!appointmentsCollection || !doctorSlotsCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }
        const doctorUserId = req.authUser?.sub;
        const { id } = req.params;
        if (!ObjectId.isValid(id)) {
            return res.status(400).json({ message: 'Invalid id' });
        }
        const existing = await appointmentsCollection.findOne({ _id: new ObjectId(id) });
        if (!existing || String(existing.doctorUserId) !== String(doctorUserId)) {
            return res.status(404).json({ message: 'Appointment not found' });
        }
        const { status, doctorNotes } = req.body || {};
        const $set = { updatedAt: new Date() };
        if (doctorNotes !== undefined) {
            $set.doctorNotes = String(doctorNotes).trim();
        }
        if (status !== undefined) {
            const next = String(status).trim();
            const allowed = ['pending', 'confirmed', 'cancelled', 'completed', 'no_show'];
            if (!allowed.includes(next)) {
                return res.status(400).json({ message: `status must be one of: ${allowed.join(', ')}` });
            }
            $set.status = next;
        }
        if (Object.keys($set).length <= 1) {
            return res.status(400).json({ message: 'Nothing to update' });
        }
        const result = await appointmentsCollection.findOneAndUpdate(
            { _id: new ObjectId(id) },
            { $set },
            { returnDocument: 'after' }
        );
        const doc = result?.value || result;
        if ($set.status === 'cancelled') {
            await releaseDoctorSlotForAppointment(doc);
        }
        return res.status(200).json({ appointment: serializeAppointment(doc) });
    } catch (error) {
        console.error('Doctor patch appointment failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.get('/doctor/profile', verifyToken, requireDoctor, async (req, res) => {
    try {
        if (!doctorProfilesCollection || !usersCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }
        const doctorUserId = req.authUser?.sub;
        const u = await usersCollection.findOne({ _id: new ObjectId(doctorUserId) });
        let p = await doctorProfilesCollection.findOne({ userId: new ObjectId(doctorUserId) });
        if (!p) {
            p = await ensureDoctorProfileForUserId(doctorUserId);
        }
        return res.status(200).json({
            doctor: {
                id: String(u._id),
                fullName: u.fullName,
                email: u.email,
                phone: u.phone,
                specialty: p.specialty || '',
                bio: p.bio || '',
                consultationFee: Number(p.consultationFee) || 0,
                slotDurationMinutes: Math.min(120, Math.max(10, Number(p.slotDurationMinutes) || 30)),
                weeklySchedule: p.weeklySchedule || defaultWeeklySchedule(),
                isActive: p.isActive !== false
            }
        });
    } catch (error) {
        console.error('Doctor get profile failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

app.patch('/doctor/profile', verifyToken, requireDoctor, async (req, res) => {
    try {
        if (!doctorProfilesCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }
        const doctorUserId = req.authUser?.sub;
        const body = req.body || {};
        const $set = { updatedAt: new Date() };
        if (body.specialty !== undefined) $set.specialty = String(body.specialty).trim();
        if (body.bio !== undefined) $set.bio = String(body.bio).trim();
        if (body.consultationFee !== undefined) {
            $set.consultationFee = Math.max(0, Number(body.consultationFee) || 0);
        }
        if (body.slotDurationMinutes !== undefined) {
            $set.slotDurationMinutes = Math.min(120, Math.max(10, Number(body.slotDurationMinutes) || 30));
        }
        if (body.isActive !== undefined) $set.isActive = Boolean(body.isActive);
        if (body.weeklySchedule !== undefined && typeof body.weeklySchedule === 'object') {
            $set.weeklySchedule = body.weeklySchedule;
        }
        if (Object.keys($set).length === 1) {
            return res.status(400).json({ message: 'Nothing to update' });
        }
        await ensureDoctorProfileForUserId(doctorUserId);
        const result = await doctorProfilesCollection.findOneAndUpdate(
            { userId: new ObjectId(doctorUserId) },
            { $set },
            { returnDocument: 'after' }
        );
        const p = result?.value || result;
        return res.status(200).json({
            message: 'Profile updated',
            doctor: {
                specialty: p.specialty,
                bio: p.bio,
                consultationFee: Number(p.consultationFee) || 0,
                slotDurationMinutes: Math.min(120, Math.max(10, Number(p.slotDurationMinutes) || 30)),
                weeklySchedule: p.weeklySchedule,
                isActive: p.isActive !== false
            }
        });
    } catch (error) {
        console.error('Doctor patch profile failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

/**
 * POST /ai/analyze-dog-image — multipart field "image". Auth: any logged-in role.
 * Server env required: GEMINI_API_KEY
 */


app.post('/ai/analyze-dog-image', verifyToken, (req, res, next) => {
    uploadDogImage.single('image')(req, res, (err) => {
        if (err) {
            const msg =
                err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
                    ? 'Image must be 5MB or smaller'
                    : err.message || 'Upload failed';
            return res.status(400).json({ message: msg });
        }
        return next();
    });
}, async (req, res) => {
    try {
        if (!req.file || !req.file.buffer) {
            return res.status(400).json({ message: 'image file is required (field name: image)' });
        }

        const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
        if (!geminiKey) {
            return res.status(503).json({
                message: 'AI analysis is not configured (missing GEMINI_API_KEY)'
            });
        }

        const imagePart = {
            inlineData: {
                data: req.file.buffer.toString('base64'),
                mimeType: req.file.mimetype
            }
        };

        const instruction = `তুমি একজন veterinary assistant. ছবির উপর ভিত্তি করে educational guidance দিবে, কিন্তু নিশ্চিত diagnosis দাবি করবে না।

ডগের ছবিটি দেখে Bangla ভাষায় Markdown ফরম্যাটে অবশ্যই এই structure follow করো:

## সম্ভাব্য রোগের নাম
- ১ম লাইনে সবচেয়ে সম্ভাব্য রোগ/সমস্যার নাম লিখবে।
- এরপর 2-4টি বিকল্প সম্ভাবনা (Differential) লিখবে।
- যদি ছবি অস্পষ্ট হয়, স্পষ্ট করে লিখবে: "ছবি দেখে নিশ্চিতভাবে রোগ বলা যাচ্ছে না"।

## কেন এই রোগ মনে হচ্ছে
- ছবিতে দৃশ্যমান লক্ষণ (লালচে ভাব, ক্ষত, চুল পড়া, ফোলা, পুঁজ, স্ক্র্যাচ ইত্যাদি) bullet point আকারে।

## এখনই করণীয় (Owner Action Plan)
- বাড়িতে তাৎক্ষণিকভাবে কী করতে হবে (পরিষ্কার রাখা, না চুলকাতে দেওয়া, এলাকা শুকনা রাখা ইত্যাদি)।
- কী কী করা যাবে না।
- কখন জরুরি vet-এ নিতে হবে (red flags)।

## চিকিৎসকের কাছে গেলে সম্ভাব্য চিকিৎসা
- Vet সাধারণত কী কী পরীক্ষা/চিকিৎসা দিতে পারেন (general overview only; no fixed prescription dose)।

## ভবিষ্যতে প্রতিরোধের উপায়
- একই সমস্যা পুনরায় না হওয়ার জন্য prevention checklist।

## সতর্কবার্তা
এই লেখা medical diagnosis না—চূড়ান্ত নির্ণয় ও চিকিৎসার জন্য লাইসেন্সপ্রাপ্ত veterinarian-এর পরামর্শ নিতে হবে।

টোন হবে সহজ, ব্যবহারযোগ্য, owner-friendly।`;

        const genAI = new GoogleGenerativeAI(geminiKey);
        
        const modelCandidates = [
            process.env.GEMINI_MODEL,
            'gemini-2.5-flash',
            'gemini-3-flash-preview'
        ].filter(Boolean);

        let result = null;
        let lastError = null;

        for (const modelName of modelCandidates) {
            try {
                console.log(`Attempting analysis with: ${modelName}`);
                const model = genAI.getGenerativeModel({ model: modelName });
                result = await model.generateContent([{ text: instruction }, imagePart]);
                
                if (result) break; // Success!
            } catch (e) {
                lastError = e;
                console.warn(`Model ${modelName} failed or quota exceeded.`);
                continue; 
            }
        }

        if (!result) {
            const status = lastError?.status || lastError?.code || 500;
        
            return res.status(typeof status === 'number' ? status : 500).json({
                message: 'All Gemini model attempts failed.',
                details: lastError?.message || 'Unknown Gemini error'
            });
        }

        const response = result.response;
        const text = response.text();

        const disclaimer = 'This output is generated by AI for educational purposes only. Always consult a licensed veterinarian.';

        return res.status(200).json({
            analysis: text || '',
            disclaimer
        });

    } catch (error) {
        console.error('Final Catch Error:', error);
        return res.status(500).json({ message: 'An internal server error occurred.' });
    }
});
app.listen(port, () => {
    console.log('Server is running on port 5000');
});