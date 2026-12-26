// ============================================================
// STATUS WEB CATCHER — asal WhatsApp Web client (whatsapp-web.js)
// 2026-12-17: alag status-web service khatam, ye code ab main bot
// ke andar hi chalta hai (ek hi bot, ek hi service). Status ate hi
// khamoshi se cache kar lo, delete ho to copy owner ko WhatsApp par
// bhej do — main bot ko khabar isi process ke helper server ko
// loopback (127.0.0.1) par jati hai, private networking nahi.
// Pairing code SIRF owner ke Telegram STATUS SAVER click par banta
// hai (requestPairCode) — khud kabhi generate nahi hota.
// ============================================================
const { Client, LocalAuth } = require('whatsapp-web.js');
const fs = require('fs');
const path = require('path');

const PHONE = process.env.PAIR_PHONE || '923416647737';
const SESSION_BASE = process.env.STATUS_SESSION_BASE || '/app/sessions';
// Pichle container ki Chromium profile lock phansi ho to saaf kar do —
// warna naya container browser launch nahi kar pata (volume par profile rehti hai)
try {
    const sessDir = SESSION_BASE + '/.wwebjs_auth/session';
    for (const f of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
        try { fs.unlinkSync(path.join(sessDir, f)); } catch (e) {}
    }
} catch (e) {}

const BOT_URL = process.env.BOT_URL || ('http://127.0.0.1:' + (process.env.PORT || 8080));
const KEY = process.env.HELPER_KEY || '';

const cache = new Map(); // msgId -> { buf, kind, name, poster, time }

// Cache sirf RAM mein ho to har restart/recovery par saare cached
// status ur jate hain aur phir deleted copy nahi milti — is liye
// media volume par bhi rakho, boot par wapas load kar lo.
const CACHE_DIR = SESSION_BASE + '/status-cache';
const CACHE_INDEX = path.join(CACHE_DIR, 'index.json');
function persistCacheEntry(id, entry) {
    try {
        fs.mkdirSync(CACHE_DIR, { recursive: true });
        if (entry.buf) fs.writeFileSync(path.join(CACHE_DIR, encodeURIComponent(id) + '.bin'), entry.buf);
        const meta = {};
        for (const [k, v] of cache) {
            meta[k] = { kind: v.kind, name: v.name, poster: v.poster, time: v.time, body: v.body || '', hasBuf: !!v.buf };
        }
        fs.writeFileSync(CACHE_INDEX, JSON.stringify(meta));
    } catch (e) {
        console.log('[WEB] cache disk par save nahi hua:', e.message);
    }
}
function loadPersistedCache() {
    try {
        const meta = JSON.parse(fs.readFileSync(CACHE_INDEX, 'utf8'));
        const cutoff = Date.now() - 24 * 3600 * 1000;
        let loaded = 0;
        for (const [id, v] of Object.entries(meta)) {
            if ((v.time || 0) < cutoff) continue;
            let buf = null;
            if (v.hasBuf) {
                try { buf = fs.readFileSync(path.join(CACHE_DIR, encodeURIComponent(id) + '.bin')); } catch (e) {}
            }
            cache.set(id, { buf, kind: v.kind, name: v.name, poster: v.poster, time: v.time, body: v.body || '' });
            loaded++;
        }
        if (loaded) console.log('[WEB] disk se', loaded, 'cached status wapas load ho gaye');
    } catch (e) {}
}
loadPersistedCache();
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
    authStrategy: new LocalAuth({ dataPath: SESSION_BASE + '/.wwebjs_auth' }),
    // Naye container par WhatsApp Web pehli dafa load hone mein 30 second
    // se zyada le sakta hai — default timeout par initialize fail ho jata tha
    authTimeoutMs: 120000,
    // Linked Devices mein ye client "Safari (Mac OS)" ban kar dikhe —
    // owner ki hidayat: dono devices Safari hi nazar ayen
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
    puppeteer: {
        headless: true,
        // Args bilkul wahi jo kal raat kaam kar rahe thay — aaj ke
        // extra flags (anti-throttle/js-flags) ke saath page READY ke
        // 2 minute baad freeze ho raha tha, is liye wapas purane set par.
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
            '--disable-gpu', '--disable-extensions', '--disable-background-networking',
            '--disable-software-rasterizer', '--mute-audio', '--no-first-run',
            '--disable-features=Translate,MediaRouter,OptimizationHints',
            '--js-flags=--max-old-space-size=384']
    }
});

// Har async kaam ki had — mara hua Chromium page destroy/initialize ko
// hamesha ke liye latka sakta hai, aur latka hua await watchdog ko bhi
// khamoshi se band kar deta tha (2026-12-16 wali khamoshi ki wajah)
function withTimeout(promise, ms, label) {
    return Promise.race([
        promise,
        new Promise((_, rej) => setTimeout(() => rej(new Error(label || 'timeout')), ms))
    ]);
}
async function safeDestroy() {
    try { await withTimeout(client.destroy(), 15000, 'destroy timeout'); }
    catch (e) { console.log('[WEB] destroy saaf nahi hua:', e.message); }
}

// Status Saver ki khabar main bot ko bhejo — wahan se Telegram par
// owner ko mil jati hai, taake pairing code bar bar kisi se mangna na pare
let saverReady = false;
let saverPaired = false; // session link hai — watchdog sirf tab kaam kare jab ye true ho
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
    await safeDestroy();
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
            await safeDestroy();
            try {
                for (const entry of fs.readdirSync(SESSION_BASE + '/.wwebjs_auth')) {
                    fs.rmSync(path.join(SESSION_BASE + '/.wwebjs_auth', entry), { recursive: true, force: true });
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

// Telegram par "STATUS SAVER" dabane par main bot yahan se fresh
// pairing code mangta hai — har click par sirf ek try, khud kabhi nahi
async function requestPairCode() {
    if (saverReady) return { ready: true };
    const code = await freshPairingCode(true);
    if (!code) return { ready: true };
    console.log('[WEB] Telegram click par fresh pairing code banaya');
    codeRequested = true;
    if (saverCodeTimer) clearTimeout(saverCodeTimer);
    saverCodeTimer = setTimeout(() => { codeRequested = false; }, 150000);
    return { code };
}

// Page ke andar ki errors logs mein lao — freeze ki wajah yahin se pata chalegi
function attachPageLogging() {
    try {
        if (!client.pupPage || client.pupPage.__loggingAttached) return;
        client.pupPage.__loggingAttached = true;
        client.pupPage.on('pageerror', (e) => console.log('[WEB] page error:', String(e && e.message || e).slice(0, 220)));
        client.pupPage.on('error', (e) => console.log('[WEB] page crash:', String(e && e.message || e).slice(0, 220)));
        client.pupPage.on('console', (m) => {
            if (m.type() === 'error') console.log('[WEB] page console error:', m.text().slice(0, 220));
        });
    } catch (e) {}
}
setInterval(attachPageLogging, 15000);

client.on('qr', () => {
    // Owner ki hidayat: code khud generate NA karo. Pairing code sirf
    // tab bane jab owner Telegram par STATUS SAVER click kare (/pair).
    console.log('[WEB] qr event (session not authenticated yet) — code ke liye Telegram click ka intezar hai');
});

client.on('authenticated', () => { console.log('[WEB] authenticated'); saverPaired = true; });
client.on('loading_screen', (p) => console.log('[WEB] loading:', p));
client.on('ready', () => {
    console.log('[WEB] READY — asal WhatsApp Web client connected hai');
    saverReady = true;
    saverPaired = true;
    lastReadyAt = Date.now();
    watchdogBadStates = 0;
    recoveryAttempts = 0;
    recovering = false;
    saverCodeSends = 0;
    codeRequested = false;
    if (saverCodeTimer) { clearTimeout(saverCodeTimer); saverCodeTimer = null; }
    notifySaver('ready');
    // Updates tab auto-click band hai: click ke baad page reload hota
    // tha (detached Frame) aur client bar bar girta tha. Status
    // message events se khud ate hain, click ki zaroorat nahi.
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
    saverPaired = false;
    notifySaver('offline', 'pairing needed');
    // Ek dafa dobara initialize karke QR wali halat tak lao taake
    // Telegram click par pairing code ban sake — is ke baad idle
    // intezar hai, watchdog isay nahi chherega (saverPaired false).
    await safeDestroy();
    setTimeout(() => {
        client.initialize().catch((e) => console.log('[WEB] auth failure ke baad initialize error:', e.message));
    }, 5000);
});
client.on('disconnected', async (r) => {
    console.log('[WEB] disconnected:', r);
    saverReady = false;
    notifySaver('offline', r);
    if (String(r) === 'LOGOUT') {
        saverPaired = false;
        console.log('[WEB] phone se logout hua hai — dobara link karna hoga, khud theek nahi hoga');
        return;
    }
    // Aam disconnect par khud dobara connect karo (session volume mein hai)
    console.log('[WEB] 10 second mein dobara connect kar raha hun...');
    await new Promise((res) => setTimeout(res, 10000));
    await safeDestroy();
    client.initialize().catch((e) => console.log('[WEB] dobara initialize error:', e.message));
});

// Watchdog (2026-12-17 dobara likha): Chromium page crash ho jaye
// ("Target closed") to na disconnected event ata hai na client khud
// theek hota hai. Purana watchdog is crash par chala hi nahi aur
// status saver 22 ghante khamoshi se off para raha. Naya tareeqa:
// har 2 minute page ko asal mein probe karo (evaluate + getState,
// dono timeout ke saath), heartbeat log har dafa likho taake
// khamoshi foran nazar aye, mara hua page mile to session volume se
// dobara initialize karo (pair dobara nahi karna parta). Recovery
// ek waqt mein sirf ek, 5 nakam koshishon ke baad 30 minute ruk
// jao aur owner ko khabar do — loop mein provider ko hammer nahi
// karna. UNPAIRED halat mein kuch nahi karna — wo Telegram click ka
// intezar hai, code khud generate karna mana hai.
let shuttingDown = false;
let watchdogBusy = false;
let watchdogBadStates = 0;
let recovering = false;
let recoveryAttempts = 0;
let recoveryCooldownUntil = 0;
let lastStatusAt = 0;
let lastReadyAt = 0;

async function recoverClient(reason) {
    if (recovering || shuttingDown) return;
    if (Date.now() < recoveryCooldownUntil) {
        console.log('[WEB] watchdog: recovery cooldown mein hai, ruk raha hun');
        return;
    }
    recovering = true;
    saverReady = false;
    watchdogBadStates = 0;
    recoveryAttempts++;
    console.log('[WEB] watchdog: client mara hua mila (' + reason + ') — session se dobara initialize, koshish', recoveryAttempts);
    notifySaver('offline', 'watchdog recovering');
    await safeDestroy();
    // Destroy timeout ho jaye to purana Chromium process zinda reh jata
    // hai aur profile lock pakar leta hai — naya browser phir launch hi
    // nahi hota (WS endpoint timeout). Pehle bacha hua process saaf karo.
    // kill -9 profile ko beech likhai mein kaat deta hai aur session
    // kharab ho jata hai — pehle SIGTERM bhejo aur saaf band hone ka
    // waqt do, -9 sirf tab jab process phir bhi zinda ho.
    try {
        require('child_process').execSync("pkill -TERM -f chromium || true", { timeout: 5000 });
        await new Promise((res) => setTimeout(res, 4000));
        require('child_process').execSync("pgrep -f chromium >/dev/null && pkill -9 -f chromium || true", { timeout: 5000 });
        console.log('[WEB] watchdog: purana Chromium process saaf kiya');
    } catch (e) {}
    try {
        const sessDir = SESSION_BASE + '/.wwebjs_auth/session';
        for (const f of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
            try { fs.unlinkSync(path.join(sessDir, f)); } catch (e) {}
        }
    } catch (e) {}
    await new Promise((res) => setTimeout(res, 3000));
    try {
        await withTimeout(client.initialize(), 180000, 'watchdog initialize timeout');
        console.log('[WEB] watchdog: initialize ho gaya, READY ka intezar hai');
    } catch (err) {
        console.log('[WEB] watchdog initialize error:', err.message);
    }
    // Cap sirf initialize fail par nahi — READY aye baghair 5 recovery
    // ho jayen to 30 minute ruk jao, warna loop kabhi band nahi hota.
    // (READY/CONNECTED par recoveryAttempts khud 0 ho jata hai.)
    if (recoveryAttempts >= 5 && !saverReady) {
        recoveryCooldownUntil = Date.now() + 30 * 60 * 1000;
        recoveryAttempts = 0;
        console.log('[WEB] watchdog: 5 koshishon mein READY nahi aya — 30 minute ruk raha hun');
        notifySaver('offline', 'watchdog gave up');
    }
    recovering = false;
}

async function runWatchdogCheck() {
    if (watchdogBusy || shuttingDown || recovering) return;
    watchdogBusy = true;
    try {
        let state = null;
        let pageErr = null;
        let stateErr = null;
        if (!client.pupPage || client.pupPage.isClosed()) {
            pageErr = new Error('page closed');
        } else {
            try {
                state = await withTimeout(client.getState(), 15000, 'state timeout');
            } catch (e) { stateErr = e; }
            if (state !== 'CONNECTED') {
                try {
                    await withTimeout(client.pupPage.evaluate(() => 1), 15000, 'page probe timeout');
                } catch (e) { pageErr = e; }
            }
        }
        const mins = lastStatusAt ? Math.round((Date.now() - lastStatusAt) / 60000) : -1;
        console.log('[WEB] watchdog heartbeat | state:', state, '| ready:', saverReady,
            '| paired:', saverPaired, '| aakhri status (minute pehle):', mins,
            pageErr ? '| page error: ' + pageErr.message : '',
            stateErr ? '| state error: ' + stateErr.message : '');
        // State CONNECTED hai to session link hai, chahe library ka
        // ready event aya ho ya na aya ho (inject ki binding error par
        // ready kabhi fire nahi hota, lekin client asal mein online
        // hota hai — 2026-12-18). Flags yahin theek kar do.
        if (state === 'CONNECTED') {
            watchdogBadStates = 0;
            recoveryAttempts = 0;
            if (!saverPaired || !saverReady) {
                saverPaired = true;
                saverReady = true;
                lastReadyAt = lastReadyAt || Date.now();
                console.log('[WEB] watchdog: state CONNECTED — client online mana gaya');
                notifySaver('ready');
            }
            return;
        }
        // Session link hi nahi — Telegram click ka intezar hai, kuch nahi karna.
        if (!saverPaired) { watchdogBadStates = 0; return; }
        // UNPAIRED ka matlab hai session khatam ho chuka hai aur page
        // QR/pairing wali halat mein khara hai. Is par destroy+initialize
        // ka loop chalana session ko aur kharab karta hai aur kabhi
        // theek nahi hota (2026-12-18: koshish 110 tak loop chala).
        // Sahi rawaiya: paired flag band karo, owner ko ek dafa khabar
        // do, aur client ko isi halat mein chhor do taake Telegram
        // click par pairing code ban sake.
        if (state === 'UNPAIRED' || state === 'UNPAIRED_IDLE') {
            saverPaired = false;
            saverReady = false;
            watchdogBadStates = 0;
            recoveryAttempts = 0;
            console.log('[WEB] watchdog: session khatam hai (UNPAIRED) — recovery loop band, Telegram click ka intezar hai');
            notifySaver('offline', 'pairing needed');
            return;
        }
        if (!pageErr && !stateErr && state === 'OPENING') return;
        // Sirf page band hona (closed/Target closed) asal maut hai —
        // foran recovery. Probe timeout maut NAHI hai: pairing ke baad
        // WhatsApp Web chats sync karne mein masroof hota hai aur page
        // dair se jawab deta hai, lekin status phir bhi ate rehte hain
        // (2026-12-18: probe timeout ke bawajood status cache hua).
        // Aise zinda client ko destroy karna hi asal nuqsan hai.
        // Is liye: READY ke pehle 8 minute timeout ginna hi nahi,
        // us ke baad 5 lagatar kharab check (~10 minute) par recovery.
        const pageDead = pageErr && /page closed|Target closed|Session closed/.test(pageErr.message);
        const reason = pageErr ? pageErr.message : (stateErr ? stateErr.message : 'state ' + state);
        const inGrace = lastReadyAt && (Date.now() - lastReadyAt < 90 * 1000);
        if (!pageDead && inGrace) {
            console.log('[WEB] watchdog: READY ke baad sync chal raha hai (' + reason + ') — intezar, recovery nahi');
            return;
        }
        watchdogBadStates++;
        console.log('[WEB] watchdog: client theek nahi lag raha (' + reason + ') count', watchdogBadStates);
        if (pageDead || watchdogBadStates >= 2) {
            await recoverClient(reason);
        }
    } finally {
        watchdogBusy = false;
    }
}
let saverStarted = false;
setInterval(() => { if (saverStarted) runWatchdogCheck(); }, 60 * 1000);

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

const handlingIds = new Set();
async function handleStatusMsg(msg) {
    lastStatusAt = Date.now();
    const mid = msg.id && msg.id._serialized;
    if (mid) {
        if (handlingIds.has(mid) || cache.has(mid)) return;
        handlingIds.add(mid);
        setTimeout(() => handlingIds.delete(mid), 60000);
    }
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
            let media = null;
            for (let dlTry = 0; dlTry < 3 && !media; dlTry++) {
                try {
                    media = await msg.downloadMedia();
                } catch (e) {
                    console.log('[WEB] status download try', dlTry + 1, 'fail:', e.message);
                    if (/Target closed|Session closed|Protocol error/.test(e.message)) {
                        setTimeout(runWatchdogCheck, 5000);
                        break;
                    }
                    if (dlTry < 2) await new Promise(r => setTimeout(r, 5000 * (dlTry + 1)));
                }
            }
            try {
                if (media && media.data) {
                    const buf = Buffer.from(media.data, 'base64');
                    const kind = (media.mimetype || '').indexOf('video') === 0 ? 'video' : 'image';
                    const entry = { buf, kind, name, poster, time: (msg.timestamp || 0) * 1000 || Date.now() };
                    cache.set(msg.id._serialized, entry);
                    persistCacheEntry(msg.id._serialized, entry);
                    console.log('[WEB] status cache ho gaya (khamosh save):', kind, buf.length, 'bytes |', name);
                } else {
                    console.log('[WEB] status media download khaali aya');
                }
            } catch (e) {
                console.log('[WEB] status cache error:', e.message);
            }
        } else {
            const textEntry = { buf: null, kind: 'text', name, poster, time: (msg.timestamp || 0) * 1000 || Date.now(), body: msg.body || '' };
            cache.set(msg.id._serialized, textEntry);
            persistCacheEntry(msg.id._serialized, textEntry);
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
        if (cache.size > 120) {
            const first = cache.keys().next().value;
            cache.delete(first);
        }
    } catch (e) {
        console.log('[WEB] status handler error:', e.message);
    }
}

const sentDeleted = new Set();
const revokeBatch = new Map();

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
        // Serialized id ka format dono taraf mukhtalif hai aur revoke
        // wala id asal message id se bhi alag hota hai (2026-12-25 logs:
        // revoke ACBF..., before.id AC5E...) — is liye pehle asal id ko
        // cache key ke andar kahin bhi dhoondo.
        if (!hit && isStatus) {
            const innerIds = [
                before && before.id && before.id.id,
                after && after.id && after.id.id,
                ...idCandidates.map(c => (c.split('_')[2] || ''))
            ].filter(x => x && x.length >= 8);
            for (const [cid, entry] of cache) {
                if (innerIds.some(x => cid.includes(x))) { hit = entry; hitId = cid; break; }
            }
            if (hit) console.log('[WEB] revoke inner id se match ho gaya |', hit.name || '');
        }
        // Phir bhi match na mile to SIRF usi poster ka sab se recent
        // cached status deleted mana jata hai — kisi aur ka kabhi nahi.
        // (Purana fallback kisi ka bhi recent status bhej deta tha:
        // 2026-12-25 Nawaz ke revoke par Client/Asim/Umer ke zinda
        // status "Deleted" ban kar chale gaye thay.)
        // Ek hi poster ke revoke ek saath batch mein ayen (purane status
        // expire/sync) to fallback band — wo asal delete nahi hota.
        if (!hit && isStatus) {
            const poster = (id && id.split('_').slice(3).join('_')) ||
                (before && before.author) || (after && after.author) || '';
            const now = Date.now();
            const recent = (revokeBatch.get(poster) || []).filter(t => now - t < 15000);
            recent.push(now);
            revokeBatch.set(poster, recent);
            if (poster && recent.length < 3) {
                for (const [cid, entry] of cache) {
                    if (entry.buf && entry.poster === poster && !sentDeleted.has(cid) &&
                        now - (entry.time || 0) < 24 * 3600 * 1000) {
                        if (!hit || (entry.time || 0) > (hit.time || 0)) { hit = entry; hitId = cid; }
                    }
                }
                if (hit) console.log('[WEB] revoke poster match se deleted mana gaya |', hit.name || '');
            } else if (poster) {
                console.log('[WEB] revoke batch aya (expire/sync lagta hai) — fallback band | poster:', poster);
            }
        }
        if (!hit && isStatus) {
            console.log('[WEB] revoke ka cached status se match nahi mila — kuch nahi bheja | id:', id,
                '| cache keys:', [...cache.keys()].slice(-5).join(' ; '));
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

let statusWebStarted = false;
async function startStatusWeb() {
    saverStarted = true;
    if (statusWebStarted) return;
    statusWebStarted = true;
    console.log('[WEB] client initialize ho raha hai (main bot ke andar)...');
    // Boot par session KABHI nahi urana — slow start ya timeout session
    // ke kharab hone ka saboot nahi hai, aur wipe karne se acha session
    // bhi hamesha ke liye jata hai (dobara pairing lazmi ho jati hai).
    // Profile saaf sirf owner ke Telegram pairing click par hota hai
    // (freshPairingCode), jab code waqai na ban raha ho.
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            await client.initialize();
            return;
        } catch (e) {
            console.log('[WEB] initialize error (try ' + attempt + '):', e.message);
            await safeDestroy();
            if (attempt < 3) await new Promise((res) => setTimeout(res, 5000));
        }
    }
    console.log('[WEB] initialize teen dafa fail — ruk gaya hun');
    notifySaver('offline', 'initialize failed');
}

// Railway restart par container band hota hai — Chromium saaf band karo
// taake profile kharab na ho aur session volume par mehfooz rahe,
// warna har restart par dobara pair karna parta hai
async function gracefulShutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('[WEB] ' + signal + ' mila — status client saaf band kar raha hun...');
    // process.exit NAHI — ye ab main bot ka hi process hai
    await safeDestroy();
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Alag service mode: main bot Telegram click par yahan se code mangta hai
const http = require('http');
http.createServer(async (req, res) => {
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url === '/health') return send(200, { ok: true, ready: saverReady });
    if (req.url === '/pair-code') {
        if (KEY && req.headers['x-helper-key'] !== KEY) return send(401, { error: 'unauthorized' });
        try { return send(200, await requestPairCode()); }
        catch (e) { return send(200, { error: e.message }); }
    }
    return send(404, { error: 'not found' });
}).listen(process.env.PORT || 8080, () => console.log('[WEB] status-web alag service chal gayi, port', process.env.PORT || 8080));
startStatusWeb().catch((e) => console.log('[WEB] start error:', e.message));
