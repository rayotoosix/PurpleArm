const express = require('express');
const path = require('path');
const multer = require('multer');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// 'public' ফোল্ডার থেকে HTML ফাইল সার্ভ করা
app.use(express.static(path.join(__dirname, 'public')));

// ⚠️ আপনার Supabase Credentials (টেস্টের জন্য সরাসরি বসানো হলো)
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://smhksyvntphchcdncdyl.supabase.co';
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_K07Apez9CT2VeZZFoRBN0g_ijwV5tyL';

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// Multer সেটআপ (ফাইল মেমোরিতে রাখবে, সার্ভারে সেভ করবে না)
const storage = multer.memoryStorage();
const upload = multer({ storage: storage });

// ১. ফাইল আপলোড API
app.post('/api/upload', upload.single('file'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'No file uploaded' });
        }

        const file = req.file;
        // ইউনিক ফাইলনেম তৈরি (যেমন: 16987654321-image.jpg)
        const fileName = `${Date.now()}-${file.originalname.replace(/\s+/g, '-')}`;

        // Supabase Storage-এ আপলোড (আপনার বাকেটের নাম 'Ryzeem')
        const { data, error } = await supabase.storage
            .from('Ryzeem')
            .upload(fileName, file.buffer, {
                contentType: file.mimetype,
                upsert: false
            });

        if (error) {
            throw error;
        }

        // পাবলিক URL বের করা
        const { data: urlData } = supabase.storage
            .from('Ryzeem')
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

// ২. নতুন অর্ডার রিসিভ করার API (/api/order)
app.post('/api/order', async (req, res) => {
    try {
        const {
            orderId,
            service,
            type,
            name,
            phone,
            address,
            date
        } = req.body || {};

        if (!service || !name || !phone || !address) {
            return res.status(400).json({
                success: false,
                message: 'Please provide service, name, phone, and address.'
            });
        }

        const cleanOrder = {
            order_id: orderId || `ALTOHA-${Math.floor(100000 + Math.random() * 900000)}`,
            service: String(service).trim(),
            service_type: String(type || 'Standard').trim(),
            customer_name: String(name).trim(),
            phone: String(phone).trim(),
            address: String(address).trim(),
            order_date: date || new Date().toISOString(),
            status: 'Pending Call Confirmation'
        };

        const { data, error } = await supabase
            .from('orders')
            .insert([cleanOrder])
            .select();

        if (error) {
            console.warn('Supabase orders table notice:', error.message);
            return res.status(200).json({
                success: true,
                savedToDb: false,
                message: 'Order received successfully. Our team will call to confirm.',
                order: cleanOrder
            });
        }

        return res.status(201).json({
            success: true,
            savedToDb: true,
            message: 'Order saved successfully. Our team will call to confirm.',
            order: data?.[0] || cleanOrder
        });
    } catch (err) {
        console.error('Order API Error:', err);
        return res.status(500).json({
            success: false,
            message: 'Failed to process order on server.'
        });
    }
});

// ৩. সংরক্ষিত অর্ডার লিস্ট দেখার API (/api/orders)
app.get('/api/orders', async (req, res) => {
    try {
        const { data, error } = await supabase
            .from('orders')
            .select('*')
            .order('created_at', { ascending: false })
            .limit(50);

        if (error) {
            return res.status(200).json({
                success: true,
                orders: [],
                note: 'orders table not created yet or RLS restricted.'
            });
        }

        return res.status(200).json({
            success: true,
            orders: data || []
        });
    } catch (err) {
        console.error('Fetch Orders Error:', err);
        return res.status(500).json({
            success: false,
            message: 'Could not load orders.'
        });
    }
});

// হেলথ চেক (Render এর জন্য)
app.get('/health', (req, res) => res.send('OK'));

// রুট রিকোয়েস্টে index.html পাঠানো
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`));
