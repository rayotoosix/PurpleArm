const express = require('express');
const path = require('path');
const https = require('https');
const multer = require('multer');
const { v2: cloudinary } = require('cloudinary');

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use(express.static(path.join(__dirname, 'public')));

cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME || 'aemxhchv',
    api_key: process.env.CLOUDINARY_API_KEY || '381317988329464',
    api_secret: process.env.CLOUDINARY_API_SECRET || 'BMr4C5ApexulCT0i2ct8NsCrsLo'
});

const hasCloudinaryConfig = () => {
    const cfg = cloudinary.config();
    return Boolean(cfg.cloud_name && cfg.cloud_name !== 'your_cloud_name' && cfg.api_key && cfg.api_secret);
};

const recentOrders = [];
const liveAlerts = [];
const usersList = [];
const staffCardsByUser = {};
const staffRejectsByUser = {};
const staffGpsByUser = {};
const staffCompletedByUser = {};
const staffDismissedByUser = {};

let cloudPointers = {
    cloud_sales_url: '',
    cloud_staff_url: '',
    cloud_tasks_url: '',
    updatedAt: new Date().toISOString()
};

const storage = multer.memoryStorage();
const upload = multer({ storage });

function sanitizeSlug(raw) {
    const cleaned = String(raw || 'unknown_staff')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '_');
    return cleaned || 'unknown_staff';
}

function normalizeBooleanFlag(val, defaultValue = false) {
    if (typeof val === 'boolean') return val;
    if (typeof val === 'number') return val !== 0;
    if (typeof val === 'string') {
        const s = val.trim().toLowerCase();
        if (s === 'true' || s === '1' || s === 'yes') return true;
        if (s === 'false' || s === '0' || s === 'no' || s === '') return false;
    }
    return defaultValue;
}

function uploadBufferToCloudinary(buffer, options = {}) {
    return new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(options, (error, result) => {
            if (error) return reject(error);
            resolve(result);
        });
        stream.end(buffer);
    });
}

async function backupJsonToCloudinary(folder, id, payload) {
    if (!hasCloudinaryConfig()) return null;
    const jsonBuffer = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
    const cloudRes = await uploadBufferToCloudinary(jsonBuffer, {
        folder,
        public_id: id,
        resource_type: 'raw',
        overwrite: true
    });
    return cloudRes.secure_url;
}

function fetchJsonHttps(url, redirectCount = 0) {
    return new Promise((resolve, reject) => {
        if (redirectCount > 4) {
            return reject(new Error('Too many redirects'));
        }
        https.get(url, (resp) => {
            if (resp.statusCode >= 300 && resp.statusCode < 400 && resp.headers.location) {
                return fetchJsonHttps(resp.headers.location, redirectCount + 1)
                    .then(resolve)
                    .catch(reject);
            }
            if (resp.statusCode < 200 || resp.statusCode >= 300) {
                return reject(new Error(`HTTP ${resp.statusCode}`));
            }
            let data = '';
            resp.on('data', (chunk) => { data += chunk; });
            resp.on('end', () => {
                try {
                    resolve(JSON.parse(data));
                } catch (e) {
                    reject(e);
                }
            });
        }).on('error', reject);
    });
}

async function persistPointersToCloudinary() {
    try {
        if (!hasCloudinaryConfig()) return;
        await backupJsonToCloudinary('altoha/meta', 'pointers.json', cloudPointers);
    } catch (err) {
        console.error('Pointers Cloudinary Backup Warning:', err.message);
    }
}

async function persistUsersSnapshotToCloudinary() {
    try {
        if (!hasCloudinaryConfig()) return;
        await backupJsonToCloudinary('altoha/meta', 'users_snapshot.json', usersList);
        await backupJsonToCloudinary('', 'altoha_staff_users_db.json', usersList);
    } catch (err) {
        console.error('Users Snapshot Backup Warning:', err.message);
    }
}

async function persistAlertsSnapshotToCloudinary() {
    try {
        if (!hasCloudinaryConfig()) return;
        await backupJsonToCloudinary('altoha/meta', 'live_alerts_snapshot.json', liveAlerts);
    } catch (err) {
        console.error('Alerts Snapshot Backup Warning:', err.message);
    }
}

async function persistOrdersSnapshotToCloudinary() {
    try {
        if (!hasCloudinaryConfig()) return;
        await backupJsonToCloudinary('altoha/meta', 'orders_snapshot.json', recentOrders);
    } catch (err) {
        console.error('Orders Snapshot Backup Warning:', err.message);
    }
}

function extractArrayFromPayload(raw) {
    if (Array.isArray(raw)) return raw;
    if (raw && typeof raw === 'object') {
        if (Array.isArray(raw.users)) return raw.users;
        if (Array.isArray(raw.items)) return raw.items;
        if (Array.isArray(raw.staffs)) return raw.staffs;
        if (Array.isArray(raw.staff)) return raw.staff;
        if (Array.isArray(raw.data)) return raw.data;
        if (Array.isArray(raw.orders)) return raw.orders;
        if (Array.isArray(raw.tasks)) return raw.tasks;
    }
    return [];
}

function mergeUsersIntoMemory(rawList) {
    const items = extractArrayFromPayload(rawList);
    for (const u of items) {
        if (!u || typeof u !== 'object') continue;
        const uname = String(
            u.username || u.stuff_username || u.staffName || u.user || u.id || ''
        ).trim();
        if (!uname) continue;

        const storedPass = String(
            u.password || u.passcode || u.pin || u.pass || ''
        ).trim();

        const isBanned = normalizeBooleanFlag(u.banned, false);
        const isActive = isBanned ? false : normalizeBooleanFlag(u.active, true);

        const idx = usersList.findIndex(
            (existing) =>
                String(existing.username || '').trim().toLowerCase() === uname.toLowerCase() ||
                String(existing.stuff_username || '').trim().toLowerCase() === uname.toLowerCase()
        );

        const normalized = {
            ...u,
            id: idx !== -1 ? usersList[idx].id : String(u.id || `USR-${uname}`),
            username: uname,
            stuff_username: uname,
            name: String(u.name || u.stuff_name || u.fullName || uname).trim(),
            stuff_name: String(u.stuff_name || u.name || u.fullName || uname).trim(),
            password: storedPass || (idx !== -1 ? usersList[idx].password : ''),
            passcode: storedPass || (idx !== -1 ? usersList[idx].passcode : ''),
            position: String(u.position || u.role || u.type || 'Technician').trim(),
            role: String(u.role || u.position || u.type || 'Technician').trim(),
            banned: isBanned,
            active: isActive
        };

        if (idx === -1) {
            usersList.push(normalized);
        } else {
            usersList[idx] = { ...usersList[idx], ...normalized };
        }
    }
}

async function restoreStateFromCloudinary() {
    if (!hasCloudinaryConfig()) return;
    const cfg = cloudinary.config();
    const baseRaw = `https://res.cloudinary.com/${cfg.cloud_name}/raw/upload`;

    try {
        const savedPointers = await fetchJsonHttps(`${baseRaw}/altoha/meta/pointers.json?t=${Date.now()}`);
        if (savedPointers && typeof savedPointers === 'object') {
            cloudPointers = {
                cloud_sales_url: String(savedPointers.cloud_sales_url || cloudPointers.cloud_sales_url || ''),
                cloud_staff_url: String(savedPointers.cloud_staff_url || cloudPointers.cloud_staff_url || ''),
                cloud_tasks_url: String(savedPointers.cloud_tasks_url || cloudPointers.cloud_tasks_url || ''),
                updatedAt: String(savedPointers.updatedAt || cloudPointers.updatedAt || new Date().toISOString())
            };
        }
    } catch (err) {
        console.log('No prior pointers snapshot:', err.message);
    }

    try {
        const savedUsers = await fetchJsonHttps(`${baseRaw}/altoha/meta/users_snapshot.json?t=${Date.now()}`);
        mergeUsersIntoMemory(savedUsers);
    } catch (err) {
        console.log('No prior users snapshot:', err.message);
    }

    try {
        const directStaffDb = await fetchJsonHttps(`${baseRaw}/altoha_staff_users_db.json?t=${Date.now()}`);
        mergeUsersIntoMemory(directStaffDb);
    } catch (err) {
        console.log('No direct staff db snapshot:', err.message);
    }

    if (cloudPointers.cloud_staff_url) {
        try {
            const sep = cloudPointers.cloud_staff_url.includes('?') ? '&' : '?';
            const pointerStaff = await fetchJsonHttps(`${cloudPointers.cloud_staff_url}${sep}t=${Date.now()}`);
            mergeUsersIntoMemory(pointerStaff);
        } catch (err) {
            console.log('No pointer staff snapshot:', err.message);
        }
    }

    try {
        const savedAlerts = await fetchJsonHttps(`${baseRaw}/altoha/meta/live_alerts_snapshot.json?t=${Date.now()}`);
        const alertItems = extractArrayFromPayload(savedAlerts);
        if (alertItems.length > 0 && liveAlerts.length === 0) {
            liveAlerts.push(...alertItems.slice(0, 100));
        }
    } catch (err) {
        console.log('No prior live alerts snapshot:', err.message);
    }

    try {
        const savedOrders = await fetchJsonHttps(`${baseRaw}/altoha/meta/orders_snapshot.json?t=${Date.now()}`);
        const orderItems = extractArrayFromPayload(savedOrders);
        if (orderItems.length > 0 && recentOrders.length === 0) {
            recentOrders.push(...orderItems.slice(0, 100));
        }
    } catch (err) {
        console.log('No prior orders snapshot:', err.message);
    }
}

function findUserIndexByKey(rawKey) {
    const targetKey = decodeURIComponent(String(rawKey || '')).trim().toLowerCase();
    if (!targetKey) return -1;
    return usersList.findIndex((u) =>
        (u.id && String(u.id).toLowerCase() === targetKey) ||
        (u.username && String(u.username).toLowerCase() === targetKey) ||
        (u.stuff_username && String(u.stuff_username).toLowerCase() === targetKey) ||
        (u.user && String(u.user).toLowerCase() === targetKey)
    );
}

// ==========================================
// ইউজার / স্টাফ ম্যানেজমেন্ট, ব্যান ও লগিন API
// ==========================================
async function handleCreateUser(req, res) {
    try {
        const body = req.body || {};
        const username = String(
            body.username || body.stuff_username || body.staffName || body.user || ''
        ).trim();
        const name = String(
            body.name || body.stuff_name || body.fullName || body.userName || username
        ).trim();
        const phone = String(body.phone || body.mobile || body.phoneNumber || '').trim();
        const email = String(body.email || '').trim();
        const password = String(
            body.password || body.passcode || body.pin || body.pass || ''
        ).trim();
        const position = String(
            body.position || body.role || body.type || body.userType || 'Technician'
        ).trim();

        if (!username) {
            return res.status(400).json({
                success: false,
                ok: false,
                valid: false,
                authenticated: false,
                message: 'Staff username is required.'
            });
        }

        if (!password) {
            return res.status(400).json({
                success: false,
                ok: false,
                valid: false,
                authenticated: false,
                message: 'Staff password is required.'
            });
        }

        const existingIdx = usersList.findIndex(
            (u) => u.username && u.username.toLowerCase() === username.toLowerCase()
        );

        const banned = body.banned !== undefined ? normalizeBooleanFlag(body.banned, false) : false;
        const active = banned ? false : (body.active !== undefined ? normalizeBooleanFlag(body.active, true) : true);

        const userRecord = {
            id: existingIdx !== -1
                ? usersList[existingIdx].id
                : String(body.id || `USR-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`),
            name: name || username,
            stuff_name: name || username,
            phone,
            email,
            username,
            stuff_username: username,
            password,
            passcode: password,
            position,
            role: position,
            active,
            banned,
            createdAt: existingIdx !== -1 ? usersList[existingIdx].createdAt : new Date().toISOString(),
            updatedAt: new Date().toISOString()
        };

        if (existingIdx !== -1) {
            usersList[existingIdx] = userRecord;
        } else {
            usersList.unshift(userRecord);
            if (usersList.length > 200) {
                usersList.pop();
            }
        }

        let backupUrl = null;
        try {
            backupUrl = await backupJsonToCloudinary('altoha/users', `${userRecord.id}.json`, userRecord);
            await persistUsersSnapshotToCloudinary();
        } catch (cloudErr) {
            console.error('User Cloudinary Backup Warning:', cloudErr.message);
        }

        return res.status(200).json({
            success: true,
            ok: true,
            valid: true,
            authenticated: true,
            user: userRecord,
            staff: userRecord,
            data: userRecord,
            backupUrl,
            message: 'User created successfully.'
        });
    } catch (error) {
        console.error('Create User Error:', error);
        return res.status(500).json({
            success: false,
            ok: false,
            valid: false,
            authenticated: false,
            message: error.message || 'Server error while creating user.'
        });
    }
}

async function handleSetBanStatus(req, res, forceBanned) {
    try {
        const body = req.body || {};
        const key = body.username || body.stuff_username || body.user || body.id || req.params.username || req.params.id || '';
        const idx = findUserIndexByKey(key);
        if (idx === -1) {
            return res.status(404).json({
                success: false,
                ok: false,
                message: 'Staff account not found.'
            });
        }

        const nextBanned = typeof forceBanned === 'boolean'
            ? forceBanned
            : normalizeBooleanFlag(body.banned, false);

        usersList[idx] = {
            ...usersList[idx],
            banned: nextBanned,
            active: !nextBanned,
            updatedAt: new Date().toISOString()
        };

        await persistUsersSnapshotToCloudinary();

        return res.status(200).json({
            success: true,
            ok: true,
            banned: nextBanned,
            user: usersList[idx],
            staff: usersList[idx],
            message: nextBanned ? 'Staff account banned.' : 'Staff account unbanned.'
        });
    } catch (error) {
        console.error('Ban Status Error:', error);
        return res.status(500).json({
            success: false,
            ok: false,
            message: error.message || 'Failed to update ban status.'
        });
    }
}

async function handleStaffLogin(req, res) {
    const body = req.body || {};
    const inputUser = String(
        body.username || body.stuff_username || body.staffName || body.user || ''
    ).trim();
    const inputPass = String(
        body.password || body.passcode || body.pin || body.pass || ''
    ).trim();

    if (!inputUser || !inputPass) {
        return res.status(401).json({
            success: false,
            ok: false,
            valid: false,
            authenticated: false,
            matched: false,
            message: 'Username and password are required.'
        });
    }

    await restoreStateFromCloudinary();

    const targetLower = inputUser.toLowerCase();
    const found = usersList.find((u) => {
        const c1 = String(u.username || '').trim().toLowerCase();
        const c2 = String(u.stuff_username || '').trim().toLowerCase();
        const c3 = String(u.user || '').trim().toLowerCase();
        return c1 === targetLower || c2 === targetLower || c3 === targetLower;
    });

    if (!found) {
        return res.status(401).json({
            success: false,
            ok: false,
            valid: false,
            authenticated: false,
            matched: false,
            message: 'Staff account is not registered.'
        });
    }

    const isBanned = normalizeBooleanFlag(found.banned, false) || found.active === false;
    if (isBanned) {
        return res.status(403).json({
            success: false,
            ok: false,
            valid: false,
            authenticated: false,
            matched: false,
            banned: true,
            message: 'This staff account is banned.'
        });
    }

    const storedPass = String(
        found.password || found.passcode || found.pin || found.pass || ''
    ).trim();

    if (!storedPass || storedPass !== inputPass) {
        return res.status(401).json({
            success: false,
            ok: false,
            valid: false,
            authenticated: false,
            matched: false,
            message: 'Invalid username or password.'
        });
    }

    const resolvedUsername = String(found.username || found.stuff_username || inputUser).trim();
    const resolvedName = String(found.name || found.stuff_name || resolvedUsername).trim();
    const resolvedPosition = String(found.position || found.role || 'Technician').trim();

    return res.status(200).json({
        success: true,
        ok: true,
        valid: true,
        authenticated: true,
        matched: true,
        banned: false,
        username: resolvedUsername,
        stuff_username: resolvedUsername,
        name: resolvedName,
        stuff_name: resolvedName,
        position: resolvedPosition,
        role: resolvedPosition,
        staff: {
            id: found.id,
            username: resolvedUsername,
            stuff_username: resolvedUsername,
            name: resolvedName,
            stuff_name: resolvedName,
            position: resolvedPosition,
            role: resolvedPosition,
            banned: false
        },
        message: 'Staff login successful.'
    });
}

async function handleGetUsers(req, res) {
    if (usersList.length === 0) {
        await restoreStateFromCloudinary();
    }
    return res.status(200).json({
        success: true,
        ok: true,
        users: usersList,
        items: usersList
    });
}

async function handleDeleteUser(req, res) {
    const rawKey = req.params.id || req.params.username || (req.body && (req.body.username || req.body.id)) || '';
    const index = findUserIndexByKey(rawKey);
    if (index === -1) {
        return res.status(404).json({
            success: false,
            ok: false,
            message: 'User not found.'
        });
    }

    const [removed] = usersList.splice(index, 1);
    await persistUsersSnapshotToCloudinary();

    return res.status(200).json({
        success: true,
        ok: true,
        deleted: removed,
        message: 'User deleted successfully.'
    });
}

app.post('/api/staff/create', handleCreateUser);
app.post('/api/staff/login', handleStaffLogin);
app.post('/api/staff/ban', (req, res) => handleSetBanStatus(req, res, true));
app.post('/api/staff/unban', (req, res) => handleSetBanStatus(req, res, false));
app.post('/api/users/ban', (req, res) => handleSetBanStatus(req, res, true));
app.post('/api/users/unban', (req, res) => handleSetBanStatus(req, res, false));
app.post('/api/users', handleCreateUser);
app.post('/api/create-user', handleCreateUser);
app.post('/api/staff', handleCreateUser);
app.get('/api/users', handleGetUsers);
app.get('/api/staff', handleGetUsers);
app.delete('/api/users/:id', handleDeleteUser);
app.delete('/api/staff/:username', handleDeleteUser);
app.post('/api/staff/delete', handleDeleteUser);
app.post('/api/users/delete', handleDeleteUser);

app.post('/api/users/sync', handleGetUsers);
app.get('/api/users/sync', handleGetUsers);
app.post('/api/staff/sync', handleGetUsers);
app.get('/api/staff/sync', handleGetUsers);
app.post('/api/sync', async (req, res) => {
    if (usersList.length === 0 || liveAlerts.length === 0 || recentOrders.length === 0) {
        await restoreStateFromCloudinary();
    }
    return res.status(200).json({
        success: true,
        ok: true,
        users: usersList,
        orders: recentOrders,
        items: liveAlerts,
        tasks: liveAlerts,
        pointers: cloudPointers
    });
});

// ==========================================
// স্টাফ Cards / Reject / GPS / Complete / Dismiss APIs
// ==========================================
app.post('/api/staff/cards', async (req, res) => {
    try {
        const body = req.body || {};
        const slug = sanitizeSlug(body.staff_username || body.username);
        const cards = Array.isArray(body.cards) ? body.cards : [];

        const record = {
            staff_username: slug,
            staff_name: String(body.staff_name || slug).trim(),
            position: String(body.position || 'Technician').trim(),
            cards_count: cards.length,
            cards,
            updatedAt: new Date().toISOString()
        };

        staffCardsByUser[slug] = record;

        let backupUrl = null;
        if (hasCloudinaryConfig()) {
            backupUrl = await backupJsonToCloudinary(`altoha/staff/${slug}`, 'cards.json', record);
        }

        return res.status(200).json({
            success: true,
            ok: true,
            backupUrl,
            record
        });
    } catch (error) {
        console.error('Staff Cards Sync Error:', error);
        return res.status(500).json({
            success: false,
            ok: false,
            message: error.message || 'Failed to sync staff cards.'
        });
    }
});

app.get('/api/staff/cards', (req, res) => {
    const slug = sanitizeSlug(req.query.username);
    if (staffCardsByUser[slug]) {
        return res.status(200).json({ success: true, ok: true, ...staffCardsByUser[slug] });
    }
    return res.status(200).json({ success: true, ok: true, records: staffCardsByUser });
});

app.post('/api/staff/reject', async (req, res) => {
    try {
        const body = req.body || {};
        const slug = sanitizeSlug(body.staff_username || body.username);

        const list = staffRejectsByUser[slug] || [];
        list.unshift({
            ...body,
            staff_username: slug,
            rejectedAt: new Date().toISOString()
        });
        if (list.length > 100) list.pop();
        staffRejectsByUser[slug] = list;

        let backupUrl = null;
        if (hasCloudinaryConfig()) {
            backupUrl = await backupJsonToCloudinary(`altoha/staff/${slug}`, 'rejects.json', list);
        }

        return res.status(200).json({
            success: true,
            ok: true,
            backupUrl
        });
    } catch (error) {
        return res.status(500).json({
            success: false,
            ok: false,
            message: error.message || 'Failed to save rejection.'
        });
    }
});

app.post('/api/staff/gps', async (req, res) => {
    try {
        const body = req.body || {};
        const slug = sanitizeSlug(body.staff_username || body.username);

        const gpsRecord = {
            ...body,
            staff_username: slug,
            updatedAt: new Date().toISOString()
        };
        staffGpsByUser[slug] = gpsRecord;

        let backupUrl = null;
        if (hasCloudinaryConfig()) {
            backupUrl = await backupJsonToCloudinary(`altoha/staff/${slug}`, 'gps.json', gpsRecord);
        }

        return res.status(200).json({
            success: true,
            ok: true,
            backupUrl
        });
    } catch (error) {
        return res.status(500).json({
            success: false,
            ok: false,
            message: error.message || 'Failed to save GPS.'
        });
    }
});

app.post('/api/staff/complete', async (req, res) => {
    try {
        const body = req.body || {};
        const slug = sanitizeSlug(body.staff_username || body.username);

        const list = staffCompletedByUser[slug] || [];
        const entry = {
            ...body,
            staff_username: slug,
            status: 'COMPLETED',
            completedAt: new Date().toISOString()
        };
        list.unshift(entry);
        if (list.length > 100) list.pop();
        staffCompletedByUser[slug] = list;

        let backupUrl = null;
        if (hasCloudinaryConfig()) {
            backupUrl = await backupJsonToCloudinary(`altoha/staff/${slug}`, 'completed.json', list);
        }

        return res.status(200).json({
            success: true,
            ok: true,
            backupUrl,
            entry
        });
    } catch (error) {
        return res.status(500).json({
            success: false,
            ok: false,
            message: error.message || 'Failed to save completed work.'
        });
    }
});

app.post('/api/staff/dismiss', async (req, res) => {
    try {
        const body = req.body || {};
        const slug = sanitizeSlug(body.staff_username || body.username);

        const list = staffDismissedByUser[slug] || [];
        const entry = {
            ...body,
            staff_username: slug,
            status: 'DISMISSED',
            dismissedAt: new Date().toISOString()
        };
        list.unshift(entry);
        if (list.length > 100) list.pop();
        staffDismissedByUser[slug] = list;

        let backupUrl = null;
        if (hasCloudinaryConfig()) {
            backupUrl = await backupJsonToCloudinary(`altoha/staff/${slug}`, 'dismissed.json', list);
        }

        return res.status(200).json({
            success: true,
            ok: true,
            backupUrl,
            entry
        });
    } catch (error) {
        return res.status(500).json({
            success: false,
            ok: false,
            message: error.message || 'Failed to save dismissed work.'
        });
    }
});

// ==========================================
// ডিরেক্ট Live Push & Tasks API (Targeted & Everyone)
// ==========================================
function buildAlertRecord(body = {}) {
    const pushToEveryone = Boolean(body.pushToEveryone || body.broadcastAll);
    const assignedToUsername = pushToEveryone
        ? 'ALL'
        : String(
            body.assignedToUsername ||
            body.assignedTo ||
            body.assigned_to ||
            body.targetUsername ||
            body.staffUsername ||
            body.username ||
            ''
        ).trim();
    const assignedToName = pushToEveryone
        ? 'EVERYONE'
        : String(body.assignedToName || body.clientName || assignedToUsername || '').trim();
    const assignedToPosition = pushToEveryone
        ? 'ALL STAFF'
        : String(body.assignedToPosition || body.category || 'Technician').trim();

    const taskCode = String(body.code || body.id || `LIVE-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`).trim();
    const taskTitle = String(body.title || body.work || 'New Direction').trim();
    const taskLocation = String(body.location || body.address || 'Al Yarmuk, Riyadh').trim();

    return {
        id: taskCode,
        code: taskCode,
        title: taskTitle,
        clientName: String(body.clientName || body.customerName || assignedToName || 'Client').trim(),
        customerNumber: String(body.phone || body.customerNumber || '').trim(),
        direction: String(body.direction || body.workDetails || body.adminInstruction || taskTitle).trim(),
        adminInstruction: String(body.adminInstruction || body.direction || 'Complete on-site').trim(),
        time: String(body.time || body.dateTime || new Date().toLocaleString()).trim(),
        location: taskLocation,
        mapLink: String(body.mapLink || '').trim(),
        phone: String(body.phone || body.customerNumber || '').trim(),
        status: String(body.status || 'Assigned').trim(),
        assignedTo: assignedToUsername,
        assignedToUsername,
        assignedToName,
        assignedToPosition,
        pushToEveryone,
        broadcastAll: pushToEveryone,
        createdAt: Date.now()
    };
}

function getFilteredAlerts(rawStaffFilter) {
    const usernameFilter = String(rawStaffFilter || '').trim().toLowerCase();
    if (!usernameFilter) return liveAlerts;
    return liveAlerts.filter((item) => {
        if (item.pushToEveryone || item.broadcastAll) return true;
        const target = String(item.assignedToUsername || item.assignedTo || '').trim().toLowerCase();
        return !target || target === 'all' || target === usernameFilter;
    });
}

async function handleCreateLiveTask(req, res) {
    const alertItem = buildAlertRecord(req.body || {});
    liveAlerts.unshift(alertItem);
    if (liveAlerts.length > 100) {
        liveAlerts.pop();
    }
    await persistAlertsSnapshotToCloudinary();
    return res.status(200).json({
        success: true,
        ok: true,
        item: alertItem,
        task: alertItem
    });
}

async function handleListLiveTasks(req, res) {
    if (liveAlerts.length === 0) {
        await restoreStateFromCloudinary();
    }
    const items = getFilteredAlerts(req.query.username || req.query.staff || '');
    return res.status(200).json({
        success: true,
        ok: true,
        items,
        tasks: items
    });
}

app.post('/api/live-push', handleCreateLiveTask);
app.get('/api/live-push', handleListLiveTasks);
app.post('/api/tasks', handleCreateLiveTask);
app.get('/api/tasks', handleListLiveTasks);

// ==========================================
// অর্ডার API
// ==========================================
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

        let backupUrl = null;
        if (hasCloudinaryConfig()) {
            backupUrl = await backupJsonToCloudinary('altoha/orders', `${orderRecord.orderId}.json`, orderRecord);
            await persistOrdersSnapshotToCloudinary();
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

app.get('/api/orders', async (req, res) => {
    if (recentOrders.length === 0) {
        await restoreStateFromCloudinary();
    }
    return res.status(200).json({
        success: true,
        orders: recentOrders
    });
});

// ==========================================
// Cloudinary URL Pointers API
// ==========================================
app.get('/api/cloud-pointers', (req, res) => {
    return res.status(200).json({
        success: true,
        ok: true,
        ...cloudPointers
    });
});

app.post('/api/cloud-pointers', async (req, res) => {
    try {
        const body = req.body || {};
        const key = String(body.key || '').trim();
        const url = String(body.url || '').trim();

        if (key && ['cloud_sales_url', 'cloud_staff_url', 'cloud_tasks_url'].includes(key)) {
            cloudPointers[key] = url;
        }
        if (typeof body.cloud_sales_url === 'string') cloudPointers.cloud_sales_url = body.cloud_sales_url.trim();
        if (typeof body.cloud_staff_url === 'string') cloudPointers.cloud_staff_url = body.cloud_staff_url.trim();
        if (typeof body.cloud_tasks_url === 'string') cloudPointers.cloud_tasks_url = body.cloud_tasks_url.trim();

        cloudPointers.updatedAt = new Date().toISOString();
        await persistPointersToCloudinary();

        return res.status(200).json({
            success: true,
            ok: true,
            ...cloudPointers
        });
    } catch (error) {
        return res.status(500).json({
            success: false,
            ok: false,
            message: error.message || 'Failed to update cloud pointers.'
        });
    }
});

// ==========================================
// ফাইল আপলোড ও সার্ভার স্টার্ট
// ==========================================
app.post('/api/upload', upload.single('file'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, message: 'No file provided.' });
        }
        if (!hasCloudinaryConfig()) {
            return res.status(500).json({ success: false, message: 'Cloudinary is not configured.' });
        }
        const folder = String((req.body && req.body.folder) || 'altoha/uploads').trim();
        const result = await uploadBufferToCloudinary(req.file.buffer, {
            folder,
            resource_type: 'auto'
        });
        return res.status(200).json({
            success: true,
            url: result.secure_url,
            public_id: result.public_id
        });
    } catch (error) {
        return res.status(500).json({ success: false, message: error.message || 'Upload failed.' });
    }
});

const PORT = process.env.PORT || 3000;
restoreStateFromCloudinary().finally(() => {
    app.listen(PORT, () => {
        console.log(`Server running on port ${PORT}`);
    });
});
