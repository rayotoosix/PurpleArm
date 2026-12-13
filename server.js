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

function fetchJsonHttps(url) {
    return new Promise((resolve, reject) => {
        https.get(url, (resp) => {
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

function mergeUsersIntoMemory(rawList) {
    if (!Array.isArray(rawList)) return;
    for (const u of rawList) {
        if (!u || typeof u !== 'object') continue;
        const uname = String(u.username || u.stuff_username || '').trim();
        if (!uname) continue;
        const idx = usersList.findIndex(
            (existing) => String(existing.username || '').toLowerCase() === uname.toLowerCase()
        );
        const normalized = {
            ...u,
            username: uname,
            stuff_username: uname,
            name: String(u.name || u.stuff_name || uname).trim(),
            stuff_name: String(u.stuff_name || u.name || uname).trim(),
            password: String(u.password || u.passcode || '').trim(),
            passcode: String(u.passcode || u.password || '').trim(),
            position: String(u.position || u.role || 'Technician').trim(),
            role: String(u.role || u.position || 'Technician').trim(),
            banned: Boolean(u.banned),
            active: u.banned ? false : (u.active !== undefined ? Boolean(u.active) : true)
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

    try {
        const savedAlerts = await fetchJsonHttps(`${baseRaw}/altoha/meta/live_alerts_snapshot.json?t=${Date.now()}`);
        if (Array.isArray(savedAlerts) && liveAlerts.length === 0) {
            liveAlerts.push(...savedAlerts.slice(0, 100));
        }
    } catch (err) {
        console.log('No prior live alerts snapshot:', err.message);
    }
}

function findUserIndexByKey(rawKey) {
    const targetKey = decodeURIComponent(String(rawKey || '')).trim().toLowerCase();
    if (!targetKey) return -1;
    return usersList.findIndex((u) =>
        (u.id && String(u.id).toLowerCase() === targetKey) ||
        (u.username && String(u.username).toLowerCase() === targetKey) ||
        (u.stuff_username && String(u.stuff_username).toLowerCase() === targetKey)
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

        const banned = body.banned !== undefined ? Boolean(body.banned) : false;
        const active = banned ? false : (body.active !== undefined ? Boolean(body.active) : true);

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
            : Boolean(body.banned);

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

    if (usersList.length === 0) {
        await restoreStateFromCloudinary();
    }

    const found = usersList.find(
        (u) =>
            (u.username && String(u.username).trim().toLowerCase() === inputUser.toLowerCase()) ||
            (u.stuff_username && String(u.stuff_username).trim().toLowerCase() === inputUser.toLowerCase())
    );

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

    if (found.banned || found.active === false) {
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

    const storedPass = String(found.password || found.passcode || '').trim();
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

    return res.status(200).json({
        success: true,
        ok: true,
        valid: true,
        authenticated: true,
        matched: true,
        banned: false,
        username: found.username,
        name: found.name,
        stuff_name: found.name,
        position: found.position || found.role || 'Technician',
        staff: {
            id: found.id,
            username: found.username,
            name: found.name,
            position: found.position || found.role || 'Technician',
            role: found.role || found.position || 'Technician',
            banned: false
        },
        message: 'Staff login successful.'
    });
}

function handleGetUsers(req, res) {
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
app.post('/api/sync', (req, res) => {
    return res.status(200).json({
        success: true,
        ok: true,
        users: usersList,
        orders: recentOrders,
        items: liveAlerts,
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
// ডিরেক্ট Live Push API (Targeted & Everyone)
// ==========================================
app.post('/api/live-push', async (req, res) => {
    const body = req.body || {};
    const pushToEveryone = Boolean(body.pushToEveryone || body.broadcastAll);
    const assignedToUsername = pushToEveryone
        ? 'ALL'
        : String(body.assignedToUsername || body.targetUsername || body.staffUsername || '').trim();
    const assignedToName = pushToEveryone
        ? 'EVERYONE'
        : String(body.assignedToName || assignedToUsername || '').trim();
    const assignedToPosition = pushToEveryone
        ? 'ALL STAFF'
        : String(body.assignedToPosition || 'Technician').trim();

    const alertItem = {
        id: String(body.id || `LIVE-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`),
        title: String(body.title || body.work || 'New Direction').trim(),
        direction: String(body.direction || body.workDetails || body.title || '').trim(),
        time: String(body.time || body.dateTime || new Date().toLocaleString()).trim(),
        location: String(body.location || body.address || '').trim(),
        mapLink: String(body.mapLink || '').trim(),
        phone: String(body.phone || body.customerNumber || '').trim(),
        assignedToUsername,
        assignedToName,
        assignedToPosition,
        pushToEveryone,
        broadcastAll: pushToEveryone,
        createdAt: Date.now()
    };

    liveAlerts.unshift(alertItem);
    if (liveAlerts.length > 100) {
        liveAlerts.pop();
    }

    await persistAlertsSnapshotToCloudinary();

    return res.status(200).json({
        success: true,
        ok: true,
        item: alertItem
    });
});

app.get('/api/live-push', (req, res) => {
    const usernameFilter = String(req.query.username || '').trim().toLowerCase();
    const items = !usernameFilter
        ? liveAlerts
        : liveAlerts.filter((item) => {
            if (item.pushToEveryone || item.broadcastAll) return true;
            const target = String(item.assignedToUsername || '').trim().toLowerCase();
            return !target || target === 'all' || target === usernameFilter;
        });

    return res.status(200).json({
        success: true,
        ok: true,
        items
    });
});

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

app.get('/api/orders', (req, res) => {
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
