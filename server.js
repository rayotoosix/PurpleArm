require('dotenv').config();
const express = require('express');
const path = require('path');
const cors = require('cors');
const admin = require('firebase-admin');

if (!admin.apps.length) {
  const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON
    ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)
    : require(process.env.FIREBASE_SERVICE_ACCOUNT_PATH || './serviceAccountKey.json');

  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
  });
}

const db = admin.firestore();
const ordersCol = db.collection('orders');

const app = express();
app.use(cors());
app.use(express.json({ limit: '200kb' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

async function createOrder(req, res) {
  try {
    const body = req.body || {};

    // Honeypot check (বট লুকানো ফিল্ড ভরলে ব্লক)
    if (String(body.company_website || '').trim() !== '') {
      return res.status(200).json({ ok: true, orderId: 'IGNORED' });
    }

    const name = String(body.name || '').trim();
    const phone = String(body.phone || '').trim();
    const address = String(body.address || '').trim();
    const service = String(body.service || 'General Supply').trim();
    const type = String(body.type || 'Standard').trim();

    if (name.length < 2 || phone.length < 7 || address.length < 4) {
      return res.status(400).json({
        ok: false,
        message: 'Name, phone, and address are required.',
      });
    }

    const orderId = `ORD-${Date.now().toString().slice(-6)}-${Math.floor(10 + Math.random() * 89)}`;
    const record = {
      orderId,
      name,
      phone,
      address,
      service,
      type,
      status: 'Pending Confirmation',
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    };

    await ordersCol.doc(orderId).set(record);

    return res.status(201).json({
      ok: true,
      orderId,
      message: 'Order submitted successfully.',
    });
  } catch (err) {
    console.error('Order error:', err);
    return res.status(500).json({ ok: false, message: 'Server error.' });
  }
}

app.post('/api/order', createOrder);
app.post('/api/orders', createOrder);

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
