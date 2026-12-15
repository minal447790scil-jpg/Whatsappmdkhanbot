// ============================================================
// STATUS HELPER SERVER — phone wala helper status bhejta hai,
// bot usay owner ko WhatsApp par forward kar deta hai.
// Sirf tab chalta hai jab Railway par HELPER_KEY set ho.
// Phone aur server dono par WAHI key honi chahiye.
// ============================================================
const http = require('http');

let current = null; // { sock, ownerJid, getSettings }
let started = false;
let saverHandler = null; // Status Saver ki khabar Telegram tak le jane wala
let lastSaverEvent = null; // { type, value, time }
function onStatusSaverEvent(fn) { saverHandler = fn; }
function getLastSaverEvent() { return lastSaverEvent; }

function registerStatusBot(sock, ownerJid, getSettings) {
    current = { sock, ownerJid, getSettings };
    console.log('[STATUS-HELPER] bot registered:', ownerJid);
}

function statusSettings() {
    try { const g = (current && current.getSettings && current.getSettings()) || {}; return g.status || {}; }
    catch (e) { return {}; }
}

function antideleteEnabled() {
    try { const g = (current && current.getSettings && current.getSettings()) || {}; return !!g.antideleteEnabled; }
    catch (e) { return false; }
}

function timeStr(ts) {
    try { return new Date(Number(ts)).toLocaleString('en-GB', { timeZone: 'Asia/Karachi' }); }
    catch (e) { return ''; }
}

function startStatusHelperServer() {
    if (started) return;
    const KEY = process.env.HELPER_KEY;
    if (!KEY) {
        console.log('[STATUS-HELPER] HELPER_KEY set nahi — server band hai.');
        return;
    }
    started = true;
    const PORT = process.env.PORT || 8080;

    const server = http.createServer((req, res) => {
        const send = (code, text) => { res.writeHead(code, { 'Content-Type': 'text/plain' }); res.end(text); };

        if (req.method === 'GET' && req.url === '/health') return send(200, 'ok');
        if (req.method !== 'POST') return send(404, 'not found');
        if (req.headers['x-helper-key'] !== KEY) return send(403, 'bad key');

        // STATUS SAVER: status-web pairing code / online / offline ki
        // khabar yahan bhejta hai. WhatsApp sock ki zaroorat nahi —
        // code Telegram par jana hai, main bot offline ho tab bhi.
        if (req.url === '/status-saver') {
            let value = '';
            try { value = decodeURIComponent(req.headers['x-saver-value'] || ''); } catch (e) {}
            const ev = { type: req.headers['x-saver-type'] || '', value, time: Date.now() };
            lastSaverEvent = ev;
            console.log('[STATUS-HELPER] status saver khabar:', ev.type, ev.type === 'code' ? '(code)' : value);
            if (saverHandler) { try { saverHandler(ev); } catch (e) {} }
            return send(200, 'ok');
        }

        if (!current || !current.sock) return send(503, 'bot not connected');

        if (req.url === '/status') {
            const kind = req.headers['x-kind'] === 'video' ? 'video' : 'image';
            const chunks = [];
            let size = 0;
            req.on('data', (c) => {
                chunks.push(c);
                size += c.length;
                if (size > 100 * 1024 * 1024) req.destroy();
            });
            req.on('end', async () => {
                try {
                    const buffer = Buffer.concat(chunks);
                    if (!buffer.length) return send(400, 'empty');
                    // Deleted status ki copy ANTIDELETE setting se judi hai:
                    // .antidelete on ho tab hi bhejni hai (owner ki hidayat)
                    if (req.headers['x-deleted'] === '1') {
                        if (!antideleteEnabled()) {
                            console.log('[STATUS-HELPER] Antidelete OFF hai — deleted copy nahi bheja');
                            return send(200, 'skipped-off');
                        }
                    }
                    let fromName = '';
                    try { fromName = decodeURIComponent(req.headers['x-name'] || ''); } catch (e) {}
                    let posterJid = '';
                    try { posterJid = decodeURIComponent(req.headers['x-poster'] || ''); } catch (e) {}
                    let caption = '';
                    if (req.headers['x-deleted'] === '1') {
                        if (posterJid && posterJid.includes('@')) {
                            caption = `Deleted status from @${posterJid.split('@')[0]}`;
                        } else if (fromName) {
                            caption = `Deleted status from ${fromName}`;
                        } else {
                            caption = 'Deleted status';
                        }
                    }
                    const payload = { [kind]: buffer };
                    if (caption) payload.caption = caption;
                    if (posterJid && caption.includes('@')) payload.mentions = [posterJid];
                    await current.sock.sendMessage(current.ownerJid, payload);
                    console.log('[STATUS-HELPER] status WhatsApp par bheja:', kind, buffer.length, 'bytes');
                    send(200, 'sent');
                } catch (e) {
                    console.log('[STATUS-HELPER] send error:', e.message);
                    send(500, 'send failed');
                }
            });
            req.on('error', () => { try { send(500, 'read error'); } catch (e) {} });
            return;
        }

        if (req.url === '/status-arrival') {
            const kind = req.headers['x-kind'] === 'video' ? 'video' : 'image';
            const chunks = [];
            let size = 0;
            req.on('data', (c) => {
                chunks.push(c);
                size += c.length;
                if (size > 100 * 1024 * 1024) req.destroy();
            });
            req.on('end', async () => {
                try {
                    const buffer = Buffer.concat(chunks);
                    if (!buffer.length) return send(400, 'empty');
                    // Auto Download: purane bot ki tarah har status ki copy
                    // owner ko foran bhejni hai — sirf jab setting ON ho
                    const settings = statusSettings();
                    if (!settings.autoStatus || !settings.autoDownload) {
                        console.log('[STATUS-HELPER] Auto Download OFF hai — arrival copy nahi bheja');
                        return send(200, 'skipped-off');
                    }
                    let posterJid = '';
                    try { posterJid = decodeURIComponent(req.headers['x-poster'] || ''); } catch (e) {}
                    let origCaption = '';
                    try { origCaption = decodeURIComponent(req.headers['x-caption'] || ''); } catch (e) {}
                    const fromPart = posterJid && posterJid.includes('@') ? `@${posterJid.split('@')[0]}` : (req.headers['x-name'] ? decodeURIComponent(req.headers['x-name']) : '');
                    const caption = `*Status Downloaded*\n\n👤 *From:* ${fromPart}\n\n📝 *Caption:* ${origCaption || 'No caption'}`;
                    const payload = { [kind]: buffer, caption };
                    if (posterJid && posterJid.includes('@')) payload.mentions = [posterJid];
                    await current.sock.sendMessage(current.ownerJid, payload);
                    console.log('[STATUS-HELPER] status download karke bheja:', kind, buffer.length, 'bytes');
                    send(200, 'sent');
                } catch (e) {
                    console.log('[STATUS-HELPER] arrival send error:', e.message);
                    send(500, 'send failed');
                }
            });
            req.on('error', () => { try { send(500, 'read error'); } catch (e) {} });
            return;
        }

        if (req.url === '/status-event') {
            (async () => {
                try {
                    const statusId = req.headers['x-status-id'] || '';
                    let poster = '';
                    try { poster = decodeURIComponent(req.headers['x-poster'] || ''); } catch (e) {}
                    if (!statusId || !poster) return send(400, 'missing id/poster');
                    const settings = statusSettings();
                    const key = { remoteJid: 'status@broadcast', id: statusId, participant: poster, fromMe: false };
                    // Auto Seen — bilkul purane bot ke tareeqay se
                    if (settings.autoStatus && settings.autoSeen) {
                        try {
                            await current.sock.readMessages([key]);
                            console.log('[STATUS-HELPER] status seen lagaya:', statusId);
                        } catch (e) { console.log('[STATUS-HELPER] seen error:', e.message); }
                    }
                    // Auto Like — purane bot wala random emoji + statusJidList
                    if (settings.autoStatus && settings.autoLike) {
                        const emojis = ['❤️', '🔥', '✨', '✅', '🙌', '🌟'];
                        const emoji = emojis[Math.floor(Math.random() * emojis.length)];
                        try {
                            await current.sock.sendMessage('status@broadcast', {
                                react: { text: emoji, key }
                            }, { statusJidList: [poster] });
                            console.log('[STATUS-HELPER] status par like lagaya:', emoji, statusId);
                        } catch (e) { console.log('[STATUS-HELPER] like error:', e.message); }
                    }
                    send(200, 'done');
                } catch (e) {
                    console.log('[STATUS-HELPER] event error:', e.message);
                    send(500, 'event failed');
                }
            })();
            return;
        }

        if (req.url === '/log') {
            let body = '';
            req.on('data', (c) => { body += c; if (body.length > 30000) req.destroy(); });
            req.on('end', () => {
                body.split('\n').filter(Boolean).slice(0, 20).forEach((line) => {
                    console.log('[HELPER-LOG]', String(line).slice(0, 160));
                });
                send(200, 'ok');
            });
            return;
        }

        if (req.url === '/status-deleted') {
            let body = '';
            req.on('data', (c) => { body += c; if (body.length > 10000) req.destroy(); });
            req.on('end', async () => {
                try {
                    const data = JSON.parse(body || '{}');
                    const text = `🗑️ *Ek status DELETE ho gaya*\n🕐 Wo status jo ${timeStr(data.mtime || Date.now())} par aya tha, lagane wale ne delete kar diya.\nUski copy upar wale messages mein mehfooz hai.`;
                    await current.sock.sendMessage(current.ownerJid, { text });
                    console.log('[STATUS-HELPER] delete ki khabar bheji');
                    send(200, 'sent');
                } catch (e) {
                    send(500, 'failed');
                }
            });
            return;
        }

        return send(404, 'not found');
    });

    server.on('error', (e) => console.log('[STATUS-HELPER] server error:', e.message));
    server.listen(PORT, () => console.log('[STATUS-HELPER] server chal gaya, port', PORT));
}

module.exports = { startStatusHelperServer, registerStatusBot, onStatusSaverEvent, getLastSaverEvent };
