const express = require('express');
const path = require('path');
const multer = require('multer');
const { v2: cloudinary } = require('cloudinary');

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// 'public' ফোল্ডার থেকে HTML ফাইল সার্ভ করা
app.use(express.static(path.join(__dirname, 'public')));

// Cloudinary কনফিগারেশন
cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME || 'aemxhchv',
    api_key: process.env.CLOUDINARY_API_KEY || '381317988329464',
    api_secret: process.env.CLOUDINARY_API_SECRET || 'BMr4C5ApexulCT0i2ct8NsCrsLo'
});

const hasCloudinaryConfig = () => {
    const cfg = cloudinary.config();
    return Boolean(cfg.cloud_name && cfg.cloud_name !== 'your_cloud_name' && cfg.api_key && cfg.api_secret);
};

// অ্যাপে লিস্ট দেখানোর জন্য সাম্প্রতিক অর্ডার স্টোর
const recentOrders = [];

// AL TOHA ADMIN -> AL TOHA STUFF ডিরেক্ট Live Push স্টোর
const liveAlerts = [];

// ইউজার / স্টাফ স্টোর
const usersList = [];

// Multer মেমোরি স্টোরেজ
const storage = multer.memoryStorage();
const upload = multer({ storage });

// Helper: Buffer থেকে Cloudinary-তে আপলোড
function uploadBufferToCloudinary(buffer, options = {}) {
    return new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(options, (error, result) => {
            if (error) return reject(error);
            resolve(result);
        });
        stream.end(buffer);
    });
}

// Helper: JSON অবজেক্ট Cloudinary-তে ব্যাকআপ রাখা
async function backupJsonToCloudinary(folder, id, payload) {
    if (!hasCloudinaryConfig()) return null;
    const jsonBuffer = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
    const cloudRes = await uploadBufferToCloudinary(jsonBuffer, {
        folder,
        public_id: id,
        resource_type: 'raw',
        overwrite: true
    });
    return cloudRes.secure_url;
}

// ==========================================
// ইউজার / স্টাফ ম্যানেজমেন্ট API
// ==========================================
async function handleCreateUser(req, res) {
    try {
        const body = req.body || {};
        const name = String(body.name || body.fullName || body.userName || '').trim();
        const phone = String(body.phone || body.mobile || body.phoneNumber || '').trim();
        const email = String(body.email || '').trim();
        const username = String(body.username || body.user || phone || email || '').trim();
        const password = String(body.password || body.pass || '').trim();
        const role = String(body.role || body.type || body.userType || 'staff').trim();

        if (!name && !username && !phone) {
            return res.status(400).json({
                success: false,
                ok: false,
                message: 'Please provide user name, phone, or username.'
            });
        }

        const userRecord = {
            id: String(body.id || `USR-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`),
            name: name || username,
            phone,
            email,
            username,
            password,
            role,
            active: body.active !== undefined ? Boolean(body.active) : true,
            createdAt: new Date().toISOString()
        };

        usersList.unshift(userRecord);
        if (usersList.length > 200) {
            usersList.pop();
        }

        let backupUrl = null;
        try {
            backupUrl = await backupJsonToCloudinary('altoha/users', userRecord.id, userRecord);
        } catch (cloudErr) {
            console.error('User Cloudinary Backup Warning:', cloudErr.message);
        }

        return res.status(201).json({
            success: true,
            ok: true,
            user: userRecord,
            data: userRecord,
            backupUrl,
            message: 'User created successfully.'
        });
    } catch (error) {
        console.error('Create User Error:', error);
        return res.status(500).json({
            success: false,
            ok: false,
            message: error.message || 'Server error while creating user.'
        });
    }
}

function handleGetUsers(req, res) {
    return res.status(200).json({
        success: true,
        ok: true,
        users: usersList,
        items: usersList
    });
}

function handleDeleteUser(req, res) {
    const { id } = req.params;
    const index = usersList.findIndex((u) => u.id === id);
    if (index === -1) {
        return res.status(404).json({
            success: false,
            ok: false,
            message: 'User not found.'
        });
    }

    const [removed] = usersList.splice(index, 1);
    return res.status(200).json({
        success: true,
        ok: true,
        deleted: removed,
        message: 'User deleted successfully.'
    });
}

app.post('/api/users', handleCreateUser);
app.post('/api/create-user', handleCreateUser);
app.post('/api/staff', handleCreateUser);
app.get('/api/users', handleGetUsers);
app.get('/api/staff', handleGetUsers);
app.delete('/api/users/:id', handleDeleteUser);

// ==========================================
// ডিরেক্ট Live Push API
// ==========================================
app.post('/api/live-push', (req, res) => {
    const body = req.body || {};
    const alertItem = {
        id: String(body.id || `LIVE-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`),
        title: String(body.title || body.work || 'New Direction').trim(),
        direction: String(body.direction || body.workDetails || body.title || '').trim(),
        time: String(body.time || body.dateTime || new Date().toLocaleString()).trim(),
        location: String(body.location || body.address || '').trim(),
        mapLink: String(body.mapLink || '').trim(),
        phone: String(body.phone || body.customerNumber || '').trim(),
        createdAt: Date.now()
    };

    liveAlerts.unshift(alertItem);
    if (liveAlerts.length > 100) {
        liveAlerts.pop();
    }

    return res.status(200).json({
        success: true,
        ok: true,
        item: alertItem
    });
});

app.get('/api/live-push', (req, res) => {
    return res.status(200).json({
        success: true,
        ok: true,
        items: liveAlerts
    });
});

// ==========================================
// অর্ডার API
// ==========================================
async function handleCreateOrder(req, res) {
    try {
        const { orderId, service, type, name, phone, address, date } = req.body || {};

        if (!name || !phone || !address) {
            return res.status(400).json({
                success: false,
                message: 'Please fill in your name, phone number, and address.'
            });
        }

        const orderRecord = {
            orderId: orderId || `ALTOHA-${Math.floor(100000 + Math.random() * 900000)}`,
            service: service || 'General Service',
            type: type || 'Standard',
            name: String(name).trim(),
            phone: String(phone).trim(),
            address: String(address).trim(),
            date: date || new Date().toLocaleString(),
            status: 'Processing (Call Confirmation)',
            createdAt: new Date().toISOString()
        };

        recentOrders.unshift(orderRecord);
        if (recentOrders.length > 100) {
            recentOrders.pop();
        }

        let backupUrl = null;
        if (hasCloudinaryConfig()) {
            backupUrl = await backupJsonToCloudinary('altoha/orders', orderRecord.orderId, orderRecord);
        }

        return res.status(200).json({
            success: true,
            orderId: orderRecord.orderId,
            backupUrl,
            message: 'Order received successfully.'
        });
    } catch (error) {
        console.error('Order API Error:', error);
        return res.status(500).json({
            success: false,
            message: error.message || 'Server error while processing order.'
        });
    }
}

app.post('/api/order', handleCreateOrder);
app.post('/api/orders', handleCreateOrder);

// Android অ্যাপের জন্য অর্ডার লিস্ট API
app.get('/api/orders', (req, res) => {
    return res.status(200).json({
        success: true,
        orders: recentOrders
    });
});

// ==========================================
// ফাইল/ছবি আপলোড API (Cloudinary)
// ==========================================
app.post('/api/upload', upload.single('file'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'No file uploaded' });
        }

        if (!hasCloudinaryConfig()) {
            return res.status(500).json({ error: 'Cloudinary cloud_name is not configured' });
        }

        const result = await uploadBufferToCloudinary(req.file.buffer, {
            folder: 'altoha/uploads',
            resource_type: 'auto'
        });

        res.status(200).json({
            message: 'File uploaded successfully',
            url: result.secure_url,
            publicId: result.public_id
        });
    } catch (error) {
        console.error('Upload Error:', error);
        res.status(500).json({ error: 'Failed to upload file' });
    }
});

app.get('/health', (req, res) => res.send('OK'));

// অজানা /api পাথে HTML না পাঠিয়ে JSON 404 রিটার্ন করা
app.use('/api', (req, res) => {
    return res.status(404).json({
        success: false,
