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

// ডিরেক্ট Live Push API (AL TOHA ADMIN পাঠায়, AL TOHA STUFF পোল করে)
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

// অর্ডার সাবমিট API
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

        // Cloudinary কনফিগার করা থাকলে অর্ডারের JSON ব্যাকআপ raw ফাইল হিসেবে সেভ হবে
        let backupUrl = null;
        if (hasCloudinaryConfig()) {
            const jsonBuffer = Buffer.from(JSON.stringify(orderRecord, null, 2), 'utf8');
            const cloudRes = await uploadBufferToCloudinary(jsonBuffer, {
                folder: 'altoha/orders',
                public_id: orderRecord.orderId,
                resource_type: 'raw',
                overwrite: true
            });
            backupUrl = cloudRes.secure_url;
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

// ফাইল/ছবি আপলোড API (Cloudinary)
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

app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🚀 Altoha Services running on port ${PORT}`));
