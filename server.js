const express = require('express');
const path = require('path');
const multer = require('multer');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// 'public' ফোল্ডার থেকে HTML ফাইল সার্ভ করা
app.use(express.static(path.join(__dirname, 'public')));

// ⚠️ আপনার Supabase Credentials
const SUPABASE_URL = 'https://smhksyvntphchcdncdyl.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_K07Apez9CT2VeZZFoRBN0g_ijwV5tyL';
const BUCKET_NAME = 'Ryzeem';

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// Multer সেটআপ
const storage = multer.memoryStorage();
const upload = multer({ storage: storage });

// অর্ডার সাবমিট API (Supabase Storage -> Ryzeem bucket)
app.post('/api/order', async (req, res) => {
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

        const filePath = `orders/${orderRecord.orderId}.json`;
        const fileBuffer = Buffer.from(JSON.stringify(orderRecord, null, 2), 'utf8');

        const { error: storageError } = await supabase.storage
            .from(BUCKET_NAME)
            .upload(filePath, fileBuffer, {
                contentType: 'application/json',
                upsert: true
            });

        if (storageError) {
            console.error('Supabase Order Storage Error:', storageError);
            return res.status(500).json({
                success: false,
                message: storageError.message || 'Failed to save order in Supabase storage.'
            });
        }

        return res.status(200).json({
            success: true,
            orderId: orderRecord.orderId,
            message: 'Order received successfully.'
        });
    } catch (error) {
        console.error('Order API Error:', error);
        return res.status(500).json({
            success: false,
            message: 'Server error while processing order.'
        });
    }
});

// ফাইল আপলোড API
app.post('/api/upload', upload.single('file'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'No file uploaded' });
        }

        const file = req.file;
        const fileName = `${Date.now()}-${file.originalname.replace(/\s+/g, '-')}`;

        const { data, error } = await supabase.storage
            .from(BUCKET_NAME)
            .upload(fileName, file.buffer, {
                contentType: file.mimetype,
                upsert: false
            });

        if (error) throw error;

        const { data: urlData } = supabase.storage
            .from(BUCKET_NAME)
            .getPublicUrl(fileName);

        res.status(200).json({
            message: 'File uploaded successfully',
            url: urlData.publicUrl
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
