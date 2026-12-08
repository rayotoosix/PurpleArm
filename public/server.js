const express = require('express');
const path = require('path');
const multer = require('multer');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.use(express.json());
// 'public' ফোল্ডার থেকে HTML ফাইল সার্ভ করা
app.use(express.static(path.join(__dirname, 'public')));

// ⚠️ আপনার Supabase Credentials (টেস্টের জন্য সরাসরি বসানো হলো)
const SUPABASE_URL = 'https://smhksyvntphchcdncdyl.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_K07Apez9CT2VeZZFoRBN0g_ijwV5tyL';

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// Multer সেটআপ (ফাইল মেমোরিতে রাখবে, সার্ভারে সেভ করবে না)
const storage = multer.memoryStorage();
const upload = multer({ storage: storage });

// ফাইল আপলোড API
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

// হেলথ চেক (Render এর জন্য)
app.get('/health', (req, res) => res.send('OK'));

// রুট রিকোয়েস্টে index.html পাঠানো
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`));
