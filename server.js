// server.js - AL-TOHA - Website + ADMIN + STAFF - 1 Server (Real-time + AI Enabled)
try { require('dotenv').config(); } catch (_) {} // dotenv ইনস্টল না থাকলেও Render env নিয়ে চলবে
const express = require('express');
const admin = require('firebase-admin');
const multer = require('multer');
const path = require('path');

const app = express();
app.use(express.static(__dirname));
app.use(express.json({ limit: '15mb' })); // imageBase64 সাপোর্টের জন্য 15mb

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
  storageBucket: 'nova-7100c.appspot.com',
});

const db = admin.firestore();
const bucket = admin.storage().bucket();

// --- Riyadh Time Helpers (Asia/Riyadh) ---
function getRiyadhTimeString() {
  return new Date().toLocaleString('en-GB', { timeZone: 'Asia/Riyadh' });
}

function getRiyadhClockInfo() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Riyadh',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());

  const weekday = parts.find(p => p.type === 'weekday')?.value || '';
  const rawHour = Number(parts.find(p => p.type === 'hour')?.value || 0);
  const hour = rawHour === 24 ? 0 : rawHour;
  return {
    weekday,
    hour,
    isFriday: weekday === 'Fri',
    isNightWindow: hour >= 22 || hour < 7, // রাত ১০টা - সকাল ৭টা
    formatted: getRiyadhTimeString(),
  };
}

// --- Helper Functions ---
function stripDataUrlPrefix(b64) {
  const s = String(b64 || '').trim();
  const idx = s.indexOf('base64,');
  return idx !== -1 ? s.slice(idx + 7) : s;
}

function parseJsonSafe(raw) {
  const cleaned = String(raw || '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

function canonicalRole(raw) {
  const s = String(raw || '').toLowerCase();
  if (s.includes('plumb')) return 'plumber';
  if (s.includes('electr') || s.includes('wire') || s.includes('wiring') || s.includes('cctv')) return 'electrician';
  if (s.includes('clean') || s.includes('majlis') || s.includes('sofa') || s.includes('carpet')) return 'cleaner';
  if (s.includes('pest')) return 'pest';
  if (/\bac\b/.test(s) || s.includes('air condition') || s.includes('hvac') || s.includes('cooling')) return 'ac';
  if (s.includes('general')) return 'general';
  return s.trim();
}

function rolesMatch(staffRole, orderCategory) {
  const sr = canonicalRole(staffRole);
  const oc = canonicalRole(orderCategory);
  if (!oc || oc === 'general') return true;
  if (!sr) return false;
  return sr === oc || sr.includes(oc) || oc.includes(sr);
}

async function uploadBase64ToStorage(imageBase64, imageMime = 'image/jpeg', folder = 'chat_photos') {
  try {
    const cleanB64 = stripDataUrlPrefix(imageBase64);
    if (!cleanB64) return null;
    const buffer = Buffer.from(cleanB64, 'base64');
    const ext = imageMime.includes('png') ? 'png' : (imageMime.includes('webp') ? 'webp' : 'jpg');
    const fileName = `${folder}/${Date.now()}-${Math.floor(Math.random() * 10000)}.${ext}`;
    const file = bucket.file(fileName);
    await file.save(buffer, { metadata: { contentType: imageMime || 'image/jpeg' } });
    await file.makePublic();
    return `https://storage.googleapis.com/${bucket.name}/${fileName}`;
  } catch (e) {
    console.log('Base64 Upload Error:', e.message);
    return null;
  }
}

// --- Gemini 2.0 Flash Config (2 Keys + Auto Rotation) ---
const GEMINI_CHAT_KEY = process.env.GEMINI_CHAT_KEY || '';
const GEMINI_ASSIGN_KEY = process.env.GEMINI_ASSIGN_KEY || '';
const GEMINI_MODEL = 'gemini-2.0-flash';

async function logAiError(source, errorMsg, extra = {}) {
  try {
    const riyadhTime = getRiyadhTimeString();
    await db.collection('ai_logs').add({
      source,
      error: String(errorMsg),
      extra,
      riyadhTime,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    broadcast('ai_error', { source, error: String(errorMsg), riyadhTime });
  } catch (e) {
    console.log('AI Log Error:', e.message);
  }
}

async function callGemini(apiKey, contents, systemInstruction = '', jsonMode = false) {
  if (!apiKey) throw new Error('Gemini API key is missing in .env');
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${apiKey}`;

  const body = {
    contents,
    generationConfig: {
      temperature: jsonMode ? 0.2 : 0.4,
      ...(jsonMode ? { responseMimeType: 'application/json' } : {}),
    },
  };
  if (systemInstruction) {
    body.systemInstruction = { parts: [{ text: systemInstruction }] };
  }

  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Gemini HTTP ${resp.status}: ${errText}`);
  }
  const data = await resp.json();
  return (data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
}

// Key 1 দিয়ে চেষ্টা করবে, ফেইল/লিমিট হলে Key 2 ব্যাকআপ হিসেবে চালাবে এবং Admin-কে লগ করবে
async function callChatGeminiWithRotation(contents, systemInstruction = '', jsonMode = false) {
  try {
    return await callGemini(GEMINI_CHAT_KEY, contents, systemInstruction, jsonMode);
  } catch (err1) {
    console.log('GEMINI_CHAT_KEY failed, rotating to GEMINI_ASSIGN_KEY:', err1.message);
    await logAiError('CHAT_KEY_1_FALLBACK', err1.message);
    return await callGemini(GEMINI_ASSIGN_KEY, contents, systemInstruction, jsonMode);
  }
}

// --- Real-time SSE ক্লায়েন্ট লিস্ট (Admin + Staff সবার লাইভ কানেকশন) ---
const sseClients = new Set();

function broadcast(event, payload) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of sseClients) {
    if (client.res.writableEnded || client.res.destroyed) {
      sseClients.delete(client);
      continue;
    }
    // নির্দিষ্ট স্টাফের জন্য ফিল্টার থাকলে শুধু তাকে পাঠাবে, Admin সবাইকে পাবে
    if (client.role === 'staff' && event === 'order_assigned') {
      if (payload.assignedStaffId && client.staffId !== payload.assignedStaffId) continue;
    }
    try {
      client.res.write(msg);
    } catch (_) {
      sseClients.delete(client);
    }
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

// --- Official Price Table & Settings Data ---
const INITIAL_ADMIN_SETTINGS = {
  visitChargeInside: 50,
  visitChargeOutside: 80,
  visitChargeOutsideMax: 100,
  visitChargeFreeIfWorkConfirmed: true,
  emergencyCharge: 50,             // রাত ১০টা – সকাল ৭টা / জরুরি সার্ভিস
  fridayCharge: 30,                // শুক্রবার ও সরকারি ছুটির দিন
  perKmCharge: 2,                  // ২০ কিমির বেশি দূরত্বে প্রতি কিমি
  materialProfitPercent: 15,       // আমাদের সরবরাহ করা মালামালের ওপর +15%
  normalCleaningPercent: '60-70%', // ডিপ ক্লিনিংয়ের 60–70%
  vatNote: 'Applicable VAT will be mentioned in the final quotation.',
};

const INITIAL_PRICE_TABLE = [
  // 2. CLEANER (ক্লিনিং সার্ভিস)
  { service: 'Cleaner', task: '1 Room Cleaning', basePrice: 80, minPrice: 80, maxPrice: 100, unit: 'per room' },
  { service: 'Cleaner', task: 'Studio Flat Cleaning', basePrice: 150, minPrice: 150, maxPrice: 180, unit: 'per unit' },
  { service: 'Cleaner', task: '1 Bedroom Flat Cleaning', basePrice: 200, minPrice: 200, maxPrice: 200, unit: 'per unit' },
  { service: 'Cleaner', task: '2 Bedroom Flat Cleaning', basePrice: 280, minPrice: 280, maxPrice: 280, unit: 'per unit' },
  { service: 'Cleaner', task: '3 Bedroom Flat Cleaning', basePrice: 380, minPrice: 380, maxPrice: 380, unit: 'per unit' },
  { service: 'Cleaner', task: 'Small Villa Deep Cleaning', basePrice: 800, minPrice: 800, maxPrice: 1000, unit: 'per villa' },
  { service: 'Cleaner', task: 'Large Villa Deep Cleaning', basePrice: 1200, minPrice: 1200, maxPrice: 1800, unit: 'per villa' },
  { service: 'Cleaner', task: 'Majlis Cleaning', basePrice: 200, minPrice: 200, maxPrice: 300, unit: 'per majlis' },
  { service: 'Cleaner', task: 'Istiraha Cleaning', basePrice: 400, minPrice: 400, maxPrice: 700, unit: 'per istiraha' },
  { service: 'Cleaner', task: 'Normal Cleaning', basePrice: 0, minPrice: 0, maxPrice: 0, unit: '60-70% of deep cleaning' },
  { service: 'Cleaner', task: 'Moving Cleaning', basePrice: 500, minPrice: 500, maxPrice: 800, unit: 'per unit' },
  { service: 'Cleaner', task: 'After Construction Cleaning', basePrice: 800, minPrice: 800, maxPrice: 1500, unit: 'per site' },
  { service: 'Cleaner', task: 'Sofa Cleaning', basePrice: 40, minPrice: 40, maxPrice: 40, unit: 'per seat' },
  { service: 'Cleaner', task: 'Arabic Majlis Sofa', basePrice: 250, minPrice: 250, maxPrice: 350, unit: 'per set' },
  { service: 'Cleaner', task: 'Carpet Cleaning', basePrice: 80, minPrice: 80, maxPrice: 80, unit: 'starting per piece' },
  { service: 'Cleaner', task: 'Curtain Cleaning', basePrice: 50, minPrice: 50, maxPrice: 50, unit: 'per panel' },
  { service: 'Cleaner', task: 'Kitchen Deep Cleaning', basePrice: 250, minPrice: 250, maxPrice: 350, unit: 'per kitchen' },
  { service: 'Cleaner', task: 'Bathroom Cleaning', basePrice: 100, minPrice: 100, maxPrice: 120, unit: 'per bathroom' },
  { service: 'Cleaner', task: 'Fridge Cleaning', basePrice: 100, minPrice: 100, maxPrice: 130, unit: 'per unit' },
  { service: 'Cleaner', task: 'Oven / Stove Cleaning', basePrice: 120, minPrice: 120, maxPrice: 150, unit: 'per unit' },
  { service: 'Cleaner', task: 'Window Cleaning', basePrice: 35, minPrice: 35, maxPrice: 35, unit: 'per window' },
  { service: 'Cleaner', task: 'Roof / Satah Cleaning', basePrice: 200, minPrice: 200, maxPrice: 300, unit: 'per roof' },

  // 3. PLUMBER (প্লাম্বিং সার্ভিস)
  { service: 'Plumber', task: 'Water Pipe Leak Repair', basePrice: 150, minPrice: 150, maxPrice: 300, unit: 'per job' },
  { service: 'Plumber', task: 'Wall Pipe Leak Repair', basePrice: 400, minPrice: 400, maxPrice: 800, unit: 'per job' },
  { service: 'Plumber', task: 'Tap Leak Repair', basePrice: 80, minPrice: 80, maxPrice: 100, unit: 'per tap' },
  { service: 'Plumber', task: 'Tap / Mixer Change', basePrice: 120, minPrice: 120, maxPrice: 120, unit: 'per unit' },
  { service: 'Plumber', task: 'Shower Change', basePrice: 150, minPrice: 150, maxPrice: 150, unit: 'per unit' },
  { service: 'Plumber', task: 'Flush Tank Repair', basePrice: 120, minPrice: 120, maxPrice: 180, unit: 'per unit' },
  { service: 'Plumber', task: 'Commode Repair / Change', basePrice: 200, minPrice: 200, maxPrice: 350, unit: 'per unit' },
  { service: 'Plumber', task: 'Basin Repair / Change', basePrice: 180, minPrice: 180, maxPrice: 250, unit: 'per unit' },
  { service: 'Plumber', task: 'Bathroom Drain Jam Unblock', basePrice: 120, minPrice: 120, maxPrice: 180, unit: 'per job' },
  { service: 'Plumber', task: 'Kitchen Drain Jam Unblock', basePrice: 120, minPrice: 120, maxPrice: 180, unit: 'per job' },

  // 4. ELECTRICIAN (ইলেকট্রিক্যাল সার্ভিস)
  { service: 'Electrician', task: 'Ceiling Fan Install', basePrice: 100, minPrice: 100, maxPrice: 120, unit: 'per piece' },
  { service: 'Electrician', task: 'Fan Repair', basePrice: 80, minPrice: 80, maxPrice: 120, unit: 'per unit' },
  { service: 'Electrician', task: 'Light Install', basePrice: 50, minPrice: 50, maxPrice: 70, unit: 'per piece' },
  { service: 'Electrician', task: 'Chandelier Install', basePrice: 180, minPrice: 180, maxPrice: 350, unit: 'per unit' },
  { service: 'Electrician', task: 'Spot Light Install', basePrice: 50, minPrice: 50, maxPrice: 70, unit: 'per piece' },
  { service: 'Electrician', task: 'Switch / Socket Change', basePrice: 50, minPrice: 50, maxPrice: 70, unit: 'per point' },
  { service: 'Electrician', task: 'New Wiring', basePrice: 350, minPrice: 350, maxPrice: 600, unit: 'per room' },
  { service: 'Electrician', task: 'Breaker / DB Board Repair', basePrice: 150, minPrice: 150, maxPrice: 300, unit: 'per job' },
  { service: 'Electrician', task: 'New DB Board Install', basePrice: 450, minPrice: 450, maxPrice: 700, unit: 'per board' },
  { service: 'Electrician', task: 'AC Electrical Line', basePrice: 180, minPrice: 180, maxPrice: 250, unit: 'per line' },
];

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

  const keepAlive = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) res.write(': ping\n\n');
  }, 25000);
  req.on('close', () => {
    clearInterval(keepAlive);
    sseClients.delete(client);
  });
});

// --- 2.2 AI CHAT + VISION (API KEY 1 + Rotation to KEY 2) ---
app.post('/api/chat', async (req, res) => {
  try {
    const {
      userId,
      message = '',
      imageBase64 = null,
      imageMime = 'image/jpeg',
      location = {},
      history = [],
    } = req.body;

    const area = typeof location === 'string' ? location : (location?.area || '');
    const coords = (location && typeof location === 'object' && location.coords) ? location.coords : null;
    const clock = getRiyadhClockInfo();

    // Live Firestore priceTable & adminSettings রিড করা + ছবি থাকলে Storage-এ আপলোড
    const [priceSnap, settingsDoc, photoUrl] = await Promise.all([
      db.collection('priceTable').get(),
      db.collection('adminSettings').doc('default').get(),
      imageBase64 ? uploadBase64ToStorage(imageBase64, imageMime, 'chat_photos') : Promise.resolve(null),
    ]);

    const priceTable = priceSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    const settings = settingsDoc.exists ? settingsDoc.data() : INITIAL_ADMIN_SETTINGS;

    const systemPrompt = `
You are a smart, polite human receptionist for AL-TOHA Home Services Company in Riyadh, Saudi Arabia.
Current Riyadh Time: ${clock.formatted} (${clock.weekday}). Night/Emergency window (10PM-7AM) active now: ${clock.isNightWindow}. Friday active now: ${clock.isFriday}.

STRICT RULES:
1. Reply in the EXACT language the customer used: Arabic -> Arabic, English -> English, Bengali -> Bengali, Hindi/Urdu -> same language.
2. If any key info is missing, politely ask for: (a) What is the problem? (b) A photo of the problem (c) Area in Riyadh (e.g., Al-Naseem, Al-Rawda, Al-Aziziya).
3. If a photo is provided, use Vision to detect: Problem Description, Category ("Electrician" | "Plumber" | "Cleaner" | "AC"), Severity ("Small" | "Medium" | "Large").
4. Use ONLY this live Firestore priceTable (SAR):
${JSON.stringify(priceTable.length ? priceTable : INITIAL_PRICE_TABLE)}
5. Common charges & official terms (SAR):
   - Visit Charge Inside Riyadh: ${settings.visitChargeInside} SAR
   - Visit Charge Outside Riyadh: ${settings.visitChargeOutside}-${settings.visitChargeOutsideMax || 100} SAR
   - Visit Charge is completely FREE if the customer confirms the work.
   - Emergency / Night Service (10 PM - 7 AM): +${settings.emergencyCharge} SAR
   - Friday / Public Holiday: +${settings.fridayCharge} SAR
   - Distance > 20 km: +${settings.perKmCharge} SAR per km
   - Company-supplied materials: +${settings.materialProfitPercent}% (extra materials & spare parts charged separately).
   - Normal cleaning is ${settings.normalCleaningPercent || '60-70%'} of deep cleaning price.
   - Final price is communicated before work begins. Applicable VAT will be mentioned in the final quotation.
6. NEVER give a final fixed price. Give ONLY an estimated range and ALWAYS include (translated to customer's language):
   "This is estimated price only. Staff will visit and confirm final price."
7. If the problem is too big (Full Villa Wiring, Full Renovation, Full Building, New Villa Full Electric):
   Say (in customer's language): "Free visit needed. Staff will visit and give quotation." Do NOT give a price.
8. Payment is strictly Cash after work or STC Pay after work. Never ask for online payment.
9. Set "readyToConfirm": true once you have provided an estimate or "Free visit needed" response and the problem/area are clear.
10. Set "customerConfirmed": true ONLY if the customer explicitly said Yes / Confirm / OK / Book / হ্যাঁ / কনফার্ম / موافق / تأكيد in response to an estimate.
11. Respond ONLY in valid JSON matching this exact schema:
{
  "reply": "string (polite, natural WhatsApp-style reply in customer language)",
  "category": "Electrician" | "Plumber" | "Cleaner" | "AC" | "General Service",
  "problem": "short problem description",
  "severity": "Small" | "Medium" | "Large" | "",
  "estimatedPrice": "e.g. 150 - 300 SAR or Visit Only",
  "visitCharge": 50,
  "readyToConfirm": true/false,
  "customerConfirmed": true/false
}
`;

    const contents = [];
    if (Array.isArray(history)) {
      for (const h of history.slice(-6)) {
        if (!h || !h.text) continue;
        contents.push({
          role: h.role === 'bot' ? 'model' : 'user',
          parts: [{ text: String(h.text) }],
        });
      }
    }

    const userParts = [
      {
        text: `User ID: ${userId || 'guest'}\nSelected Area: ${area || 'Not specified'}\nCustomer Message: ${message || 'Customer uploaded a photo for inspection.'}`,
      },
    ];
    if (imageBase64) {
      userParts.push({
        inlineData: {
          mimeType: imageMime || 'image/jpeg',
          data: stripDataUrlPrefix(imageBase64),
        },
      });
    }
    contents.push({ role: 'user', parts: userParts });

    const raw = await callChatGeminiWithRotation(contents, systemPrompt, true);
    let parsed;
    try {
      parsed = parseJsonSafe(raw);
    } catch {
      parsed = {
        reply: raw,
        category: 'General Service',
        problem: message,
        severity: '',
        estimatedPrice: '',
        visitCharge: settings.visitChargeInside,
        readyToConfirm: false,
        customerConfirmed: false,
      };
    }

    return res.json({
      success: true,
      reply: parsed.reply,
      readyToConfirm: Boolean(parsed.readyToConfirm),
      customerConfirmed: Boolean(parsed.customerConfirmed),
      photoUrl: photoUrl || null,
      orderDraft: {
        userId: userId || 'guest',
        area: area || 'Al Naseem Al Sharqi',
        location,
        lat: coords?.lat ?? null,
        lng: coords?.lng ?? null,
        category: parsed.category || 'General Service',
        problem: parsed.problem || message,
        severity: parsed.severity || '',
        photoUrl: photoUrl || null,
        estimatedPrice: parsed.estimatedPrice || '',
        visitCharge: Number(parsed.visitCharge) || settings.visitChargeInside,
      },
    });
  } catch (e) {
    console.log('Chat AI Error:', e.message);
    await logAiError('CHAT_AI_FATAL', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

// --- 2.3 PRICE TABLE ROUTES (GET / SEED / UPDATE) ---
app.get('/api/priceTable', async (req, res) => {
  try {
    const [snap, settingsDoc] = await Promise.all([
      db.collection('priceTable').get(),
      db.collection('adminSettings').doc('default').get(),
    ]);
    res.json({
      success: true,
      priceTable: snap.docs.map(d => ({ id: d.id, ...d.data() })),
      adminSettings: settingsDoc.exists ? settingsDoc.data() : INITIAL_ADMIN_SETTINGS,
    });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// প্রথমবার সেটআপ বা রিসেট করার জন্য (replace: true পাঠালে পুরোনো আইটেম মুছে নতুনগুলো বসাবে)
app.post('/api/priceTable/seed', async (req, res) => {
  try {
    const batch = db.batch();
    if (req.body?.replace === true || req.query?.replace === 'true') {
      const existing = await db.collection('priceTable').get();
      existing.docs.forEach(doc => batch.delete(doc.ref));
    }
    for (const item of INITIAL_PRICE_TABLE) {
      const docId = `${item.service}_${item.task}`.toLowerCase().replace(/[^a-z0-9]+/g, '_');
      batch.set(db.collection('priceTable').doc(docId), {
        ...item,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
    }
    batch.set(db.collection('adminSettings').doc('default'), {
      ...INITIAL_ADMIN_SETTINGS,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    await batch.commit();
    broadcast('price_table_updated', { seeded: true, count: INITIAL_PRICE_TABLE.length });
    res.json({ success: true, count: INITIAL_PRICE_TABLE.length });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/priceTable/update', async (req, res) => {
  try {
    const { id, service, task, basePrice, minPrice, maxPrice, unit, adminSettings } = req.body;
    if (adminSettings && typeof adminSettings === 'object') {
      await db.collection('adminSettings').doc('default').set({
        ...adminSettings,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
    }
    if (id || (service && task)) {
      const docId = id || `${service}_${task}`.toLowerCase().replace(/[^a-z0-9]+/g, '_');
      const updateObj = {
        ...(service ? { service } : {}),
        ...(task ? { task } : {}),
        ...(basePrice !== undefined ? { basePrice: Number(basePrice) } : {}),
        ...(minPrice !== undefined ? { minPrice: Number(minPrice) } : {}),
        ...(maxPrice !== undefined ? { maxPrice: Number(maxPrice) } : {}),
        ...(unit ? { unit } : {}),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      };
      await db.collection('priceTable').doc(docId).set(updateObj, { merge: true });
      broadcast('price_table_updated', { id: docId, ...updateObj });
    }
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// --- 2.4 AI Error Logs (Admin App-এ Key Rotation এরর দেখার জন্য) ---
app.get('/api/ai-logs', async (req, res) => {
  try {
    const snap = await db.collection('ai_logs').orderBy('createdAt', 'desc').limit(50).get();
    res.json({ success: true, logs: snap.docs.map(d => ({ id: d.id, ...d.data() })) });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// --- 3. ORDER নেওয়া - ওয়েবসাইট ফর্ম থেকে (আগের সব ফিল্ড অপরিবর্তিত) ---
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
      lng,
    } = req.body;

    const finalOrderId = orderId || `ALTOHA-${Math.floor(100000 + Math.random() * 900000)}`;
    const finalDate = preferredDate || date || getRiyadhTimeString();
    const finalTime = preferredTime || timeSlot || '-';
    const finalNote = notes || dispatchNote || staffNote || '';

    const docData = {
      orderId: finalOrderId,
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

    await db.collection('orders').doc(finalOrderId).set(docData);
    console.log('New Order:', finalOrderId, service, district, finalTime);
    res.json({ success: true, orderId: finalOrderId });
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

// --- 4.1 ORDER অ্যাসাইন করা (Admin Manual + AI Auto-Assign — আপনার Firestore অনুযায়ী আপডেটেড) ---
app.post('/api/assign', async (req, res) => {
  try {
    const { orderId, staffId, staffName, staffRole, orderData } = req.body;

    // A) Existing Admin App Manual Assign flow (100% preserved)
    if (orderId && staffId) {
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
      return res.json({ success: true });
    }

    // B) AI Auto-Assign flow (From Website Chat Bot — API KEY 2)
    if (orderData && typeof orderData === 'object') {
      const newOrderId = orderData.orderId || `ALTOHA-${Math.floor(100000 + Math.random() * 900000)}`;
      const locObj = (orderData.location && typeof orderData.location === 'object') ? orderData.location : {};
      const area = orderData.area || orderData.district || locObj.area || 'Riyadh';
      const category = orderData.category || 'General Service';
      const visitCharge = Number(orderData.visitCharge) || INITIAL_ADMIN_SETTINGS.visitChargeInside;
      const lat = Number(orderData.lat ?? locObj.coords?.lat) || 24.7136;
      const lng = Number(orderData.lng ?? locObj.coords?.lng) || 46.6753;

      // ১. সব স্টাফ ও বর্তমানে চলমান অর্ডার রিড (আপনার আসল staff_accounts + orders ফিল্ড)
      const [staffSnap, ordersSnap] = await Promise.all([
        db.collection('staff_accounts').get(),
        db.collection('orders')
          .where('status', 'in', ['Assigned', 'Accepted', 'On The Way', 'Visited', 'Final Price Quoted'])
          .get(),
      ]);

      const busyStaffIds = new Set(
        ordersSnap.docs.map(d => d.data().assignedStaffId).filter(Boolean)
      );

      const allStaff = staffSnap.docs.map(d => ({ docId: d.id, ...d.data() }));

      // ২. ফিল্টার: disabled !== true, onDuty === true, রানিং অর্ডারে নেই এবং role ম্যাচ
      const matched = allStaff.filter(s => {
        const sId = s.id || s.docId;
        const isAvailable = s.disabled !== true && s.onDuty === true && !busyStaffIds.has(sId);
        return isAvailable && rolesMatch(s.role, category);
      });

      // ৩. নির্দিষ্ট জেলা/zone ম্যাচ -> তারপর সাধারণ "Riyadh" zone -> তারপর rating (যদি থাকে)
      const areaLow = String(area).toLowerCase();
      const sorted = [...matched].sort((a, b) => {
        const aZone = String(a.area || a.zone || '').toLowerCase();
        const bZone = String(b.area || b.zone || '').toLowerCase();
        const aScore = (aZone && aZone !== 'riyadh' && areaLow.includes(aZone) ? 10 : (aZone.includes('riyadh') ? 5 : 0)) + (Number(a.rating) || 0);
        const bScore = (bZone && bZone !== 'riyadh' && areaLow.includes(bZone) ? 10 : (bZone.includes('riyadh') ? 5 : 0)) + (Number(b.rating) || 0);
        return bScore - aScore;
      });

      let chosenStaff = sorted[0] || null;

      // একাধিক ফ্রি স্টাফ থাকলে GEMINI_ASSIGN_KEY দিয়ে সেরা ম্যাচ নির্বাচন (কোনো পাসওয়ার্ড/ইকামা ছাড়াই)
      if (sorted.length > 1 && GEMINI_ASSIGN_KEY) {
        try {
          const safeCandidates = sorted.map(s => ({
            id: s.id || s.docId,
            name: s.name || '',
            role: s.role || '',
            zone: s.area || s.zone || '',
            rating: Number(s.rating) || 0,
          }));
          const pickRaw = await callGemini(
            GEMINI_ASSIGN_KEY,
            [{
              role: 'user',
              parts: [{
                text: `Customer area: ${area}, Category: ${category}, Problem: ${orderData.problem || '-'}.
Candidates: ${JSON.stringify(safeCandidates)}
Pick the single best staff id and return JSON: {"staffId": "..."}`,
              }],
            }],
            'You are the dispatch manager AI for AL-TOHA in Riyadh. Pick the best matching available staff from the provided list.',
            true
          );
          const pick = parseJsonSafe(pickRaw);
          const found = sorted.find(s => (s.id || s.docId) === pick.staffId);
          if (found) chosenStaff = found;
        } catch (aiErr) {
          console.log('Assign AI selection fallback:', aiErr.message);
          await logAiError('ASSIGN_KEY_2_FALLBACK', aiErr.message);
        }
      }

      const finalStaffId = chosenStaff ? (chosenStaff.id || chosenStaff.docId) : null;
      const finalStatus = chosenStaff ? 'Assigned' : 'Pending Queue';
      const nowRiyadh = getRiyadhTimeString();

      // আপনার বিদ্যমান orders ডকুমেন্টের সব ফিল্ড হুবহু বজায় রেখে নতুন অর্ডার সেভ
      const orderDoc = {
        orderId: newOrderId,
        service: category,
        serviceType: orderData.serviceType || 'Standard',
        type: orderData.type || 'Standard',
        name: orderData.customerName || orderData.name || 'Website Customer',
        customerName: orderData.customerName || orderData.name || 'Website Customer',
        phone: orderData.phone || '',
        district: area,
        area,
        location: orderData.location || `${area}, Riyadh`,
        address: orderData.address || `${area}, Riyadh`,
        date: nowRiyadh,
        preferredDate: orderData.preferredDate || nowRiyadh,
        preferredTime: orderData.preferredTime || '-',
        notes: orderData.problem || '',
        dispatchNote: orderData.problem || '',
        staffNote: '',
        problem: orderData.problem || '',
        amountSar: Number(orderData.amountSar) || 0,
        estimatedPrice: orderData.estimatedPrice || '',
        visitCharge,
        finalPrice: null,
        lat,
        lng,
        status: finalStatus,
        assignedStaffId: finalStaffId,
        assignedStaffName: chosenStaff ? (chosenStaff.name || '') : '',
        assignedStaffRole: chosenStaff ? (chosenStaff.role || category) : '',
        technician: chosenStaff ? (chosenStaff.name || '') : '',
        staffAccepted: false,
        declineReason: '',
        declinedBy: '',
        photoUrl: orderData.photoUrl || null, // কাস্টমারের সমস্যার ছবি
        proofPhotoUrl: null,                  // স্টাফের কাজের পরের প্রুফ ছবির জন্য খালি রাখা হলো
        riyadhTime: nowRiyadh,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      };

      await db.collection('orders').doc(newOrderId).set(orderDoc);

      if (chosenStaff) {
        broadcast('order_assigned', orderDoc);
        return res.json({
          success: true,
          orderId: newOrderId,
          status: 'Assigned',
          assignedStaff: { id: finalStaffId, name: chosenStaff.name },
          message: `Order Confirmed. Staff ${chosenStaff.name} will visit at your requested time (${orderDoc.preferredTime}). Visit Charge: ${visitCharge} SAR (Free if work confirmed). Order ID: #${newOrderId}`,
        });
      }

      broadcast('pending_queue', orderDoc);
      return res.json({
        success: true,
        orderId: newOrderId,
        status: 'Pending Queue',
        message: `Order Received (#${newOrderId}). All ${category} staff are currently busy or off duty—our Admin has been notified and will confirm shortly. Visit Charge: ${visitCharge} SAR (Free if work confirmed).`,
      });
    }

    return res.status(400).json({ success: false, error: 'orderId & staffId OR orderData required' });
  } catch (e) {
    console.log('Assign Error:', e.message);
    await logAiError('ASSIGN_AI_ERROR', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

// --- 4.2 নির্দিষ্ট স্টাফের অ্যাসাইন করা অর্ডার দেখা - STAFF APP (উভয় রাউট ফরম্যাট) ---
async function handleGetStaffOrders(req, res) {
  try {
    const snap = await db
      .collection('orders')
      .where('assignedStaffId', '==', req.params.staffId)
      .get();
    res.json({ success: true, orders: snap.docs.map(d => d.data()) });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
}
app.get('/api/staff/:staffId/orders', handleGetStaffOrders);
app.get('/api/staff/orders/:staffId', handleGetStaffOrders);

// --- 5. ORDER Status চেঞ্জ - STAFF APP / ADMIN APP (উভয় রাউট ফরম্যাট) ---
async function handleOrderStatusUpdate(req, res) {
  try {
    const { orderId, status, technician, proofPhotoUrl, finalPrice } = req.body;
    if (!orderId || !status) {
      return res.status(400).json({ success: false, error: 'orderId & status required' });
    }
    const updateData = {
      status,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };
    if (technician !== undefined) updateData.technician = technician;
    if (proofPhotoUrl !== undefined) updateData.proofPhotoUrl = proofPhotoUrl;
    if (finalPrice !== undefined) {
      updateData.finalPrice = Number(finalPrice);
      updateData.amountSar = Number(finalPrice); // Admin App ইনকাম রিপোর্টের সাথে সিঙ্ক
    }
    if (status === 'Accepted') {
      updateData.staffAccepted = true;
      updateData.acceptedAt = admin.firestore.FieldValue.serverTimestamp();
    }
    if (['Completed', 'Work Done', 'Payment Collected'].includes(status)) {
      updateData.completedAt = admin.firestore.FieldValue.serverTimestamp();
    }

    await db.collection('orders').doc(orderId).update(updateData);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
}
app.post('/api/order-status', handleOrderStatusUpdate);
app.post('/api/staff/updateStatus', handleOrderStatusUpdate);

// --- 5.1 STAFF ACCOUNTS CRUD - ADMIN APP এর জন্য ---
app.get('/api/staff', async (req, res) => {
  try {
    const snap = await db.collection('staff_accounts').get();
    res.json({ success: true, staff: snap.docs.map(d => d.data()) });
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
    if (!req.file) return res.status(400).json({ success: false, error: 'image file required' });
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

// Chat Bot থেকে Base64 বা Multipart ছবি আপলোড
app.post('/api/upload-photo', upload.single('image'), async (req, res) => {
  try {
    let buffer, contentType = 'image/jpeg', origName = 'chat-photo.jpg';
    if (req.file) {
      buffer = req.file.buffer;
      contentType = req.file.mimetype;
      origName = req.file.originalname;
    } else if (req.body.imageBase64) {
      buffer = Buffer.from(stripDataUrlPrefix(req.body.imageBase64), 'base64');
      contentType = req.body.imageMime || 'image/jpeg';
    } else {
      return res.status(400).json({ success: false, error: 'image or imageBase64 required' });
    }
    const fileName = `chat_photos/${Date.now()}-${origName}`;
    const file = bucket.file(fileName);
    await file.save(buffer, { metadata: { contentType } });
    await file.makePublic();
    const photoUrl = `https://storage.googleapis.com/${bucket.name}/${fileName}`;
    res.json({ success: true, photoUrl, url: photoUrl, fileName });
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
app.listen(PORT, () => console.log(`AL-TOHA Server চলতেছে: http://localhost:${PORT} (Riyadh: ${getRiyadhTimeString()})`));
