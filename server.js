// server.js - AL-TOHA - Website + ADMIN + STAFF - 1 Server
const express = require('express');
const admin = require('firebase-admin');
const multer = require('multer');
const path = require('path');

const app = express();
app.use(express.static(__dirname));
app.use(express.json());

// --- 1. Firebase কানেকশন - Key ঠিক করা ---
let serviceAccount;
if (process.env.FIREBASE_SERVICE_ACCOUNT) {
  // Render এ - Environment থেকে নিবে
  serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
} else {
  // কম্পিউটারে - ফাইল থেকে নিবে
  serviceAccount = require('./serviceAccountKey.json');
}

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
  storageBucket: 'nova-7100c.appspot.com' // তোমার প্রজেক্টের Bucket - Firebase > Storage এ গিয়ে মিলিয়ে নিও
});
const db = admin.firestore();
const bucket = admin.storage().bucket();

// --- 2. হোম পেজ - তোমার index.html ---
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// --- 3. ORDER নেওয়া - তোমার HTML এর fetch('/api/order') এইখানে আসে ---
app.post('/api/order', async (req, res) => {
  try {
    const { orderId, service, type, name, phone, address, date } = req.body;
    await db.collection('orders').doc(orderId).set({
      orderId, service, type, name, phone, address, date,
      status: 'Processing (Call Confirmation)',
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
    console.log('New Order:', orderId, service);
    res.json({ success: true, orderId });
  } catch (e) {
    console.log('Order Error:', e.message);
    res.status(500).json({ success: false, message: e.message });
  }
});

// --- 4. সব ORDER দেখা - ADMIN APP এর জন্য ---
app.get('/api/orders', async (req, res) => {
  try {
    const snap = await db.collection('orders').orderBy('createdAt', 'desc').limit(100).get();
    const orders = snap.docs.map(d => d.data());
    res.json({ success: true, orders });
  } catch (e) {
    res.json({ success: false, error: e.message });
  }
});

// --- 5. ORDER Status চেঞ্জ - STAFF APP এর জন্য ---
app.post('/api/order-status', async (req, res) => {
  try {
    const { orderId, status, technician } = req.body;
    await db.collection('orders').doc(orderId).update({ status, technician });
    res.json({ success: true });
  } catch (e) {
    res.json({ success: false, error: e.message });
  }
});

// --- 6. ছবি আপলোড - Storage এ যাবে ---
const upload = multer({ storage: multer.memoryStorage() });
app.post('/api/upload', upload.single('image'), async (req, res) => {
  try {
    const fileName = `uploads/${Date.now()}-${req.file.originalname}`;
    const file = bucket.file(fileName);
    await file.save(req.file.buffer, { metadata: { contentType: req.file.mimetype } });
    await file.makePublic();
    const url = `https://storage.googleapis.com/${bucket.name}/${fileName}`;
    await db.collection('files').add({ url, fileName, createdAt: admin.firestore.FieldValue.serverTimestamp() });
    res.json({ success: true, url });
  } catch (e) {
    res.json({ success: false, error: e.message });
  }
});

// --- 7. সব ছবি দেখা ---
app.get('/api/files', async (req, res) => {
  try {
    const [files] = await bucket.getFiles({ prefix: 'uploads/' });
    const urls = files.map(f => `https://storage.googleapis.com/${bucket.name}/${f.name}`);
    res.json({ success: true, files: urls });
  } catch (e) {
    res.json({ success: false, error: e.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`AL-TOHA Server চলতেছে: http://localhost:${PORT}`));
