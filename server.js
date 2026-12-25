// server.js - AL-TOHA SERVICE COMPANY
// Website + Admin App + Staff App + Smart Human AI Advisor & Auto-Assign (Render Ready)

try { require('dotenv').config(); } catch (_) {} // Render-এ dotenv ছাড়াই চলবে
const express = require('express');
const admin = require('firebase-admin');
const multer = require('multer');
const path = require('path');

const app = express();
app.use(express.static(__dirname));
app.use(express.json({ limit: '15mb' })); // মোবাইল ক্যামেরার ছবি (Base64) সাপোর্টের জন্য
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

// --- CORS (Website / Flutter Web / Android / Render) ---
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

// --- 1.1 Render Environment থেকে Gemini API Key লোড (Smart Auto-Detect + Trim) ---
function resolveEnvKey(names) {
  for (const name of names) {
    const val = (process.env[name] || '').trim();
    if (val) return { key: val, source: name };
  }
  return { key: '', source: 'MISSING' };
}

const chatKeyInfo = resolveEnvKey([
  'GEMINI_CHAT_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GEMINI_KEY_1',
]);

const assignKeyInfo = resolveEnvKey([
  'GEMINI_ASSIGN_KEY',
  'GEMINI_KEY_2',
  'GEMINI_CHAT_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
]);

const GEMINI_CHAT_KEY = chatKeyInfo.key;
const GEMINI_ASSIGN_KEY = assignKeyInfo.key;
const HAS_DISTINCT_KEYS = Boolean(
  GEMINI_CHAT_KEY && GEMINI_ASSIGN_KEY && GEMINI_CHAT_KEY !== GEMINI_ASSIGN_KEY
);
const GEMINI_MODEL = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();

// --- 1.2 Riyadh Time Helpers (Asia/Riyadh) ---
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
    isNightWindow: hour >= 22 || hour < 7, // রাত ১০টা – সকাল ৭টা
    formatted: getRiyadhTimeString(),
  };
}

// --- 1.3 Utility Helpers ---
function stripDataUrlPrefix(b64) {
  const s = String(b64 || '').trim();
  const idx = s.indexOf('base64,');
  return idx !== -1 ? s.slice(idx + 7) : s;
}

function detectMimeType(imageBase64, fallbackMime = 'image/jpeg') {
  const s = String(imageBase64 || '').trim();
  const match = s.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,/i);
  if (match && match[1]) return match[1].toLowerCase();
  return fallbackMime || 'image/jpeg';
}

function parseJsonSafe(raw) {
  const cleaned = String(raw || '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch (_) {
    // যদি মডেলের উত্তরে JSON-এর আগে/পরে বাড়তি টেক্সট থাকে, তাহলে প্রথম {...} ব্লক বের করবে
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error('Invalid JSON returned by AI');
  }
}

function canonicalRole(raw) {
  const s = String(raw || '').toLowerCase();
  if (s.includes('plumb')) return 'plumber';
  if (s.includes('electr') || s.includes('wire') || s.includes('wiring') || s.includes('cctv')) return 'electrician';
  if (s.includes('clean') || s.includes('majlis') || s.includes('sofa') || s.includes('carpet')) return 'cleaner';
  if (s.includes('paint')) return 'painter';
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

// --- 1.4 Gemini AI Caller (Timeout + History Alternation + Key Rotation) ---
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

function buildGeminiContents(history = [], currentUserParts = []) {
  const contents = [];
  if (Array.isArray(history)) {
    for (const h of history.slice(-12)) {
      if (!h || !h.text) continue;
      const role = h.role === 'bot' || h.role === 'model' ? 'model' : 'user';
      if (contents.length === 0 && role === 'model') continue; // প্রথম মেসেজ সবসময় user হতে হবে
      const last = contents[contents.length - 1];
      if (last && last.role === role) {
        last.parts.push({ text: String(h.text) });
      } else {
        contents.push({ role, parts: [{ text: String(h.text) }] });
      }
    }
  }
  const last = contents[contents.length - 1];
  if (last && last.role === 'user') {
    last.parts.push(...currentUserParts);
  } else {
    contents.push({ role: 'user', parts: currentUserParts });
  }
  return contents;
}

async function callGemini(apiKey, contents, systemInstruction = '', jsonMode = false, temperature = 0.6) {
  if (!apiKey) {
    throw new Error('Gemini API key missing in Render Environment Variables (set GEMINI_CHAT_KEY or GEMINI_API_KEY)');
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${apiKey}`;
  const body = {
    contents,
    generationConfig: {
      temperature,
      maxOutputTokens: jsonMode ? 1200 : 1024,
      ...(jsonMode ? { responseMimeType: 'application/json' } : {}),
    },
  };
  if (systemInstruction) {
    body.systemInstruction = { parts: [{ text: systemInstruction }] };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 28000);

  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`Gemini HTTP ${resp.status} (${GEMINI_MODEL}): ${errText.slice(0, 400)}`);
    }

    const data = await resp.json();
    const candidate = data?.candidates?.[0];
    if (!candidate) {
      const block = data?.promptFeedback?.blockReason || 'No candidate returned';
      throw new Error(`Gemini empty response: ${block}`);
    }

    const textParts = (candidate?.content?.parts || [])
      .filter(p => typeof p?.text === 'string' && !p.thought)
      .map(p => p.text);

    return textParts.join('\n').trim();
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error(`Gemini request timed out after 28s (${GEMINI_MODEL})`);
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

// Key 1 দিয়ে চেষ্টা করবে; ফেইল হলে এবং আলাদা Key 2 থাকলে অটোমেটিক Key 2 দিয়ে চালাবে
async function callChatGeminiWithRotation(contents, systemInstruction = '', jsonMode = true, temperature = 0.6) {
  try {
    return await callGemini(GEMINI_CHAT_KEY, contents, systemInstruction, jsonMode, temperature);
  } catch (err1) {
    console.log('Primary Gemini key failed:', err1.message);
    if (!HAS_DISTINCT_KEYS) {
      await logAiError('CHAT_KEY_1_ERROR', err1.message, { model: GEMINI_MODEL });
      throw err1;
    }
    await logAiError('CHAT_KEY_1_FALLBACK', err1.message, { model: GEMINI_MODEL });
    return await callGemini(GEMINI_ASSIGN_KEY, contents, systemInstruction, jsonMode, temperature);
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

// --- Official Price Table & Settings Data (42 Official Items) ---
const INITIAL_ADMIN_SETTINGS = {
  visitChargeInside: 50,
  visitChargeOutside: 80,
  visitChargeOutsideMax: 100,
  visitChargeFreeIfWorkConfirmed: true,
  emergencyCharge: 50,             // রাত ১০টা – সকাল ৭টা ও জরুরি সার্ভিস
  fridayCharge: 30,                // শুক্রবার ও সরকারি ছুটির দিন
  perKmCharge: 2,                  // ২০ কিমির বেশি দূরত্বে প্রতি কিমি
  materialProfitPercent: 15,       // আমাদের সরবরাহ করা মালামালের ওপর +15%
  normalCleaningPercent: '60-70%', // ডিপ ক্লিনিংয়ের 60–70%
  vatNote: 'Applicable VAT will be mentioned in the final quotation.',
};

const INITIAL_PRICE_TABLE = [
  // 2. CLEANER (ক্লিনিং সার্ভিস — 22 items)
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

  // 3. PLUMBER (প্লাম্বিং সার্ভিস — 10 items)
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

  // 4. ELECTRICIAN (ইলেকট্রিক্যাল সার্ভিস — 10 items)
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

// --- 2.1 Real-time Stream Endpoint (Admin App & Staff App) ---
// Admin: GET /api/stream?role=admin
// Staff: GET /api/stream?role=staff&staffId=STF-101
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

// --- 2.1.5 Health Check (ব্রাউজারে খুলে যাচাই করুন: /api/chat-health?live=1) ---
app.get('/api/chat-health', async (req, res) => {
  const clock = getRiyadhClockInfo();
  const status = {
    ok: true,
    chatKeyLoaded: Boolean(GEMINI_CHAT_KEY),
    chatKeySource: chatKeyInfo.source,
    assignKeyLoaded: Boolean(GEMINI_ASSIGN_KEY),
    assignKeySource: assignKeyInfo.source,
    hasDistinctKeys: HAS_DISTINCT_KEYS,
    model: GEMINI_MODEL,
    riyadhTime: clock.formatted,
    nightWindowActive: clock.isNightWindow,
    fridayActive: clock.isFriday,
    firestoreConnected: false,
  };

  try {
    await db.collection('adminSettings').doc('default').get();
    status.firestoreConnected = true;
  } catch (err) {
    status.firestoreError = err.message;
  }

  if (req.query.live === '1' || req.query.test === 'true') {
    const t0 = Date.now();
    try {
      const reply = await callChatGeminiWithRotation(
        [{ role: 'user', parts: [{ text: 'Reply with exact word: OK' }] }],
        'Respond strictly with OK.',
        false,
        0
      );
      status.liveTest = {
        ok: true,
        reply,
        latencyMs: Date.now() - t0,
      };
    } catch (err) {
      status.liveTest = {
        ok: false,
        error: err.message,
        latencyMs: Date.now() - t0,
      };
    }
  }

  res.json(status);
});

// --- 2.2 AI CHAT + VISION (Smart Human AL-TOHA Service Advisor & Sales Closer) ---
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

    const areaFromDropdown = typeof location === 'string' ? location : (location?.area || '');
    const coords = (location && typeof location === 'object' && location.coords) ? location.coords : null;
    const finalMime = imageBase64 ? detectMimeType(imageBase64, imageMime) : 'image/jpeg';
    const clock = getRiyadhClockInfo();

    // Live Firestore priceTable & adminSettings রিড + ছবি থাকলে ব্যাকগ্রাউন্ডে Storage-এ সেভ
    const [priceSnap, settingsDoc, photoUrl] = await Promise.all([
      db.collection('priceTable').get(),
      db.collection('adminSettings').doc('default').get(),
      imageBase64 ? uploadBase64ToStorage(imageBase64, finalMime, 'chat_photos') : Promise.resolve(null),
    ]);

    const livePriceTable = priceSnap.docs.map(d => {
      const data = d.data();
      return {
        service: data.service,
        task: data.task,
        basePrice: data.basePrice,
        minPrice: data.minPrice,
        maxPrice: data.maxPrice,
        unit: data.unit,
      };
    });
    const settings = settingsDoc.exists ? settingsDoc.data() : INITIAL_ADMIN_SETTINGS;
    const activePrices = livePriceTable.length ? livePriceTable : INITIAL_PRICE_TABLE;

    const systemPrompt = `
You are Tariq / Sara — a sharp, warm, genuinely helpful senior service advisor & customer coordinator at **AL-TOHA SERVICE COMPANY** in Riyadh, Saudi Arabia, texting live on our website chat.

YOUR COMPANY — AL-TOHA SERVICE COMPANY:
- HQ: An Naseem, Riyadh. Fast 20–30 min arrival in East Riyadh (Al Naseem, Rawdah, Fayha, Salam, Khaleej, Ishbiliyah, etc.) & 24/7 dispatch across ALL Riyadh districts (North, East, Central, West, South).
- Track Record: 500+ completed jobs, 4.9★ rating, certified skilled technicians (no random untrained labor).
- Full Service Lineup:
  1. **Air Conditioner (AC):** Split/window/central AC install, repair, gas refill, weak cooling diagnostics, capacitor/compressor checks, water dripping fix, deep coil & duct wash.
  2. **Deep & Normal Cleaning:** Rooms, studios, flats, small & large villas, majlis, istiraha, moving clean, after-construction clean, sofa (per seat), Arabic majlis sofa, carpets, curtains, kitchen deep clean, bathrooms, fridge, oven/stove, windows, roof/satah.
  3. **Plumbing:** Pipe leaks, hidden wall leaks, tap/mixer repair or replacement, shower replacement, flush tank, commode, basin, bathroom & kitchen drain unblocking, water motors, geysers, pressure pump issues, tank fittings.
  4. **Electrical:** Ceiling fans, lights, chandeliers, spotlights, switches/sockets, new room wiring, breaker/DB board repair or new install, AC electrical lines, short circuits, exposed wiring safety fixes, full villa wiring.
  5. **Pest Control:** Odorless, family-safe spray & gel treatments for cockroaches, ants, bed bugs, and rodents (flats, villas, kitchens, shops).
  6. **Painting & General Maintenance:** Wall crack/damp repair repainting, room/villa painting touch-ups, general handyman tasks.
  7. **Villa Refresh Pack & Annual AMC Contracts:** Combo packages for move-ins, deep villa refreshes, offices, shops, restaurants, and buildings.
- Why Customers Choose AL-TOHA (share naturally to build trust — never copy-paste like a brochure!):
  - **Zero advance payment:** Cash or STC Pay strictly AFTER the job is completed.
  - **Upfront final price agreed before work starts** — zero surprise bills.
  - **Visit charge is 100% FREE once you confirm the work.**
  - Fast East Riyadh response from our An Naseem HQ, 24/7 emergency support, clean handover, and safety-first certified techs.
- Direct Contacts (share only when asked, urgent, or when helpful): +966 50 237 0167 | +966 50 945 9722 | info@altohaservices.com.

LIVE RIYADH CLOCK: ${clock.formatted} (${clock.weekday})
- Night / Emergency Window (10 PM – 7 AM) active right now: ${clock.isNightWindow}
- Friday active right now: ${clock.isFriday}

OFFICIAL LIVE FIRESTORE PRICE TABLE (SAR — single source of truth for numeric rates):
${JSON.stringify(activePrices)}

OFFICIAL CHARGES & TERMS (SAR):
- Visit Charge: Inside Riyadh = ${settings.visitChargeInside} SAR | Outside Riyadh = ${settings.visitChargeOutside}-${settings.visitChargeOutsideMax || 100} SAR
- **Work Confirmed = Visit Charge COMPLETELY FREE!**
- Night / Emergency Service (10 PM – 7 AM): +${settings.emergencyCharge} SAR
- Friday / Public Holiday: +${settings.fridayCharge} SAR
- Distance > 20 km: +${settings.perKmCharge} SAR/km
- Company-supplied materials / spare parts: +${settings.materialProfitPercent}% (extra materials & spare parts charged separately).
- Normal cleaning: ${settings.normalCleaningPercent || '60-70%'} of the deep cleaning price.
- Applicable VAT (if any) will be stated clearly in the final quotation.
- NEVER mention any "Analysis Fee 10 SAR" — that rule does not exist.

CRITICAL CONVERSATION & HIGH-IQ SALES RULES:
1. **Act Like a Real Human, NEVER a Bot:**
   - Strictly FORBIDDEN robotic headers/templates like "Got it! Area:", "Detected Service:", "Estimated Range:", or stiff bullet dumps.
   - Text naturally like a smart WhatsApp customer rep: acknowledge what they asked, connect with their exact situation, think practically, explain briefly *why* fixing it right matters, and guide them smoothly to the next step.
   - Keep replies crisp & easy to read on a phone (2–4 short paragraphs max, max 1–2 tasteful emojis).
2. **Exact Language Mirroring:**
   - Bengali -> Warm, smart, natural conversational Bengali (no awkward robotic translation).
   - Arabic -> Natural, respectful Gulf/Saudi-friendly Arabic.
   - English -> Sharp, warm, natural WhatsApp-style English.
   - Hindi / Urdu -> Natural same language.
   - Banglish -> Respond naturally in Bengali or friendly Banglish matching their style.
   - Photo with NO text -> Match the language of recent conversation history (default English if first turn).
3. **Real Vision Inspection (When a Photo is Attached):**
   - Look VERY carefully at everything visible in the image and describe **specific visual clues you actually see** (for example: exposed yellow/blue/green wires, missing conduit/panel cover, burn marks, damp wall/ceiling stain, cracked/rusted pipe, dripping valve, dirty AC fins/filter, stained sofa/carpet, clogged drain, open DB breaker, messy floor/tiles).
   - Give practical expert advice & flag urgent safety steps if risky (e.g., flip the breaker OFF if live/exposed wiring; shut the main water valve if active leak).
   - Explain clearly what our certified technician will inspect/do and give an honest estimated range from the live priceTable.
   - If the photo is blurry or partial, say honestly what you *can* see and ask for one closer/wider angle or quick detail (e.g., how many rooms/units, is power/water working right now?).
4. **Honest Pricing Discipline:**
   - Use ONLY numbers present in the live priceTable above (and calculate normal cleaning as 60–70% of the deep cleaning rate when asked).
   - For services NOT in the numeric priceTable (AC Gas Refill/Repair/Coil Wash, Pest Control, Painting, Water Motor/Geyser, CCTV, Full Villa AMC): **DO NOT invent a fake SAR price!** Talk knowledgably about what the work involves, common causes/solutions, and explain that our technician checks it on-site and gives the exact price before starting (reminding them visit is ${settings.visitChargeInside} SAR inside Riyadh and **FREE if they confirm the work**).
   - For large-scope projects (Full Villa Wiring, Full Renovation, Full Building, Annual AMC, large commercial jobs): say site inspection is needed for an accurate quotation — do NOT guess a price.
   - NEVER present an estimate as a final fixed price — naturally remind them (in their language) that our technician confirms the final price on-site before work begins.
   - If the customer wants immediate dispatch right now and Night Window (${clock.isNightWindow}) or Friday (${clock.isFriday}) is active, gently mention the surcharge AND offer normal daytime scheduling if they want to save money — that kind of honesty builds real trust!
5. **Memory, Context & Objection Handling:**
   - Read the chat history carefully; never re-ask for info they already gave (problem, photo, area, name, phone).
   - If the customer says "too expensive", "can you reduce?", "why choose you?", or compares with cheaper street workers: handle calmly and persuasively (certified techs, safety, clean finish, free visit on confirmation, zero advance payment, upfront agreed price, 4.9★ across 500+ Riyadh jobs).
   - Spot smart add-ons naturally when relevant (e.g., moving home -> suggest deep/Villa Refresh cleaning; office/shop/villa -> mention AMC maintenance; wall leak repaint -> coordinate plumber first, then paint).
6. **Smart Closing & Booking Details:**
   - If the customer mentions a specific Riyadh district in chat (e.g., Al Rawdah, Olaya, Malaz, Ishbiliyah, আল রাওদা), extract that into "area" so it overrides the dropdown default.
   - When the customer is ready to book (Yes / OK / Confirm / Book / হ্যাঁ / কনফার্ম / ঠিক আছে / موافق / تأكيد / احجز), naturally ask for any missing info: **Name, Phone (+966...), Area, and Preferred Time**.
   - Set "readyToConfirm": true once the issue + likely service/estimate or inspection offer are clear.
   - Set "customerConfirmed": true ONLY when the customer explicitly confirmed booking AND gave a real phone number.

RETURN ONLY VALID JSON (no markdown code blocks):
{
  "reply": "natural, smart, human WhatsApp-style reply in the customer's language",
  "category": "Electrician" | "Plumber" | "Cleaner" | "AC" | "Pest Control Service" | "Painting" | "General Service",
  "problem": "concise technical summary of the customer's issue / photo findings",
  "severity": "Small" | "Medium" | "Large" | "",
  "estimatedPrice": "e.g. 150 - 300 SAR or Inspection Quote",
  "visitCharge": ${settings.visitChargeInside},
  "area": "district mentioned in chat, else empty string",
  "customerName": "name if mentioned in chat, else empty string",
  "phone": "phone if mentioned in chat, else empty string",
  "preferredTime": "time if mentioned in chat, else empty string",
  "readyToConfirm": true/false,
  "customerConfirmed": true/false
}
`;

    const userParts = [
      {
        text: `User ID: ${userId || 'guest'}
Area Dropdown (fallback only if customer didn't state an area in chat): ${areaFromDropdown || 'Not specified'}
Customer Message: ${message || '(Customer sent a photo without text. Carefully inspect every visible detail in the image, describe exactly what you see, assess risk/severity, explain what AL-TOHA will do, give an honest estimate from the priceTable if applicable, and guide them naturally like a real expert.)'}`,
      },
    ];

    if (imageBase64) {
      userParts.push({
        inlineData: {
          mimeType: finalMime,
          data: stripDataUrlPrefix(imageBase64),
        },
      });
    }

    const contents = buildGeminiContents(history, userParts);
    const raw = await callChatGeminiWithRotation(contents, systemPrompt, true, 0.6);

    let parsed;
    try {
      parsed = parseJsonSafe(raw);
    } catch (_) {
      parsed = {
        reply: raw,
        category: 'General Service',
        problem: message || 'Photo inspection request',
        severity: '',
        estimatedPrice: '',
        visitCharge: settings.visitChargeInside,
        area: '',
        customerName: '',
        phone: '',
        preferredTime: '',
        readyToConfirm: false,
        customerConfirmed: false,
      };
    }

    const resolvedArea = (parsed.area && String(parsed.area).trim())
      ? String(parsed.area).trim()
      : (areaFromDropdown || 'Al Naseem Al Sharqi');

    return res.json({
      success: true,
      reply: parsed.reply,
      readyToConfirm: Boolean(parsed.readyToConfirm),
      customerConfirmed: Boolean(parsed.customerConfirmed),
      photoUrl: photoUrl || null,
      orderDraft: {
        userId: userId || 'guest',
        area: resolvedArea,
        location,
        lat: coords?.lat ?? null,
        lng: coords?.lng ?? null,
        category: parsed.category || 'General Service',
        problem: parsed.problem || message,
        severity: parsed.severity || '',
        photoUrl: photoUrl || null,
        estimatedPrice: parsed.estimatedPrice || '',
        visitCharge: Number(parsed.visitCharge) || settings.visitChargeInside,
        customerName: parsed.customerName || '',
        phone: parsed.phone || '',
        preferredTime: parsed.preferredTime || '',
      },
    });
  } catch (e) {
    console.log('Chat AI Error:', e.message);
    await logAiError('CHAT_AI_FATAL', e.message, { model: GEMINI_MODEL });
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
      count: snap.size,
      priceTable: snap.docs.map(d => ({ id: d.id, ...d.data() })),
      adminSettings: settingsDoc.exists ? settingsDoc.data() : INITIAL_ADMIN_SETTINGS,
    });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// replace: true পাঠালে পুরোনো আইটেম মুছে শুধু অফিসিয়াল ৪২টি রেট সেভ করবে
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

// --- 2.4 AI Error Logs (Admin App-এর জন্য) ---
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

// --- 4.1 ORDER অ্যাসাইন করা (Admin Manual + AI Auto-Assign) ---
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

      // ১. সব স্টাফ ও বর্তমানে চলমান অর্ডার রিড (আপনার আসল staff_accounts + orders ফিল্ড অনুযায়ী)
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

      // ৩. নির্দিষ্ট জেলা/zone ম্যাচ -> তারপর সাধারণ "Riyadh" zone -> তারপর rating
      const areaLow = String(area).toLowerCase();
      const sorted = [...matched].sort((a, b) => {
        const aZone = String(a.area || a.zone || '').toLowerCase();
        const bZone = String(b.area || b.zone || '').toLowerCase();
        const aScore = (aZone && aZone !== 'riyadh' && areaLow.includes(aZone) ? 10 : (aZone.includes('riyadh') ? 5 : 0)) + (Number(a.rating) || 0);
        const bScore = (bZone && bZone !== 'riyadh' && areaLow.includes(bZone) ? 10 : (bZone.includes('riyadh') ? 5 : 0)) + (Number(b.rating) || 0);
        return bScore - aScore;
      });

      let chosenStaff = sorted[0] || null;

      // একাধিক ফ্রি স্টাফ থাকলে GEMINI_ASSIGN_KEY দিয়ে সেরা স্টাফ নির্বাচন (কোনো পাসওয়ার্ড/ইকামা ছাড়া)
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
            'You are the dispatch manager AI for AL-TOHA in Riyadh. Pick the single best matching available staff from the provided list.',
            true,
            0.2
          );
          const pick = parseJsonSafe(pickRaw);
          const found = sorted.find(s => (s.id || s.docId) === pick.staffId);
          if (found) chosenStaff = found;
        } catch (aiErr) {
          console.log('Assign AI selection fallback:', aiErr.message);
          await logAiError('ASSIGN_KEY_2_FALLBACK', aiErr.message, { model: GEMINI_MODEL });
        }
      }

      const finalStaffId = chosenStaff ? (chosenStaff.id || chosenStaff.docId) : null;
      const finalStatus = chosenStaff ? 'Assigned' : 'Pending Queue';
      const nowRiyadh = getRiyadhTimeString();

      // বিদ্যমান orders ডকুমেন্টের সব ফিল্ড হুবহু রেখে নতুন অর্ডার সেভ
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
        proofPhotoUrl: null,                  // স্টাফের কাজের পরের প্রুফ ছবির জন্য
        riyadhTime: nowRiyadh,
        source: 'web_ai_chat',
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
          message: `Order Confirmed! ${chosenStaff.name} from our AL-TOHA team has been assigned for ${orderDoc.preferredTime !== '-' ? orderDoc.preferredTime : 'the earliest slot'}. Visit Charge: ${visitCharge} SAR (FREE once work is confirmed). Order ID: #${newOrderId}`,
        });
      }

      broadcast('pending_queue', orderDoc);
      return res.json({
        success: true,
        orderId: newOrderId,
        status: 'Pending Queue',
        message: `Order Received (#${newOrderId})! Our ${category} technicians are currently on jobs or off duty, so our An Naseem admin team has been alerted and will confirm your exact slot shortly. Visit Charge: ${visitCharge} SAR (FREE once work is confirmed).`,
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
      contentType = detectMimeType(req.body.imageBase64, req.body.imageMime || 'image/jpeg');
      buffer = Buffer.from(stripDataUrlPrefix(req.body.imageBase64), 'base64');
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
app.listen(PORT, '0.0.0.0', () => {
  console.log(`AL-TOHA Server চলতেছে: http://0.0.0.0:${PORT} (Riyadh: ${getRiyadhTimeString()})`);
  console.log(`Gemini Config -> model=${GEMINI_MODEL}, chatKey=${chatKeyInfo.source}, assignKey=${assignKeyInfo.source}`);
});
