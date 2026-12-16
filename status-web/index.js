// ============================================================
// STATUS WEB CATCHER — asal WhatsApp Web client (whatsapp-web.js)
// Kaam: status ate hi khamoshi se cache kar lo. Delete ho to
// copy main bot ke zariye owner ko WhatsApp par bhej do.
// Har status-shaped event log hota hai taake saboot rahe ke
// asal client ko status milta hai ya nahi.
// ============================================================
const { Client, LocalAuth } = require('whatsapp-web.js');
const fs = require('fs');
const path = require('path');

// Pichle container ki Chromium profile lock phansi ho to saaf kar do —
// warna naya container browser launch nahi kar pata (volume par profile rehti hai)
try {
    const sessDir = '/app/.wwebjs_auth/session';
    for (const f of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
        try { fs.unlinkSync(path.join(sessDir, f)); } catch (e) {}
    }
} catch (e) {}

const PHONE = process.env.PAIR_PHONE || '923416647737';
const BOT_URL = process.env.BOT_URL || '';
const KEY = process.env.HELPER_KEY || '';

const cache = new Map(); // msgId -> { buf, kind, name, poster, time }
const reportedIds = new Set();
let codeRequested = false;

async function forward(buf, kind, time, deleted, name, poster) {
    const res = await fetch(BOT_URL + '/status', {
        method: 'POST',
        headers: {
            'x-helper-key': KEY,
            'x-kind': kind,
            'x-time': String(time || Date.now()),
            ...(deleted ? { 'x-deleted': '1' } : {}),
            ...(name ? { 'x-name': encodeURIComponent(name) } : {}),
            ...(poster ? { 'x-poster': encodeURIComponent(poster) } : {})
        },
        body: buf
    });
    if (!res.ok) throw new Error('main bot response ' + res.status);
}

// Status ka media bot ko bhejo (Auto Download check bot karta hai)
async function requestArrival(buf, kind, name, poster, statusId, captionText) {
    try {
        const res = await fetch(BOT_URL + '/status-arrival', {
            method: 'POST',
            headers: {
                'x-helper-key': KEY,
                'x-kind': kind,
                'x-name': encodeURIComponent(name || ''),
                'x-poster': encodeURIComponent(poster || ''),
                'x-status-id': String(statusId || ''),
                'x-caption': encodeURIComponent(String(captionText || '').slice(0, 300))
            },
            body: buf
        });
        console.log('[WEB] status arrival bot ko bheja, jawab:', res.status);
    } catch (e) {
        console.log('[WEB] status arrival fail:', e.message);
    }
}

// Status ate hi main bot ko khabar do — bot apni .status settings ke
// mutabiq seen/like khud lagata hai (purane bot wala hi tareeqa)
async function requestEvent(statusId, poster, name) {
    try {
        const res = await fetch(BOT_URL + '/status-event', {
            method: 'POST',
            headers: {
                'x-helper-key': KEY,
                'x-status-id': String(statusId || ''),
                'x-poster': encodeURIComponent(poster || ''),
                'x-name': encodeURIComponent(name || '')
            }
        });
        console.log('[WEB] status event bot ko bheja, jawab:', res.status);
    } catch (e) {
        console.log('[WEB] status event fail:', e.message);
    }
}

const client = new Client({
    authStrategy: new LocalAuth({ dataPath: '/app/.wwebjs_auth' }),
    // Naye container par WhatsApp Web pehli dafa load hone mein 30 second
    // se zyada le sakta hai — default timeout par initialize fail ho jata tha
    authTimeoutMs: 120000,
    // Linked Devices mein ye client "Safari (Mac OS)" ban kar dikhe —
    // owner ki hidayat: dono devices Safari hi nazar ayen
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
    puppeteer: {
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--no-zygote', '--single-process']
    }
});

// Status Saver ki khabar main bot ko bhejo — wahan se Telegram par
// owner ko mil jati hai, taake pairing code bar bar kisi se mangna na pare
let saverReady = false;
let saverCodeSends = 0;
let saverCodeTimer = null;
async function notifySaver(type, value) {
    try {
        const res = await fetch(BOT_URL + '/status-saver', {
            method: 'POST',
            headers: {
                'x-helper-key': KEY,
                'x-saver-type': type,
                'x-saver-value': encodeURIComponent(String(value || ''))
            }
        });
        console.log('[WEB] status saver khabar bheji:', type, 'jawab:', res.status);
    } catch (e) {
        console.log('[WEB] status saver khabar fail:', e.message);
    }
}

// Pairing code kabhi kabhi WhatsApp Web ki taraf se fail ho jata hai
// (error "t") — khaas taur par bar bar code mangne par. Aisi surat mein
// client ko fresh restart karke dobara try karo, aur nakami par ruk kar
// wait karo, har 20 second mein hammer mat karo.
let codeErrors = 0;
let pairingInFlight = false;
function waitForQr(timeoutMs) {
    return new Promise((resolve) => {
        const t = setTimeout(() => { cleanup(); resolve(false); }, timeoutMs);
        const onQr = () => { cleanup(); resolve(true); };
        const onReady = () => { cleanup(); resolve(false); };
        function cleanup() {
            clearTimeout(t);
            client.removeListener('qr', onQr);
            client.removeListener('ready', onReady);
        }
        client.once('qr', onQr);
        client.once('ready', onReady);
    });
}
async function restartClient() {
    console.log('[WEB] client restart kar raha hun (fresh page)...');
    try { await client.destroy(); } catch (e) {}
    await new Promise((res) => setTimeout(res, 3000));
    client.initialize().catch((e) => console.log('[WEB] restart initialize error:', e.message));
}

// Library ke requestPairingCode ki jagah direct WA Web API call:
// ek click par sirf ek try, koi auto-regenerate interval nahi,
// aur har step ka log taake error ki asal jagah pata chale.
async function directPairingCode() {
    const out = await client.pupPage.evaluate(async (phone) => {
        const r = { steps: [] };
        try { r.socketState = window.require('WAWebSocketModel').Socket.state; }
        catch (e) { r.socketState = 'err:' + (e && e.message); }
        try {
            const api = window.require('WAWebAltDeviceLinkingApi');
            r.apiKeys = Object.keys(api);
            api.setPairingType('ALT_DEVICE_LINKING');
            r.steps.push('setPairingType ok');
            await api.initializeAltDeviceLinking();
            r.steps.push('initialize ok');
            r.code = await api.startAltLinkingFlow(phone, true);
            r.steps.push('start ok');
        } catch (e) {
            r.error = String((e && e.message) || e);
            r.errorName = e && e.name;
        }
        return r;
    }, PHONE);
    console.log('[WEB] pairing diagnosis:', JSON.stringify(out).slice(0, 500));
    if (out.code) return out.code;
    throw new Error(out.error || 'pairing failed');
}

let lastProfileReset = 0;
async function freshPairingCode(allowReset) {
    while (pairingInFlight) await new Promise((res) => setTimeout(res, 2000));
    pairingInFlight = true;
    try {
        try {
            const code = await directPairingCode();
            codeErrors = 0;
            return code;
        } catch (e) {
            console.log('[WEB] pairing code error:', e.message);
            console.log('[WEB] pairing code error stack:', String(e.stack || '').slice(0, 600));
            // Profile aadha link state mein phansa ho to code nahi banta.
            // Tap par ek dafa pura profile saaf karke fresh try karo
            // (10 minute mein sirf ek reset, warna WhatsApp aur rok lagata hai).
            if (!allowReset || Date.now() - lastProfileReset < 1800000) throw e;
            lastProfileReset = Date.now();
            console.log('[WEB] profile saaf karke fresh pairing try...');
            const qrPromise = waitForQr(60000);
            try { await client.destroy(); } catch (err) {}
            try {
                for (const entry of fs.readdirSync('/app/.wwebjs_auth')) {
                    fs.rmSync(path.join('/app/.wwebjs_auth', entry), { recursive: true, force: true });
                }
            } catch (err) {
                console.log('[WEB] profile saaf nahi hua:', err.message);
            }
            await new Promise((res) => setTimeout(res, 3000));
            client.initialize().catch((err) => console.log('[WEB] reset initialize error:', err.message));
            const gotQr = await qrPromise;
            if (saverReady) return null;
            if (!gotQr) throw e;
            const code = await directPairingCode();
            codeErrors = 0;
            return code;
        }
    } finally {
        pairingInFlight = false;
    }
}

// Main bot Telegram par "STATUS SAVER" dabane par yahan se fresh
// pairing code mangta hai — har click par naya code
const http = require('http');
http.createServer(async (req, res) => {
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true, ready: saverReady });
    if (req.method !== 'POST' || req.url !== '/pair') return send(404, { error: 'not found' });
    if (req.headers['x-helper-key'] !== KEY) return send(403, { error: 'bad key' });
    if (saverReady) return send(200, { ready: true });
    try {
        const code = await freshPairingCode(true);
        if (!code) return send(200, { ready: true });
        console.log('[WEB] Telegram click par fresh pairing code banaya');
        codeRequested = true;
        if (saverCodeTimer) clearTimeout(saverCodeTimer);
        saverCodeTimer = setTimeout(() => { codeRequested = false; }, 150000);
        return send(200, { code });
    } catch (e) {
        console.log('[WEB] fresh code error:', e.message);
        return send(503, { error: 'not ready yet' });
    }
}).listen(8080, () => console.log('[WEB] pair server chal gaya, port 8080'));

client.on('qr', () => {
    // Owner ki hidayat: code khud generate NA karo. Pairing code sirf
    // tab bane jab owner Telegram par STATUS SAVER click kare (/pair).
    console.log('[WEB] qr event (session not authenticated yet) — code ke liye Telegram click ka intezar hai');
});

client.on('authenticated', () => console.log('[WEB] authenticated'));
client.on('loading_screen', (p) => console.log('[WEB] loading:', p));
client.on('ready', () => {
    console.log('[WEB] READY — asal WhatsApp Web client connected hai');
    saverReady = true;
    saverCodeSends = 0;
    codeRequested = false;
    if (saverCodeTimer) { clearTimeout(saverCodeTimer); saverCodeTimer = null; }
    notifySaver('ready');
    setTimeout(openUpdatesTab, 15000);
    setTimeout(probeStatusStore, 45000);
    setTimeout(probeStatusStore, 165000);
});

// Updates tab kholo jese banda khud kholta hai — WhatsApp Web status
// ki list aksar tabhi mangwata hai jab tab khule
async function openUpdatesTab() {
    try {
        const clicked = await client.pupPage.evaluate(() => {
            const els = Array.from(document.querySelectorAll('button, [role="button"], a, span'));
            const hit = els.find((e) => {
                const l = (e.getAttribute && (e.getAttribute('aria-label') || e.getAttribute('title') || '')) || '';
                return /updates|status/i.test(l);
            });
            if (hit) { hit.click(); return (hit.getAttribute('aria-label') || hit.getAttribute('title') || 'clicked'); }
            return null;
        });
        console.log('[WEB] Updates tab click:', clicked || 'koi element nahi mila');
    } catch (e) {
        console.log('[WEB] Updates tab error:', e.message);
    }
}

// WhatsApp Web ke andar status store ki shakal dekho — status wahan
// jama hota hai, message event mein aye ya na aye, ye saboot dega
async function probeStatusStore() {
    try {
        const out = await client.pupPage.evaluate(() => {
            const info = {};
            try {
                info.hasStore = !!window.Store;
                info.hasWWebJS = !!window.WWebJS;
                const store = window.Store || {};
                info.storeKeyCount = Object.keys(store).length;
                info.storeKeys = Object.keys(store).filter((k) => /status/i.test(k));
                const S = store.StatusV3 || store.Status || null;
                if (S) {
                    info.statusObjKeys = Object.keys(S).slice(0, 40);
                    const coll = S.statusCollection || S.collection || null;
                    if (coll && typeof coll.length === 'number') info.collectionSize = coll.length;
                    if (typeof S.getStatus === 'function') info.hasGetStatus = true;
                }
            } catch (e) { info.err = String(e); }
            return info;
        });
        console.log('[WEB] status store probe:', JSON.stringify(out).slice(0, 500));
    } catch (e) {
        console.log('[WEB] probe error:', e.message);
    }
}
client.on('auth_failure', async (m) => {
    console.log('[WEB] auth failure:', m);
    saverReady = false;
    notifySaver('offline', 'auth failure');
    try { await client.destroy(); } catch (e) {}
    setTimeout(() => {
        client.initialize().catch((e) => console.log('[WEB] auth failure ke baad initialize error:', e.message));
    }, 5000);
});
client.on('disconnected', async (r) => {
    console.log('[WEB] disconnected:', r);
    saverReady = false;
    notifySaver('offline', r);
    if (String(r) === 'LOGOUT') {
        console.log('[WEB] phone se logout hua hai — dobara link karna hoga, khud theek nahi hoga');
        return;
    }
    // Aam disconnect par khud dobara connect karo (session volume mein hai)
    console.log('[WEB] 10 second mein dobara connect kar raha hun...');
    await new Promise((res) => setTimeout(res, 10000));
    try { await client.destroy(); } catch (e) {}
    client.initialize().catch((e) => console.log('[WEB] dobara initialize error:', e.message));
});

// Watchdog: kabhi kabhi Chromium page andar se crash ho jata hai
// ("Target closed") aur na disconnected event ata hai na client khud
// theek hota hai — status saver khamoshi se off para rehta hai.
// Har 5 minute client ki halat check karo; page mara hua mile to
// session volume se dobara initialize kar do (pair dobara nahi karna
// parta). UNPAIRED halat mein kuch nahi karna — wo click ka intezar hai,
// code khud generate karna mana hai.
let shuttingDown = false;
let watchdogBusy = false;
let watchdogBadStates = 0;
setInterval(async () => {
    if (watchdogBusy || shuttingDown) return;
    watchdogBusy = true;
    try {
        const state = await Promise.race([
            client.getState(),
            new Promise((_, rej) => setTimeout(() => rej(new Error('state timeout')), 20000))
        ]);
        if (state === 'CONNECTED') {
            watchdogBadStates = 0;
        } else if (saverReady && state && state !== 'OPENING') {
            watchdogBadStates++;
            console.log('[WEB] watchdog: ready tha lekin state', state, '(' + watchdogBadStates + ')');
            if (watchdogBadStates >= 2) throw new Error('state ' + state);
        }
    } catch (e) {
        const msg = String((e && e.message) || e);
        const pageDead = /Target closed|Session closed|Protocol error|state timeout|state /.test(msg);
        if (pageDead) {
            console.log('[WEB] watchdog: client mara hua mila (' + msg + ') — dobara initialize kar raha hun');
            saverReady = false;
            watchdogBadStates = 0;
            try { await client.destroy(); } catch (err) {}
            client.initialize().catch((err) => console.log('[WEB] watchdog initialize error:', err.message));
        }
    } finally {
        watchdogBusy = false;
    }
}, 5 * 60 * 1000);

client.on('message_create', async (msg) => {
    try {
        const isStatus = !!(msg.isStatus || msg.from === 'status@broadcast' || msg.broadcast);
        if (isStatus) {
            console.log('[WEB-CREATE] STATUS-shaped | from:', msg.from, '| type:', msg.type, '| hasMedia:', !!msg.hasMedia);
            await handleStatusMsg(msg);
        }
    } catch (e) {}
});

client.on('message', async (msg) => {
    try {
        const isStatus = !!(msg.isStatus || msg.from === 'status@broadcast' || msg.broadcast);
        if (!isStatus) return;
        console.log('[WEB] message | from:', msg.from, '| isStatus:', isStatus, '| type:', msg.type, '| hasMedia:', !!msg.hasMedia);
        await handleStatusMsg(msg);
    } catch (e) {
        console.log('[WEB] message handler error:', e.message);
    }
});

async function handleStatusMsg(msg) {
    try {

        let name = '';
        try {
            const c = await msg.getContact();
            name = (c && (c.name || c.pushname)) || '';
        } catch (e) {}
        // Lagane wale ka JID — status id ke aakhri hisse se ya author se
        const serialized = (msg.id && msg.id._serialized) || '';
        const parts = serialized.split('_');
        const poster = msg.author || (parts.length >= 4 ? parts.slice(3).join('_') : '');
        const statusId = (msg.id && msg.id.id) || parts[2] || '';
        console.log('[WEB] STATUS mila | from:', name || msg.from, '| type:', msg.type, '| poster:', poster);

        if (msg.hasMedia) {
            try {
                const media = await msg.downloadMedia();
                if (media && media.data) {
                    const buf = Buffer.from(media.data, 'base64');
                    const kind = (media.mimetype || '').indexOf('video') === 0 ? 'video' : 'image';
                    cache.set(msg.id._serialized, { buf, kind, name, poster, time: (msg.timestamp || 0) * 1000 || Date.now() });
                    console.log('[WEB] status cache ho gaya (khamosh save):', kind, buf.length, 'bytes |', name);
                } else {
                    console.log('[WEB] status media download khaali aya');
                }
            } catch (e) {
                console.log('[WEB] status download error:', e.message);
            }
        } else {
            cache.set(msg.id._serialized, { buf: null, kind: 'text', name, poster, time: (msg.timestamp || 0) * 1000 || Date.now(), body: msg.body || '' });
            console.log('[WEB] text status cache ho gaya |', name);
        }
        // Bot ko khabar do (sirf pehli dafa — dono events ate hain)
        if (statusId && poster && !reportedIds.has(statusId)) {
            reportedIds.add(statusId);
            requestEvent(statusId, poster, name);
            // Auto Download ke liye media bhi bot ko bhejo — bot apni
            // setting dekh kar copy owner ko bhejega ya chhor dega
            const entry = cache.get(msg.id._serialized);
            if (entry && entry.buf) {
                requestArrival(entry.buf, entry.kind, name, poster, statusId, msg.body || '');
            }
        }
        // cache bohat bara na ho
        if (cache.size > 300) {
            const first = cache.keys().next().value;
            cache.delete(first);
        }
    } catch (e) {
        console.log('[WEB] status handler error:', e.message);
    }
}

const sentDeleted = new Set();

client.on('message_revoke_everyone', async (after, before) => {
    try {
        const target = before || after;
        const idCandidates = [
            after && after.id && after.id._serialized,
            before && before.id && before.id._serialized,
            after && after._data && after._data.id && after._data.id._serialized,
            before && before._data && before._data.id && before._data.id._serialized
        ].filter(Boolean);
        const id = idCandidates[0];
        const isStatus = !!((target && (target.isStatus || target.from === 'status@broadcast')) ||
            (after && (after.isStatus || after.from === 'status@broadcast')));
        console.log('[WEB] REVOKE event | id:', id, '| isStatus:', isStatus, '| before hai:', !!before,
            '| before keys:', before ? JSON.stringify({ id: before.id, author: before.author, from: before.from, notify: before._data && before._data.notifyName }).slice(0, 220) : 'none');

        let hit = null;
        let hitId = null;
        for (const cand of idCandidates) {
            if (cache.has(cand)) { hit = cache.get(cand); hitId = cand; break; }
        }
        // Status revoke mein id aksar nahi milta — sab se recent cached
        // status (jo abhi tak forward nahi hua) hi delete hua hota hai
        if (!hit && isStatus) {
            const now = Date.now();
            for (const [cid, entry] of cache) {
                if (entry.buf && !sentDeleted.has(cid) && now - (entry.time || 0) < 24 * 3600 * 1000) {
                    if (!hit || (entry.time || 0) > (hit.time || 0)) { hit = entry; hitId = cid; }
                }
            }
            if (hit) console.log('[WEB] revoke id match nahi hua — sab se recent cached status ko deleted mana gaya |', hit.name || '');
        }
        if (hit && hit.buf && !sentDeleted.has(hitId)) {
            sentDeleted.add(hitId);
            await forward(hit.buf, hit.kind, hit.time, true, hit.name, hit.poster);
            console.log('[WEB] DELETED status WhatsApp par bhej diya |', hit.name || '');
            cache.delete(hitId);
            return;
        }
        if (isStatus && before && before.hasMedia) {
            try {
                const media = await before.downloadMedia();
                if (media && media.data) {
                    const buf = Buffer.from(media.data, 'base64');
                    let name = '';
                    try { const c = await before.getContact(); name = (c && (c.name || c.pushname)) || ''; } catch (e) {}
                    await forward(buf, (media.mimetype || '').indexOf('video') === 0 ? 'video' : 'image', Date.now(), true, name);
                    console.log('[WEB] deleted status revoke par download karke bhej diya |', name);
                }
            } catch (e) {
                console.log('[WEB] revoke download fail:', e.message);
            }
        }
    } catch (e) {
        console.log('[WEB] revoke handler error:', e.message);
    }
});

console.log('[WEB] client initialize ho raha hai...');
(async () => {
    // Pehli nakami par session NAHI urana — aksar sirf slow start hota
    // hai aur dobara try se wohi saved session chal jata hai, pair dobara
    // nahi karna parta. Session sirf tab saaf karo jab do dafa lagatar
    // initialize fail ho (profile waqai phansa ho).
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            await client.initialize();
            return;
        } catch (e) {
            console.log('[WEB] initialize error (try ' + attempt + '):', e.message);
            try { await client.destroy(); } catch (err) {}
            if (attempt === 2) {
                console.log('[WEB] phansa hua session saaf karke dobara try kar raha hun...');
                try {
                    for (const entry of fs.readdirSync('/app/.wwebjs_auth')) {
                        fs.rmSync(path.join('/app/.wwebjs_auth', entry), { recursive: true, force: true });
                    }
                } catch (err) {
                    console.log('[WEB] session saaf nahi hua:', err.message);
                }
            }
            if (attempt < 3) await new Promise((res) => setTimeout(res, 5000));
        }
    }
    console.log('[WEB] initialize teen dafa fail — ruk gaya hun');
    notifySaver('offline', 'initialize failed');
})();

// Railway restart par container band hota hai — Chromium saaf band karo
// taake profile kharab na ho aur session volume par mehfooz rahe,
// warna har restart par dobara pair karna parta hai
async function gracefulShutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('[WEB] ' + signal + ' mila — client saaf band kar raha hun...');
    setTimeout(() => process.exit(0), 8000).unref();
    try { await client.destroy(); } catch (e) {}
    process.exit(0);
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
