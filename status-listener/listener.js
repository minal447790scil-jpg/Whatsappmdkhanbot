// Status Listener — chhota companion bot, sirf ek kaam: main account ke
// contacts ke STATUS receive karke save karna, aur delete hone par owner
// ke inbox mein bhej dena. Main bot (index.js) se bilkul alag process —
// usay kuch nahi hota. Ye is liye banaya gaya hai taake test ho sake ke
// ek FRESH companion device ko WhatsApp status delivery deta hai ya nahi
// (purani device ko delivery band hai — 2026-12-04 ko live sabit hua).
require('./lib/patchBaileysStatus'); // <status> stanza handler — socket se pehle

const fs = require('fs');
const path = require('path');
const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    downloadMediaMessage,
    fetchLatestBaileysVersion
} = require('@whiskeysockets/baileys');
const pino = require('pino');

const PAIR_NUMBER = (process.env.PAIR_NUMBER || '923416647737').replace(/\D/g, '');
const BASE = process.env.LISTENER_DIR || './sessions/listener';
const AUTH_DIR = path.join(BASE, 'auth2'); // auth (pehla) failed pairing se kharab ho chuki thi
const MEDIA_DIR = path.join(BASE, 'media');
const STORE_FILE = path.join(BASE, 'store.json');
fs.mkdirSync(AUTH_DIR, { recursive: true });
fs.mkdirSync(MEDIA_DIR, { recursive: true });

// ---------- store (status records + media on disk, volume par) ----------
function loadStore() {
    try { return JSON.parse(fs.readFileSync(STORE_FILE, 'utf8')); } catch (e) { return {}; }
}
function saveStore(s) {
    try { fs.writeFileSync(STORE_FILE, JSON.stringify(s)); } catch (e) {}
}
function prune(store) {
    const now = Date.now();
    for (const id of Object.keys(store)) {
        if (now - (store[id].ts || 0) > 26 * 60 * 60 * 1000) { // status 24h ka hota hai
            try { if (store[id].file) fs.unlinkSync(store[id].file); } catch (e) {}
            delete store[id];
        }
    }
}

const MEDIA_KINDS = {
    imageMessage: { kind: 'image', ext: 'jpg' },
    videoMessage: { kind: 'video', ext: 'mp4' },
    audioMessage: { kind: 'audio', ext: 'ogg' },
    stickerMessage: { kind: 'sticker', ext: 'webp' },
    documentMessage: { kind: 'document', ext: 'bin' }
};

function unwrap(m) {
    let cur = m;
    for (let i = 0; i < 6 && cur; i++) {
        const inner = cur.ephemeralMessage?.message || cur.viewOnceMessage?.message ||
            cur.viewOnceMessageV2?.message || cur.viewOnceMessageV2Extension?.message ||
            cur.documentWithCaptionMessage?.message;
        if (!inner) break;
        cur = inner;
    }
    return cur || {};
}

function isStatusMsg(msg) {
    const k = msg.key || {};
    return k.remoteJid === 'status@broadcast' || k.broadcast === true ||
        (!!k.participant && k.remoteJid !== 'status@broadcast' && !String(k.remoteJid || '').endsWith('@g.us') && !String(k.remoteJid || '').endsWith('@newsletter'));
}

const recentRevokes = new Map();
let sock = null;
let pairingAskedAt = 0;
let pairingTimer = null;
let socketAlive = false;
let wasRegistered = false;

async function askPairingCode() {
    if (!sock || !socketAlive || wasRegistered) return;
    const now = Date.now();
    // Code BILKUL rotate nahi karna: har naya code purane ko maar deta hai,
    // aur user jo code daal raha ho wo beech mein expire ho jata hai (pairing
    // atakne ki asal wajah yehi thi). Ek connection par sirf EK code; naya
    // code sirf tab jab pichla 10 minute purana ho jaye.
    if (now - pairingAskedAt < 10 * 60 * 1000) return;
    pairingAskedAt = now;
    try {
        const code = await sock.requestPairingCode(PAIR_NUMBER);
        console.log('[PAIR] PAIRING_CODE=' + code + ' for ' + PAIR_NUMBER);
    } catch (e) {
        console.log('[PAIR] code error:', e && e.message);
    }
}

async function start() {
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    let version;
    try { version = (await fetchLatestBaileysVersion()).version; } catch (e) {}
    sock = makeWASocket({
        version,
        auth: state,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
        browser: ['Ubuntu', 'Chrome', '20.0.04'],
        syncFullHistory: false,
        markOnlineOnConnect: false
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (u) => {
        const { connection, lastDisconnect } = u;
        if (connection === 'connecting') {
            socketAlive = true;
            if (!state.creds.registered) {
                setTimeout(askPairingCode, 3000);
                if (!pairingTimer) pairingTimer = setInterval(askPairingCode, 60000);
            }
        }
        if (connection === 'open') {
            socketAlive = true;
            wasRegistered = true;
            if (pairingTimer) { clearInterval(pairingTimer); pairingTimer = null; }
            console.log('[LISTENER] connected as', (sock.user && sock.user.id) || '?');
            try { await sock.presenceSubscribe('status@broadcast'); } catch (e) {}
        }
        if (connection === 'close') {
            socketAlive = false;
            const code = lastDisconnect?.error?.output?.statusCode;
            console.log('[LISTENER] closed, code:', code, '| registered:', wasRegistered);
            if (code === DisconnectReason.loggedOut && !wasRegistered) {
                // Pairing ke doran 401 = adhi/kharab creds. Saaf karke bilkul fresh shuru.
                console.log('[LISTENER] pairing 401 — auth saaf karke fresh restart');
                try { fs.rmSync(AUTH_DIR, { recursive: true, force: true }); fs.mkdirSync(AUTH_DIR, { recursive: true }); } catch (e) {}
                setTimeout(() => start().catch(() => {}), 3000);
            } else if (code !== DisconnectReason.loggedOut) {
                setTimeout(() => start().catch(() => {}), 4000);
            } else {
                console.log('[LISTENER] logged out (registered tha) — dobara pair karna hoga');
            }
        }
    });

    sock.ev.on('messages.upsert', async ({ messages }) => {
        for (const msg of messages || []) {
            try { await handleMsg(msg); }
            catch (e) { console.log('[LISTENER] handle error:', e && e.message); }
        }
    });
}

async function handleMsg(msg) {
    const key = msg.key || {};
    const id = key.id;
    if (!id || key.fromMe) return;
    const content = unwrap(msg.message);
    if (!content || !Object.keys(content).length) return;

    // ---- revoke (delete) ----
    const proto = content.protocolMessage;
    if (proto && (proto.type === 0 || proto.type === 'REVOKE') && proto.key && proto.key.id) {
        const targetId = proto.key.id;
        const seenAt = recentRevokes.get(targetId) || 0;
        if (Date.now() - seenAt < 60000) return;
        recentRevokes.set(targetId, Date.now());
        const store = loadStore();
        const rec = store[targetId];
        console.log('[LISTENER] status revoke seen:', targetId, '| stored:', rec ? 'yes' : 'no');
        if (!rec) return;
        await sendReport(rec);
        try { if (rec.file) fs.unlinkSync(rec.file); } catch (e) {}
        delete store[targetId];
        saveStore(store);
        return;
    }

    // ---- naya status ----
    if (!isStatusMsg(msg)) return;
    const typeKey = Object.keys(content).find(k => MEDIA_KINDS[k] || k === 'conversation' || k === 'extendedTextMessage');
    if (!typeKey) return;
    const store = loadStore();
    if (store[id]) return; // redelivery duplicate
    const rec = {
        id,
        from: key.participant || key.remoteJid,
        name: msg.pushName || '',
        ts: Date.now(),
        text: content.conversation || content.extendedTextMessage?.text || content[typeKey]?.caption || '',
        kind: MEDIA_KINDS[typeKey] ? MEDIA_KINDS[typeKey].kind : 'text',
        file: null,
        mediaNote: ''
    };
    if (MEDIA_KINDS[typeKey]) {
        try {
            const buf = await downloadMediaMessage(msg, 'buffer', {});
            if (buf && buf.length) {
                rec.file = path.join(MEDIA_DIR, id + '.' + MEDIA_KINDS[typeKey].ext);
                fs.writeFileSync(rec.file, buf);
            } else rec.mediaNote = 'empty file';
        } catch (e) {
            rec.mediaNote = 'download failed: ' + (e && e.message ? e.message.slice(0, 80) : 'error');
        }
    }
    store[id] = rec;
    prune(store);
    saveStore(store);
    console.log('[LISTENER] status stored:', id, '| kind:', rec.kind, '| media:', rec.file ? 'saved' : (rec.mediaNote || 'n/a'), '| from:', rec.from);
}

async function sendReport(rec) {
    const me = (sock.user && sock.user.id || '').split(':')[0].split('@')[0];
    if (!me) return;
    const ownerJid = me + '@s.whatsapp.net';
    const when = new Date(rec.ts).toLocaleString('en-GB', { timeZone: 'Asia/Karachi' });
    const head = '🗑️ *DELETED STATUS*\n\n👤 ' + (rec.name || '') + ' (' + String(rec.from || '').split('@')[0] + ')\n🕐 ' + when + ' PKT';
    try {
        if (rec.file && fs.existsSync(rec.file)) {
            const buf = fs.readFileSync(rec.file);
            const cap = head + (rec.text ? '\n\n' + rec.text : '');
            if (rec.kind === 'image') await sock.sendMessage(ownerJid, { image: buf, caption: cap });
            else if (rec.kind === 'video') await sock.sendMessage(ownerJid, { video: buf, caption: cap });
            else if (rec.kind === 'sticker') { await sock.sendMessage(ownerJid, { text: head }); await sock.sendMessage(ownerJid, { sticker: buf }); }
            else if (rec.kind === 'audio') { await sock.sendMessage(ownerJid, { text: head }); await sock.sendMessage(ownerJid, { audio: buf, mimetype: 'audio/ogg; codecs=opus', ptt: true }); }
            else await sock.sendMessage(ownerJid, { document: buf, fileName: 'deleted-status', caption: cap });
        } else {
            await sock.sendMessage(ownerJid, { text: head + (rec.text ? '\n\n' + rec.text : '') + (rec.mediaNote ? '\n\n⚠️ Media save nahi ho saki. Wajah: ' + rec.mediaNote : '') });
        }
        console.log('[LISTENER] report sent for', rec.id);
    } catch (e) {
        console.log('[LISTENER] report send error:', e && e.message);
    }
}

start().catch(e => console.log('[LISTENER] start error:', e && e.message));
