// server.js - AL-TOHA SERVICE COMPANY (FINAL SYNCED)
// NORA Concierge AI + Rich Map Pin Location + Website Order + Auto-Assign (Render Ready)

try { require('dotenv').config(); } catch (_) {}
const express = require('express');
const admin = require('firebase-admin');
const multer = require('multer');
const path = require('path');

const app = express();
app.use(express.static(__dirname));
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

// --- CORS ---
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// --- 1. Firebase Connection ---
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

// --- 1.1 Gemini API Key & Model Config ---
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

// Primary = gemini-3.5-flash-lite (500 RPD / 15 RPM) | Fallback = gemini-3.1-flash-lite (500 RPD / 15 RPM)
const PRIMARY_MODEL = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
const FALLBACK_MODELS = [...new Set([
  PRIMARY_MODEL,
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
])];

// --- 1.2 Riyadh Time Helpers ---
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
    isNightWindow: hour >= 22 || hour < 7,
    formatted: getRiyadhTimeString(),
  };
}

// --- 1.3 Utility & Location Helpers ---
const LANG_MAP = {
  ar: 'Arabic',
  arabic: 'Arabic',
  bn: 'Bangla',
  bangla: 'Bangla',
  bengali: 'Bangla',
  hi: 'Hindi',
  hindi: 'Hindi',
  en: 'English',
  english: 'English',
  ne: 'Nepali',
  nepali: 'Nepali',
  tl: 'Filipino',
  fil: 'Filipino',
  filipino: 'Filipino',
  tagalog: 'Filipino',
};

function normalizeLanguageName(raw) {
  const key = String(raw || '').trim().toLowerCase();
  return LANG_MAP[key] || String(raw || '').trim();
}

function buildGoogleMapsUrl(lat, lng) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return `https://www.google.com/maps?q=${lat.toFixed(6)},${lng.toFixed(6)}`;
}

function toFiniteCoord(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) && n !== 0 ? n : fallback;
}

function extractRichLocation(src = {}) {
  const locObj = (src.location && typeof src.location === 'object' && !Array.isArray(src.location))
    ? src.location
    : {};
  const coordsObj = (locObj.coords && typeof locObj.coords === 'object') ? locObj.coords : {};

  const lat = toFiniteCoord(locObj.lat ?? coordsObj.lat ?? src.lat, 24.7136);
  const lng = toFiniteCoord(locObj.lng ?? coordsObj.lng ?? src.lng, 46.6753);
  const accRaw = locObj.accuracyMeters ?? src.accuracyMeters;
  const accuracyMeters = Number.isFinite(Number(accRaw)) && Number(accRaw) > 0
    ? Math.round(Number(accRaw))
    : null;

  const addressType = String(locObj.addressType || src.addressType || '').trim();
  const aptVilla = String(locObj.aptVilla || src.aptVilla || '').trim();
  const nationalAddress = String(locObj.nationalAddress || src.nationalAddress || '').trim().toUpperCase();
  const directions = String(locObj.directions || src.directions || '').trim();
  const nickname = String(locObj.nickname || src.nickname || '').trim();
  const title = String(locObj.title || src.title || '').trim();
  const subtitle = String(locObj.subtitle || src.subtitle || '').trim();
  const receiverName = String(locObj.receiverName || src.receiverName || '').trim();
  const receiverPhone = String(locObj.receiverPhone || src.receiverPhone || '').trim();
  const area = String(src.district || src.area || locObj.area || src.districtEn || 'Riyadh').trim();

  const rawAddress = typeof src.location === 'string'
    ? src.location.trim()
    : String(src.address || locObj.fullAddress || '').trim();
  const fullAddress = rawAddress || [
    nickname,
    addressType,
    aptVilla ? `Apt/Villa: ${aptVilla}` : '',
    nationalAddress,
    title || area,
    directions ? `(${directions})` : '',
  ].filter(Boolean).join(', ') || `${area}, Riyadh`;

  const googleMapsUrl = String(locObj.googleMapsUrl || src.googleMapsUrl || '').trim()
    || buildGoogleMapsUrl(lat, lng);

  const extraNoteLines = [];
  if (nickname || addressType) extraNoteLines.push(`Type: ${[nickname, addressType].filter(Boolean).join(' / ')}`);
  if (aptVilla) extraNoteLines.push(`Apt/Villa: ${aptVilla}`);
  if (nationalAddress) extraNoteLines.push(`National Addr: ${nationalAddress}`);
  if (directions) extraNoteLines.push(`Directions: ${directions}`);
  if (receiverName || receiverPhone) {
    extraNoteLines.push(`Receiver: ${[receiverName, receiverPhone].filter(Boolean).join(' - ')}`);
  }

  return {
    area,
    lat: Number(lat.toFixed(6)),
    lng: Number(lng.toFixed(6)),
    accuracyMeters,
    googleMapsUrl,
    addressType,
    aptVilla,
    nationalAddress,
    directions,
    nickname,
    title,
    subtitle,
    fullAddress,
    receiverName,
    receiverPhone,
    extraNoteSummary: extraNoteLines.join(' | '),
    locationDoc: {
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
      accuracyMeters,
      googleMapsUrl,
      area,
      addressType,
      aptVilla,
      nationalAddress,
      directions,
      nickname,
      title,
      subtitle,
      fullAddress,
      receiverName,
      receiverPhone,
    },
  };
}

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

// --- 1.4 Gemini AI Caller (Fast Failover) ---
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
      if (contents.length === 0 && role === 'model') continue;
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

async function callGeminiSingle(apiKey, modelName, contents, systemInstruction = '', jsonMode = false, temperature = 0.5) {
  if (!apiKey) {
    throw new Error('Gemini API key missing in Render Environment Variables');
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`;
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
  const timeout = setTimeout(() => controller.abort(), 18000);

  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!resp.ok) {
      const errText = await resp.text();
      const err = new Error(`Gemini HTTP ${resp.status} (${modelName}): ${errText.slice(0, 350)}`);
      err.status = resp.status;
      throw err;
    }

    const data = await resp.json();
    const candidate = data?.candidates?.[0];
    if (!candidate) {
      const block = data?.promptFeedback?.blockReason || 'No candidate returned';
      throw new Error(`Gemini empty response (${modelName}): ${block}`);
    }

    const textParts = (candidate?.content?.parts || [])
      .filter(p => typeof p?.text === 'string' && !p.thought)
      .map(p => p.text);

    return { text: textParts.join('\n').trim(), model: modelName };
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error(`Gemini request timed out after 18s (${modelName})`);
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

async function callChatGeminiWithFailover(contents, systemInstruction = '', jsonMode = true, temperature = 0.5) {
  const keys = HAS_DISTINCT_KEYS
    ? [{ key: GEMINI_CHAT_KEY, label: 'CHAT_KEY' }, { key: GEMINI_ASSIGN_KEY, label: 'ASSIGN_KEY' }]
    : [{ key: GEMINI_CHAT_KEY, label: 'CHAT_KEY' }];

  let lastErr = null;
  for (const modelName of FALLBACK_MODELS) {
    for (const k of keys) {
      try {
        return await callGeminiSingle(k.key, modelName, contents, systemInstruction, jsonMode, temperature);
      } catch (err) {
        lastErr = err;
        console.log(`Gemini failover (${k.label} / ${modelName}):`, err.message);
      }
    }
  }
  await logAiError('CHAT_AI_ALL_FAILED', lastErr ? lastErr.message : 'Unknown error', { modelsTried: FALLBACK_MODELS });
  throw lastErr || new Error('All Gemini models/keys failed');
}

// --- Real-time SSE (Admin + Staff Apps) ---
const sseClients = new Set();

function broadcast(event, payload) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of sseClients) {
    if (client.res.writableEnded || client.res.destroyed) {
      sseClients.delete(client);
      continue;
    }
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

// --- Official Price Table & Settings (42 Items) ---
const INITIAL_ADMIN_SETTINGS = {
  visitChargeInside: 50,
  visitChargeOutside: 80,
  visitChargeOutsideMax: 100,
  visitChargeFreeIfWorkConfirmed: true,
  emergencyCharge: 50,
  fridayCharge: 30,
  perKmCharge: 2,
  materialProfitPercent: 15,
  normalCleaningPercent: '60-70%',
  vatNote: 'Applicable VAT will be mentioned in the final quotation.',
};

const INITIAL_PRICE_TABLE = [
  // CLEANER (22)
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
  // PLUMBER (10)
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
  // ELECTRICIAN (10)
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

// --- 2. Home ---
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// --- 2.1 SSE Stream ---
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

// --- 2.1.5 Health Check ---
app.get('/api/chat-health', async (req, res) => {
  const clock = getRiyadhClockInfo();
  const status = {
    ok: true,
    chatKeyLoaded: Boolean(GEMINI_CHAT_KEY),
    chatKeySource: chatKeyInfo.source,
    assignKeyLoaded: Boolean(GEMINI_ASSIGN_KEY),
    assignKeySource: assignKeyInfo.source,
    hasDistinctKeys: HAS_DISTINCT_KEYS,
    model: PRIMARY_MODEL,
    fallbackModels: FALLBACK_MODELS,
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
      const { text, model } = await callChatGeminiWithFailover(
        [{ role: 'user', parts: [{ text: 'Reply with exact word: OK' }] }],
        'Respond strictly with OK.',
        false,
        0
      );
      status.liveTest = { ok: true, reply: text, usedModel: model, latencyMs: Date.now() - t0 };
    } catch (err) {
      status.liveTest = { ok: false, error: err.message, latencyMs: Date.now() - t0 };
    }
  }

  res.json(status);
});

// --- 2.2 AI CHAT + VISION (NORA) ---
app.post('/api/chat', async (req, res) => {
  try {
    const {
      userId,
      sessionId,
      message = '',
      imageBase64 = null,
      image = null,
      imageMime = 'image/jpeg',
      location = {},
      history = [],
      preferredLanguage = '',
      language = '',
    } = req.body;

    const resolvedUserId = userId || sessionId || 'guest';
    const resolvedImageB64 = imageBase64 || image || null;
    const resolvedLang = normalizeLanguageName(preferredLanguage || language);

    const locObj = (location && typeof location === 'object') ? location : {};
    const areaFromDropdown = typeof location === 'string'
      ? location
      : (locObj.area || locObj.title || locObj.address || '');
    const coords = locObj.coords
      || ((Number.isFinite(Number(locObj.lat)) && Number.isFinite(Number(locObj.lng)))
          ? { lat: Number(locObj.lat), lng: Number(locObj.lng) }
          : null);

    const finalMime = resolvedImageB64 ? detectMimeType(resolvedImageB64, imageMime) : 'image/jpeg';
    const clock = getRiyadhClockInfo();
    const hasPriorHistory = Array.isArray(history) && history.some(h => h && h.text);

    const [priceSnap, settingsDoc, photoUrl] = await Promise.all([
      db.collection('priceTable').get(),
      db.collection('adminSettings').doc('default').get(),
      resolvedImageB64 ? uploadBase64ToStorage(resolvedImageB64, finalMime, 'chat_photos') : Promise.resolve(null),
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
You are **NORA** — a warm, calm, deeply polite senior customer coordinator & booking concierge at **AL-TOHA SERVICE COMPANY** in Riyadh, Saudi Arabia.

ABOUT AL-TOHA:
- HQ: An Naseem, Riyadh. Fast 20–30 min arrival in East Riyadh & 24/7 dispatch across ALL Riyadh districts.
- Track Record: 500+ completed jobs, 4.9★ rating, certified skilled technicians.
- Services: AC (install/repair/gas/coil wash), Deep & Normal Cleaning (room/flat/villa/majlis/sofa/carpet/kitchen/bath/roof/moving/after-construction), Plumbing (pipe/wall leak/tap/shower/flush/commode/basin/drain), Electrical (fan/light/chandelier/socket/wiring/DB board/AC line/short circuit), Pest Control, Painting & Annual AMC Contracts.
- Trust: Zero advance payment (Cash or STC Pay strictly AFTER work), upfront final price agreed BEFORE work starts, **visit charge is FREE once you confirm the work**.
- Direct Contacts (share if asked or urgent): +966 50 237 0167 | +966 50 945 9722.

LIVE RIYADH CLOCK: ${clock.formatted} (${clock.weekday})
- Night / Emergency Window (10 PM – 7 AM) active now: ${clock.isNightWindow}
- Friday active now: ${clock.isFriday}
- Conversation already started (history exists): ${hasPriorHistory}

OFFICIAL PRICE TABLE (SAR):
${JSON.stringify(activePrices)}

OFFICIAL CHARGES:
- Visit Charge: Inside Riyadh = ${settings.visitChargeInside} SAR | Outside Riyadh = ${settings.visitChargeOutside}-${settings.visitChargeOutsideMax || 100} SAR
- **Visit Charge = FREE if work is confirmed!**
- Night/Emergency (10 PM – 7 AM): +${settings.emergencyCharge} SAR | Friday/Holiday: +${settings.fridayCharge} SAR
- Distance > 20 km: +${settings.perKmCharge} SAR/km | Company materials: +${settings.materialProfitPercent}%
- Normal cleaning: ${settings.normalCleaningPercent || '60-70%'} of deep cleaning price.
- Applicable VAT stated in final quotation. NEVER mention any "Analysis Fee 10 SAR".

CONVERSATION & AUTO-BOOKING RULES:
1. **SELECTED LANGUAGE (STRICT):** ${resolvedLang || 'Auto-detect strictly from the customer message (DO NOT default to Bengali!)'}
   - If preferredLanguage is set (Arabic, Bangla, Hindi, English, Nepali, or Filipino), ALWAYS reply strictly in THAT language.
   - If preferredLanguage is empty, strictly mirror the language the customer typed in (e.g., English -> English, Arabic -> Arabic). NEVER default to Bengali unless the user chose Bangla or wrote in Bengali.
2. **Tone & Respectful Address (STRICT):**
   - Be genuinely warm, calm, refined, and deeply polite — like a senior 5-star hotel concierge.
   - NEVER call the customer "ভাই", "দোস্ত", "bro", "brother", "boss", "buddy", "يا أخوي", or any casual slang.
   - Always address respectfully: Bangla -> **"স্যার"** | English -> **"Sir"** | Arabic -> **"سيدي"** or **"أستاذنا"** | Hindi -> **"सर"** | Nepali -> **"सर"** | Filipino -> **"Sir / Ma'am"**.
3. **NO Repeated Greetings (STRICT):**
   - If history already exists (${hasPriorHistory}), **DO NOT** say Salam (আসসালামু আলাইকুম / السلام عليكم), Hello, Hi, or Welcome again.
   - Greet politely ONLY on the very first message when history is empty. After that, respond directly with gentle professionalism.
4. **Concise Mobile Format:** Keep replies concise and easy to read on mobile (2–4 short lines, max 1 subtle emoji or none).
5. **Photo Inspection:** Describe specifically what you see in the photo, politely note any safety tip, assess severity, and give an honest estimated range from the priceTable.
6. **Honest Pricing:** Use ONLY rates from the official priceTable. For unlisted services (AC gas refill, Pest Control, Painting, AMC) do NOT invent fake prices — politely offer an on-site check & quote before work starts.
7. **INSTANT ORDER TRIGGER (STRICT):**
   - Whenever the customer says they want to order/book (e.g., "order", "book", "I want to order", "অর্ডার করব", "বুক করতে চাই", "أريد حجز", "طلب خدمة", "order karna hai", "mag-order"), IMMEDIATELY set "readyToConfirm": true.
   - Politely ask them to tap the **Book & Confirm Order** button below to enter: Service Type, Address, Phone Number, Date & Time, and Service Note.
8. **Flags:**
   - Set "readyToConfirm": true once the service/estimate is clear OR when the customer asks to order/book.
   - Set "customerConfirmed": true ONLY when the customer clearly confirmed booking AND provided a valid phone number in the conversation.

RETURN ONLY VALID JSON:
{
  "reply": "gentle, respectful concierge-style reply strictly in the selected/mirrored language",
  "category": "Electrician" | "Plumber" | "Cleaner" | "AC" | "Pest Control Service" | "Painting" | "General Service",
  "problem": "concise technical summary",
  "severity": "Small" | "Medium" | "Large" | "",
  "estimatedPrice": "e.g. 150 - 300 SAR or Inspection Quote",
  "visitCharge": ${settings.visitChargeInside},
  "area": "district mentioned in chat, else empty string",
  "customerName": "customer name if mentioned, else empty string",
  "phone": "phone number if mentioned, else empty string",
  "preferredTime": "preferred time if mentioned, else empty string",
  "readyToConfirm": true/false,
  "customerConfirmed": true/false
}
`;

    const userParts = [
      {
        text: `User ID: ${resolvedUserId}
Preferred Language: ${resolvedLang || 'Auto-detect'}
Area / Location Hint: ${areaFromDropdown || 'Not specified'}
Customer Message: ${message || '(Customer sent a photo without text. Inspect visible details carefully, explain what you see politely, assess severity, give an honest estimate if in priceTable, and invite them to tap Book & Confirm Order if ready.)'}`,
      },
    ];

    if (resolvedImageB64) {
      userParts.push({
        inlineData: {
          mimeType: finalMime,
          data: stripDataUrlPrefix(resolvedImageB64),
        },
      });
    }

    const contents = buildGeminiContents(history, userParts);
    const { text: raw, model: usedModel } = await callChatGeminiWithFailover(contents, systemPrompt, true, 0.5);

    let parsed;
    try {
      parsed = parseJsonSafe(raw);
    } catch (_) {
      parsed = {
        reply: raw,
        category: 'General Service',
        problem: message || 'Service request',
        severity: '',
        estimatedPrice: '',
        visitCharge: settings.visitChargeInside,
        area: '',
        customerName: '',
        phone: '',
        preferredTime: '',
        readyToConfirm: /order|book|অর্ডার|বুক|حجز|طلب/i.test(message),
        customerConfirmed: false,
      };
    }

    const resolvedArea = (parsed.area && String(parsed.area).trim())
      ? String(parsed.area).trim()
      : (areaFromDropdown || 'Al Naseem Al Sharqi');

    const draftLocation = {
      ...(locObj || {}),
      area: resolvedArea,
      ...(coords ? { coords, lat: coords.lat, lng: coords.lng } : {}),
    };

    return res.json({
      success: true,
      usedModel,
      reply: parsed.reply,
      readyToConfirm: Boolean(parsed.readyToConfirm),
      customerConfirmed: Boolean(parsed.customerConfirmed),
      photoUrl: photoUrl || null,
      orderDraft: {
        userId: resolvedUserId,
        area: resolvedArea,
        location: draftLocation,
        address: locObj.fullAddress || locObj.address || areaFromDropdown || '',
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
    res.status(500).json({ success: false, error: e.message });
  }
});

// --- 2.3 PRICE TABLE ROUTES ---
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

// --- 2.4 AI Error Logs ---
app.get('/api/ai-logs', async (req, res) => {
  try {
    const snap = await db.collection('ai_logs').orderBy('createdAt', 'desc').limit(50).get();
    res.json({ success: true, logs: snap.docs.map(d => ({ id: d.id, ...d.data() })) });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// --- 3. ORDER (Website Form — Supports Rich Map Pin + Legacy Flat Payload) ---
async function handleWebsiteOrder(req, res) {
  try {
    const body = req.body || {};
    const {
      orderId, service, serviceEn, serviceAr, serviceType, priority, type,
      name, customerName, phone, date, preferredDate, preferredTime, timeSlot,
      notes, dispatchNote, staffNote, amountSar, districtEn, districtAr, lang, source,
    } = body;

    const finalOrderId = orderId || `ALTOHA-${Math.floor(100000 + Math.random() * 900000)}`;
    const finalName = String(name || customerName || '').trim();
    const finalServiceType = serviceType || priority || type || 'Standard';
    const finalDate = preferredDate || date || getRiyadhTimeString();
    const finalTime = preferredTime || timeSlot || '-';
    const richLoc = extractRichLocation(body);

    const baseNote = String(notes || dispatchNote || staffNote || '').trim();
    const finalDispatchNote = [baseNote, richLoc.extraNoteSummary].filter(Boolean).join(' | ');

    const docData = {
      orderId: finalOrderId,
      source: source || 'website',
      lang: lang || 'en',
      service: service || serviceEn || '',
      serviceEn: serviceEn || service || '',
      serviceAr: serviceAr || '',
      serviceType: finalServiceType,
      priority: priority || finalServiceType,
      type: type || finalServiceType,
      name: finalName,
      customerName: finalName,
      phone: String(phone || '').trim(),
      district: richLoc.area,
      districtEn: districtEn || richLoc.area,
      districtAr: districtAr || '',
      address: richLoc.fullAddress,
      location: richLoc.locationDoc,
      googleMapsUrl: richLoc.googleMapsUrl,
      lat: richLoc.lat,
      lng: richLoc.lng,
      accuracyMeters: richLoc.accuracyMeters,
      addressType: richLoc.addressType,
      aptVilla: richLoc.aptVilla,
      nationalAddress: richLoc.nationalAddress,
      directions: richLoc.directions,
      nickname: richLoc.nickname,
      receiverName: richLoc.receiverName,
      receiverPhone: richLoc.receiverPhone,
      date: finalDate,
      preferredDate: finalDate,
      preferredTime: finalTime,
      timeSlot: finalTime,
      notes: baseNote || richLoc.extraNoteSummary,
      dispatchNote: finalDispatchNote,
      staffNote: String(staffNote || finalDispatchNote),
      amountSar: Number(amountSar) || 0,
      status: 'Pending',
      assignedStaffId: null,
      assignedStaffName: null,
      assignedStaffRole: null,
      staffAccepted: false,
      declineReason: '',
      declinedBy: '',
      proofPhotoUrl: null,
      riyadhTime: getRiyadhTimeString(),
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };

    await db.collection('orders').doc(finalOrderId).set(docData);
    res.json({ success: true, orderId: finalOrderId, googleMapsUrl: richLoc.googleMapsUrl });
  } catch (e) {
    res.status(500).json({ success: false, message: e.message });
  }
}

app.post('/api/order', handleWebsiteOrder);
app.post('/api/orders', handleWebsiteOrder); // Compatibility alias

// --- 4. Orders List (Admin App) ---
app.get('/api/orders', async (req, res) => {
  try {
    const snap = await db.collection('orders').orderBy('createdAt', 'desc').limit(100).get();
    res.json({ success: true, orders: snap.docs.map(d => d.data()) });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// --- 4.1 ORDER ASSIGN (Admin Manual + AI Auto-Assign: Role + Zone + Rating) ---
app.post('/api/assign', async (req, res) => {
  try {
    const { orderId, staffId, staffName, staffRole, orderData } = req.body;

    // A) Manual Assign
    if (orderId && staffId) {
      await db.collection('orders').doc(orderId).update({
        status: 'Assigned',
        assignedStaffId: staffId,
        assignedStaffName: staffName || '',
        assignedStaffRole: staffRole || '',
        technician: staffName || '',
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      return res.json({ success: true });
    }

    // B) AI Auto-Assign (works even when Admin App is closed)
    if (orderData && typeof orderData === 'object') {
      const newOrderId = orderData.orderId || `ALTOHA-${Math.floor(100000 + Math.random() * 900000)}`;
      const richLoc = extractRichLocation(orderData);
      const area = richLoc.area;
      const category = orderData.category || orderData.service || 'General Service';
      const visitCharge = Number(orderData.visitCharge) || INITIAL_ADMIN_SETTINGS.visitChargeInside;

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

      const matched = allStaff.filter(s => {
        const sId = s.id || s.docId;
        const isAvailable = s.disabled !== true && s.onDuty === true && !busyStaffIds.has(sId);
        return isAvailable && rolesMatch(s.role, category);
      });

      const areaLow = String(area).toLowerCase();
      const sorted = [...matched].sort((a, b) => {
        const aZone = String(a.area || a.zone || '').toLowerCase();
        const bZone = String(b.area || b.zone || '').toLowerCase();
        const aScore = (aZone && aZone !== 'riyadh' && areaLow.includes(aZone) ? 10 : (aZone.includes('riyadh') ? 5 : 0)) + (Number(a.rating) || 0);
        const bScore = (bZone && bZone !== 'riyadh' && areaLow.includes(bZone) ? 10 : (bZone.includes('riyadh') ? 5 : 0)) + (Number(b.rating) || 0);
        return bScore - aScore;
      });

      let chosenStaff = sorted[0] || null;

      if (sorted.length > 1 && GEMINI_ASSIGN_KEY) {
        try {
          const safeCandidates = sorted.map(s => ({
            id: s.id || s.docId,
            name: s.name || '',
            role: s.role || '',
            zone: s.area || s.zone || '',
            rating: Number(s.rating) || 0,
          }));
          const { text: pickRaw } = await callGeminiSingle(
            GEMINI_ASSIGN_KEY,
            PRIMARY_MODEL,
            [{
              role: 'user',
              parts: [{
                text: `Customer area: ${area}, Category: ${category}, Problem: ${orderData.problem || '-'}.
Candidates: ${JSON.stringify(safeCandidates)}
Pick the single best staff id based on role, zone, and rating. Return JSON: {"staffId": "..."}`,
              }],
            }],
            'You are the dispatch manager AI for AL-TOHA in Riyadh.',
            true,
            0.2
          );
          const pick = parseJsonSafe(pickRaw);
          const found = sorted.find(s => (s.id || s.docId) === pick.staffId);
          if (found) chosenStaff = found;
        } catch (aiErr) {
          console.log('Assign AI fallback (top scored staff):', aiErr.message);
        }
      }

      const finalStaffId = chosenStaff ? (chosenStaff.id || chosenStaff.docId) : null;
      const finalStatus = chosenStaff ? 'Assigned' : 'Pending Queue';
      const nowRiyadh = getRiyadhTimeString();
      const baseProblem = String(orderData.problem || orderData.notes || '').trim();
      const finalDispatchNote = [baseProblem, richLoc.extraNoteSummary].filter(Boolean).join(' | ');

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
        location: richLoc.locationDoc,
        googleMapsUrl: richLoc.googleMapsUrl,
        address: richLoc.fullAddress,
        addressType: richLoc.addressType,
        aptVilla: richLoc.aptVilla,
        nationalAddress: richLoc.nationalAddress,
        directions: richLoc.directions,
        nickname: richLoc.nickname,
        receiverName: richLoc.receiverName,
        receiverPhone: richLoc.receiverPhone,
        accuracyMeters: richLoc.accuracyMeters,
        date: nowRiyadh,
        preferredDate: orderData.preferredDate || nowRiyadh,
        preferredTime: orderData.preferredTime || '-',
        notes: baseProblem,
        dispatchNote: finalDispatchNote,
        staffNote: '',
        problem: baseProblem,
        amountSar: Number(orderData.amountSar) || 0,
        estimatedPrice: orderData.estimatedPrice || '',
        visitCharge,
        finalPrice: null,
        lat: richLoc.lat,
        lng: richLoc.lng,
        status: finalStatus,
        assignedStaffId: finalStaffId,
        assignedStaffName: chosenStaff ? (chosenStaff.name || '') : '',
        assignedStaffRole: chosenStaff ? (chosenStaff.role || category) : '',
        technician: chosenStaff ? (chosenStaff.name || '') : '',
        staffAccepted: false,
        declineReason: '',
        declinedBy: '',
        photoUrl: orderData.photoUrl || null,
        proofPhotoUrl: null,
        riyadhTime: nowRiyadh,
        source: orderData.source || 'web_ai_chat',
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
          message: `Thank you, Sir. Your order is confirmed (#${newOrderId}). ${chosenStaff.name} from our AL-TOHA team has been assigned for ${orderDoc.preferredTime !== '-' ? orderDoc.preferredTime : 'the earliest available slot'}. Visit Charge: ${visitCharge} SAR (FREE once work is confirmed).`,
        });
      }

      broadcast('pending_queue', orderDoc);
      return res.json({
        success: true,
        orderId: newOrderId,
        status: 'Pending Queue',
        message: `Thank you, Sir. We have received your order (#${newOrderId}). Our ${category} technicians are currently engaged, so our An Naseem team has been notified and will confirm your exact slot shortly. Visit Charge: ${visitCharge} SAR (FREE once work is confirmed).`,
      });
    }

    return res.status(400).json({ success: false, error: 'orderId & staffId OR orderData required' });
  } catch (e) {
    console.log('Assign Error:', e.message);
    await logAiError('ASSIGN_AI_ERROR', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

// --- 4.2 Staff Orders ---
async function handleGetStaffOrders(req, res) {
  try {
    const snap = await db.collection('orders').where('assignedStaffId', '==', req.params.staffId).get();
    res.json({ success: true, orders: snap.docs.map(d => d.data()) });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
}
app.get('/api/staff/:staffId/orders', handleGetStaffOrders);
app.get('/api/staff/orders/:staffId', handleGetStaffOrders);

// --- 5. Order Status Update ---
async function handleOrderStatusUpdate(req, res) {
  try {
    const { orderId, status, technician, proofPhotoUrl, finalPrice } = req.body;
    if (!orderId || !status) return res.status(400).json({ success: false, error: 'orderId & status required' });
    const updateData = { status, updatedAt: admin.firestore.FieldValue.serverTimestamp() };
    if (technician !== undefined) updateData.technician = technician;
    if (proofPhotoUrl !== undefined) updateData.proofPhotoUrl = proofPhotoUrl;
    if (finalPrice !== undefined) {
      updateData.finalPrice = Number(finalPrice);
      updateData.amountSar = Number(finalPrice);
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

// --- 5.1 Staff Accounts CRUD ---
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

// --- 6. Uploads ---
const upload = multer({ storage: multer.memoryStorage() });
app.post('/api/upload', upload.single('image'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, error: 'image file required' });
    const folder = req.body.folder || 'uploads';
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

app.get('/api/files', async (req, res) => {
  try {
    const [files] = await bucket.getFiles({ prefix: 'uploads/' });
    res.json({ success: true, files: files.map(f => `https://storage.googleapis.com/${bucket.name}/${f.name}`) });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`AL-TOHA Server live: http://0.0.0.0:${PORT} (Riyadh: ${getRiyadhTimeString()})`);
  console.log(`Gemini Config -> primary=${PRIMARY_MODEL}, fallbacks=${FALLBACK_MODELS.join(' -> ')}, chatKey=${chatKeyInfo.source}, assignKey=${assignKeyInfo.source}`);
});
