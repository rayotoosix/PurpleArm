// server.js - AL-TOHA - Website + ADMIN + STAFF - 1 Server (Real-time Enabled)
const express = require('express');
const admin = require('firebase-admin');
const multer = require('multer');
const path = require('path');

const app = express();
app.use(express.static(__dirname));
app.use(express.json());

// --- CORS (Flutter Web / Android / Render থেকে কানেক্ট করার জন্য) ---
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// --- 1. Firebase কানেকশন ---
let serviceAccount;
if (process.env.FIREBASE_SERVICE_ACCOUNT) {
  serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
} else {
  serviceAccount = require('./serviceAccountKey.json');
}

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
  storageBucket: 'nova-7100c.appspot.com'
});

const db = admin.firestore();
const bucket = admin.storage().bucket();

// --- Real-time SSE ক্লায়েন্ট লিস্ট (Admin + Staff সবার লাইভ কানেকশন) ---
const sseClients = new Set();

function broadcast(event, payload) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of sseClients) {
    // নির্দিষ্ট স্টাফের জন্য ফিল্টার থাকলে শুধু তাকে পাঠাবে, Admin সবাইকে পাবে
    if (client.role === 'staff' && event === 'order_assigned') {
      if (payload.assignedStaffId && client.staffId !== payload.assignedStaffId) continue;
    }
    client.res.write(msg);
  }
}

// Firestore লাইভ লিসেনার -> অর্ডার বদলালেই Admin ও Staff অ্যাপে পুশ হবে
db.collection('orders').onSnapshot((snapshot) => {
  snapshot.docChanges().forEach((change) => {
    const data = change.doc.data();
    if (change.type === 'added') {
      broadcast('order_added', data);
    } else if (change.type === 'modified') {
      broadcast('order_updated', data);
      if (data.assignedStaffId) {
        broadcast('order_assigned', data);
      }
    }
  });
}, (err) => {
  console.log('Firestore Snapshot Error:', err.message);
});

// --- 2. হোম পেজ - index.html ---
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// --- 2.1 Real-time Stream Endpoint (Admin App & Staff App এখানে কানেক্ট থাকবে) ---
// Admin:  GET /api/stream?role=admin
// Staff:  GET /api/stream?role=staff&staffId=STF-101
app.get('/api/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const client = {
    res,
    role: req.query.role || 'admin',
    staffId: req.query.staffId || null,
  };
  sseClients.add(client);
  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, role: client.role })}\n\n`);

  const keepAlive = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => {
    clearInterval(keepAlive);
    sseClients.delete(client);
  });
});

// --- 3. ORDER নেওয়া - ওয়েবসাইট থেকে ---
app.post('/api/order', async (req, res) => {
  try {
    const {
      orderId,
      service,
      serviceType,
      type,
      name,
      phone,
      district,
      address,
      date,
      preferredDate,
      preferredTime,
      timeSlot,
      notes,
      dispatchNote,
      staffNote,
      amountSar,
      lat,
      lng
    } = req.body;

    const finalDate = preferredDate || date || new Date().toISOString();
    const finalTime = preferredTime || timeSlot || '-';
    const finalNote = notes || dispatchNote || staffNote || '';

    const docData = {
      orderId,
      service: service || '',
      serviceType: serviceType || type || 'Standard',
      type: type || 'helper',
      name: name || '',
      phone: phone || '',
      district: district || '',
      address: address || '',
      date: finalDate,
      preferredDate: finalDate,
      preferredTime: finalTime,
      notes: finalNote,
      dispatchNote: dispatchNote || finalNote,
      staffNote: staffNote || finalNote,
      amountSar: Number(amountSar) || 0,
      lat: Number(lat) || 24.7136,
      lng: Number(lng) || 46.6753,
      status: 'Pending',
      assignedStaffId: null,
      assignedStaffName: null,
      assignedStaffRole: null,
      staffAccepted: false,
      declineReason: '',
      declinedBy: '',
      proofPhotoUrl: null,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };

    await db.collection('orders').doc(orderId).set(docData);
    console.log('New Order:', orderId, service, district, finalTime);
    res.json({ success: true, orderId });
  } catch (e) {
    console.log('Order Error:', e.message);
    res.status(500).json({ success: false, message: e.message });
  }
});

// --- 4. সব ORDER দেখা - ADMIN APP ---
app.get('/api/orders', async (req, res) => {
  try {
    const snap = await db.collection('orders').orderBy('createdAt', 'desc').limit(100).get();
    const orders = snap.docs.map(d => d.data());
    res.json({ success: true, orders });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// --- 4.1 ORDER অ্যাসাইন করা - ADMIN APP -> রিয়েলটাইমে STAFF APP-এ যাবে ---
app.post('/api/assign', async (req, res) => {
  try {
    const { orderId, staffId, staffName, staffRole } = req.body;
    if (!orderId || !staffId) {
      return res.status(400).json({ success: false, error: 'orderId & staffId required' });
    }
    const updateData = {
      status: 'Assigned',
      assignedStaffId: staffId,
      assignedStaffName: staffName || '',
      assignedStaffRole: staffRole || '',
      technician: staffName || '',
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };
    await db.collection('orders').doc(orderId).update(updateData);
    console.log(`Assigned ${orderId} -> ${staffName} (${staffId})`);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// --- 4.2 নির্দিষ্ট স্টাফের অ্যাসাইন করা অর্ডার দেখা - STAFF APP ---
app.get('/api/staff/:staffId/orders', async (req, res) => {
  try {
    const snap = await db
      .collection('orders')
      .where('assignedStaffId', '==', req.params.staffId)
      .get();
    const orders = snap.docs.map(d => d.data());
    res.json({ success: true, orders });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// --- 5. ORDER Status চেঞ্জ - STAFF APP / ADMIN APP ---
app.post('/api/order-status', async (req, res) => {
  try {
    const { orderId, status, technician, proofPhotoUrl } = req.body;
    const updateData = {
      status,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };
    if (technician !== undefined) updateData.technician = technician;
    if (proofPhotoUrl !== undefined) updateData.proofPhotoUrl = proofPhotoUrl;

    await db.collection('orders').doc(orderId).update(updateData);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// --- 5.1 STAFF ACCOUNTS CRUD - ADMIN APP এর জন্য ---
app.get('/api/staff', async (req, res) => {
  try {
    const snap = await db.collection('staff_accounts').get();
    const staff = snap.docs.map(d => d.data());
    res.json({ success: true, staff });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/staff', async (req, res) => {
  try {
    const staffData = req.body;
    if (!staffData.id) return res.status(400).json({ success: false, error: 'id required' });
    await db.collection('staff_accounts').doc(staffData.id).set({
      ...staffData,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    broadcast('staff_updated', staffData);
    res.json({ success: true, staff: staffData });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.put('/api/staff/:id', async (req, res) => {
  try {
    const staffData = { ...req.body, id: req.params.id };
    await db.collection('staff_accounts').doc(req.params.id).set({
      ...staffData,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    broadcast('staff_updated', staffData);
    res.json({ success: true, staff: staffData });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.delete('/api/staff/:id', async (req, res) => {
  try {
    await db.collection('staff_accounts').doc(req.params.id).delete();
    broadcast('staff_deleted', { id: req.params.id });
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// --- 6. ছবি আপলোড - Storage এ যাবে ---
const upload = multer({ storage: multer.memoryStorage() });
app.post('/api/upload', upload.single('image'), async (req, res) => {
  try {
    const folder = req.body.folder || 'uploads'; // uploads | staff_avatars | staff_docs | order_proofs
    const fileName = `${folder}/${Date.now()}-${req.file.originalname}`;
    const file = bucket.file(fileName);
    await file.save(req.file.buffer, { metadata: { contentType: req.file.mimetype } });
    await file.makePublic();
    const url = `https://storage.googleapis.com/${bucket.name}/${fileName}`;
    await db.collection('files').add({ url, fileName, createdAt: admin.firestore.FieldValue.serverTimestamp() });
    res.json({ success: true, url, fileName });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// --- 7. সব ছবি দেখা ---
app.get('/api/files', async (req, res) => {
  try {
    const [files] = await bucket.getFiles({ prefix: 'uploads/' });
    const urls = files.map(f => `https://storage.googleapis.com/${bucket.name}/${f.name}`);
    res.json({ success: true, files: urls });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`AL-TOHA Server চলতেছে: http://localhost:${PORT}`));
