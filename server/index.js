const path = require('path');
const express = require('express');
const app = express();
const cors = require('cors');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
require('dotenv').config({ path: path.join(__dirname, '.env') });
require('dotenv').config({ path: path.join(__dirname, 'env') });
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const port = process.env.PORT || 5000;
const jwtSecret = process.env.JWT_SECRET || 'dev_jwt_secret_change_me';
const jwtExpiresIn = process.env.JWT_EXPIRES_IN || '7d';

app.use(cors());
app.use(express.json());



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
let cartsCollection;
let ordersCollection;
let revokedTokensCollection;

async function run() {
  try {
    // Keep a single shared connection for API handlers.
    await client.connect();
    const dbName = process.env.DB_NAME || 'dogCareDB';
    const db = client.db(dbName);
    usersCollection = db.collection('users');
    categoriesCollection = db.collection('categories');
    accessoriesCollection = db.collection('accessories');
    cartsCollection = db.collection('carts');
    ordersCollection = db.collection('orders');
    revokedTokensCollection = db.collection('revoked_tokens');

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
        const product = await accessoriesCollection.findOne({ _id: row.accessoryId });
        if (!product) continue;

        const quantity = parsePositiveInt(row.quantity, 1);
        const unitPrice = Number(product.price) || 0;
        const discountPercent = Number(product.discount) || 0;
        const unitDiscount = (unitPrice * discountPercent) / 100;
        const discountedUnit = Math.max(0, unitPrice - unitDiscount);

        const lineSubtotal = unitPrice * quantity;
        const lineTotal = discountedUnit * quantity;
        const lineDiscount = lineSubtotal - lineTotal;

        subtotal += lineSubtotal;
        discountTotal += lineDiscount;

        detailedItems.push({
            accessoryId: String(product._id),
            itemId: product.itemId,
            name: product.name,
            category_id: String(product.category_id),
            color: product.color,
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
                role: newUser.role,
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
                role: user.role,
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
                .update(`${nextSalt}:${String(newPassword)}`)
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
                role: updatedUser.role,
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

        if (!name || !image || position === undefined) {
            return res.status(400).json({
                message: 'name, image and position are required'
            });
        }

        const normalizedName = String(name).trim();
        const normalizedImage = String(image).trim();
        const parsedPosition = Number(position);

        if (!normalizedName || !normalizedImage || Number.isNaN(parsedPosition)) {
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
            if (!normalizedImage) {
                return res.status(400).json({ message: 'image cannot be empty' });
            }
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
            color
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
            color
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
        if (!cartsCollection || !accessoriesCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const userId = req.authUser?.sub;
        if (!userId || !ObjectId.isValid(userId)) {
            return res.status(401).json({ message: 'Invalid auth token payload' });
        }

        const { accessoryId, quantity = 1 } = req.body || {};
        if (!accessoryId) {
            return res.status(400).json({ message: 'accessoryId is required' });
        }

        const product = await findAccessoryByAnyId(accessoryId);
        if (!product) {
            return res.status(404).json({ message: 'Accessory not found' });
        }

        if (product.status !== 'active') {
            return res.status(400).json({ message: `Accessory is not purchasable (status: ${product.status})` });
        }

        const qty = parsePositiveInt(quantity, 1);
        const cart = await getOrCreateUserCart(userId);
        const currentItems = [...(cart.items || [])];

        const idx = currentItems.findIndex((item) => String(item.accessoryId) === String(product._id));
        if (idx === -1) {
            currentItems.push({ accessoryId: product._id, quantity: qty });
        } else {
            currentItems[idx].quantity = parsePositiveInt(currentItems[idx].quantity + qty, 1);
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

app.patch('/cart/items/:accessoryId', verifyToken, async (req, res) => {
    try {
        if (!cartsCollection || !accessoriesCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const userId = req.authUser?.sub;
        if (!userId || !ObjectId.isValid(userId)) {
            return res.status(401).json({ message: 'Invalid auth token payload' });
        }

        const { accessoryId } = req.params;
        const { quantity } = req.body || {};
        const qty = Number(quantity);
        if (Number.isNaN(qty)) {
            return res.status(400).json({ message: 'quantity must be a number' });
        }

        const product = await findAccessoryByAnyId(accessoryId);
        if (!product) {
            return res.status(404).json({ message: 'Accessory not found' });
        }

        const cart = await getOrCreateUserCart(userId);
        const currentItems = [...(cart.items || [])];
        const idx = currentItems.findIndex((item) => String(item.accessoryId) === String(product._id));
        if (idx === -1) {
            return res.status(404).json({ message: 'Item not found in cart' });
        }

        if (qty <= 0) {
            currentItems.splice(idx, 1);
        } else {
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

app.delete('/cart/items/:accessoryId', verifyToken, async (req, res) => {
    try {
        if (!cartsCollection || !accessoriesCollection) {
            return res.status(503).json({ message: 'Database not ready' });
        }

        const userId = req.authUser?.sub;
        if (!userId || !ObjectId.isValid(userId)) {
            return res.status(401).json({ message: 'Invalid auth token payload' });
        }

        const { accessoryId } = req.params;
        const product = await findAccessoryByAnyId(accessoryId);
        if (!product) {
            return res.status(404).json({ message: 'Accessory not found' });
        }

        const cart = await getOrCreateUserCart(userId);
        const currentItems = (cart.items || []).filter(
            (item) => String(item.accessoryId) !== String(product._id)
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
        if (!cartsCollection || !ordersCollection || !usersCollection) {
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
                    message: `Accessory is not purchasable: ${item.name}`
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

app.listen(port, () => {
    console.log('Server is running on port 5000');
});