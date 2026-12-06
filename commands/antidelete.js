const fs = require('fs');
const path = require('path');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const { writeFile } = require('fs/promises');

const messageStore = new Map();
const recentRevokes = new Map();
const MAX_STORE_SIZE = 1000; // Limit in-memory messages to prevent crashes
// Persistence volume par hai (Railway par sirf /app/sessions mehfooz rehta hai).
const PERSIST_DIR = path.join(__dirname, '../sessions', 'antidelete');
const CONFIG_PATH = path.join(PERSIST_DIR, 'antidelete.json');
const MESSAGE_DB_PATH = path.join(PERSIST_DIR, 'messages.json');
const TEMP_MEDIA_DIR = path.join(PERSIST_DIR, 'media');
const LEGACY_CONFIG_PATH = path.join(__dirname, '../data/antidelete.json');
const LEGACY_MESSAGE_DB_PATH = path.join(__dirname, '../data/messages.json');
try {
    fs.mkdirSync(TEMP_MEDIA_DIR, { recursive: true });
    if (!fs.existsSync(CONFIG_PATH) && fs.existsSync(LEGACY_CONFIG_PATH)) fs.copyFileSync(LEGACY_CONFIG_PATH, CONFIG_PATH);
    if (!fs.existsSync(MESSAGE_DB_PATH) && fs.existsSync(LEGACY_MESSAGE_DB_PATH)) fs.copyFileSync(LEGACY_MESSAGE_DB_PATH, MESSAGE_DB_PATH);
} catch (err) {}

// FIX: pehle 'S' ghalat glyph deta tha aur T-Z (capital) bold hi nahi hote the.
const BOLD_UPPER = ['𝗔','𝗕','𝗖','𝗗','𝗘','𝗙','𝗚','𝗛','𝗜','𝗝','𝗞','𝗟','𝗠','𝗡','𝗢','𝗣','𝗤','𝗥','𝗦','𝗧','𝗨','𝗩','𝗪','𝗫','𝗬','𝗭'];
const BOLD_LOWER = ['𝗮','𝗯','𝗰','𝗱','𝗲','𝗳','𝗴','𝗵','𝗶','𝗷','𝗸','𝗹','𝗺','𝗻','𝗼','𝗽','𝗾','𝗿','𝘀','𝘁','𝘂','𝘃','𝘄','𝘅','𝘆','𝘇'];
const BOLD_DIGIT = ['𝟬','𝟭','𝟮','𝟯','𝟰','𝟱','𝟲','𝟳','𝟴','𝟵'];
const toBold = (text) => String(text).split('').map((c) => {
    if (c >= 'A' && c <= 'Z') return BOLD_UPPER[c.charCodeAt(0) - 65];
    if (c >= 'a' && c <= 'z') return BOLD_LOWER[c.charCodeAt(0) - 97];
    if (c >= '0' && c <= '9') return BOLD_DIGIT[c.charCodeAt(0) - 48];
    return c;
}).join('');

// Ensure media dir exists
if (!fs.existsSync(TEMP_MEDIA_DIR)) {
    fs.mkdirSync(TEMP_MEDIA_DIR, { recursive: true });
}

const getFolderSizeInMB = (folderPath) => {
    try {
        const files = fs.readdirSync(folderPath);
        let totalSize = 0;
        for (const file of files) {
            const filePath = path.join(folderPath, file);
            if (fs.statSync(filePath).isFile()) totalSize += fs.statSync(filePath).size;
        }
        return totalSize / (1024 * 1024);
    } catch (err) {
        return 0;
    }
};

// Media folder ki had 120MB hai — volume kul 500MB ka hai aur usi mein
// bot ki session bhi rehti hai. Purani had 500MB thi, yani folder ke
// bharne tak volume pehle hi full ho jata tha aur bot ruk jata tha
// (ENOSPC, 2026-12-06). Ab had se upar jaye to SAB SE PURANI files
// udti hain — taaza messages ki media mehfooz rehti hai, antidelete
// recovery par koi asar nahi.
const MEDIA_CAP_MB = 120;
const cleanTempFolderIfLarge = () => {
    try {
        if (getFolderSizeInMB(TEMP_MEDIA_DIR) <= MEDIA_CAP_MB) return;
        const files = fs.readdirSync(TEMP_MEDIA_DIR)
            .map((f) => {
                const p = path.join(TEMP_MEDIA_DIR, f);
                try { const s = fs.statSync(p); return { p, size: s.size, mtime: s.mtimeMs }; }
                catch (e) { return null; }
            })
            .filter(Boolean)
            .sort((a, b) => a.mtime - b.mtime);
        let totalMB = files.reduce((sum, f) => sum + f.size, 0) / (1024 * 1024);
        for (const f of files) {
            if (totalMB <= MEDIA_CAP_MB) break;
            try { fs.unlinkSync(f.p); totalMB -= f.size / (1024 * 1024); } catch (e) {}
        }
        console.log('[ANTIDELETE] media folder cap safai ho gayi, ab ~' + Math.round(totalMB) + 'MB');
    } catch (err) {}
};

setInterval(cleanTempFolderIfLarge, 60 * 1000);
setInterval(cleanupMessages, 60 * 60 * 1000);
// Boot par foran ek safai — bhara hua volume pehle khali ho, phir bot
// apna kaam shuru kare
try { cleanTempFolderIfLarge(); cleanupMessages(); } catch (e) {}

function loadAntideleteConfig() {
    try {
        if (!fs.existsSync(CONFIG_PATH)) return { enabled: false };
        return JSON.parse(fs.readFileSync(CONFIG_PATH));
    } catch {
        return { enabled: false };
    }
}

function saveAntideleteConfig(config) {
    try {
        fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
    } catch (err) {}
}

function loadMessages() {
    try {
        if (!fs.existsSync(MESSAGE_DB_PATH)) {
            fs.writeFileSync(MESSAGE_DB_PATH, JSON.stringify({}, null, 2));
        }
        return JSON.parse(fs.readFileSync(MESSAGE_DB_PATH, 'utf8'));
    } catch (err) {
        console.error('Load Messages Error:', err);
        return {};
    }
}

function saveMessages(data) {
    try {
        fs.writeFileSync(MESSAGE_DB_PATH, JSON.stringify(data, null, 2));
    } catch (err) {
        console.error('Save Messages Error:', err);
    }
}

function cleanupMessages() {
    const db = loadMessages();
    const now = Date.now();
    let changed = false;

    for (const id in db) {
        if (now - db[id].timestamp > 24 * 60 * 60 * 1000) {
            if (db[id].mediaPath && fs.existsSync(db[id].mediaPath)) {
                try { fs.unlinkSync(db[id].mediaPath); } catch {}
            }
            delete db[id];
            changed = true;
        }
    }

    if (changed) saveMessages(db);
}

async function handleAntideleteCommand(sock, chatId, message, isAdmin, botData, saveBotData, userId, args) {
    const config = loadAntideleteConfig();
    const match = args[0]?.toLowerCase();

    if (!match) {
        return sock.sendMessage(chatId, {
            text: `╭━━━〔 ${toBold('ANTI-DELETE SETUP')} 〕━━━┈⊷\n` +
                   `┃ ⋄ ${toBold('Status:')} ${config.enabled ? '✅ Enabled' : '❌ Disabled'}\n` +
                   `┃\n` +
                   `┃ ⋄ ${toBold('.antidelete on')} - Enable\n` +
                   `┃ ⋄ ${toBold('.antidelete off')} - Disable\n` +
                   `╰━━━━━━━━━━━━━━━━━━┈⊷`
        }, { quoted: message });
    }

    if (match === 'on') {
        config.enabled = true;
    } else if (match === 'off') {
        config.enabled = false;
    } else {
        return sock.sendMessage(chatId, { text: '*Invalid command. Use .antidelete to see usage.*' }, { quoted: message });
    }

    saveAntideleteConfig(config);
    return sock.sendMessage(chatId, { text: `*Antidelete ${match === 'on' ? 'enabled' : 'disabled'}*` }, { quoted: message });
}

// ---------------------------------------------------------------
// Media helpers
// ---------------------------------------------------------------

// mediaKey har surat mein asal 32-byte Buffer (rc14 mein key kabhi
// Buffer, Uint8Array, base64 string ya {data:...} hoti hai).
function keyToBuffer(k) {
    try {
        if (!k) return null;
        if (Buffer.isBuffer(k)) return k;
        if (k instanceof Uint8Array || Array.isArray(k)) return Buffer.from(k);
        if (typeof k === 'string') return Buffer.from(k, 'base64');
        if (typeof k === 'object') {
            if (Array.isArray(k.data)) return Buffer.from(k.data);
            if (typeof k.data === 'string') return Buffer.from(k.data, 'base64');
        }
    } catch (err) {}
    return null;
}

function hasMediaKey(node) {
    const buf = keyToBuffer(node?.mediaKey);
    return !!buf && buf.length === 32;
}

// Har wrapper utar kar asli message nikalo (pehle sirf EK level utarta tha,
// aur status/ephemeral/view-once ke andar wrapper hone par media miss ho jata tha).
const WRAPPERS = ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'documentWithCaptionMessage'];
function unwrapMessage(m) {
    let cur = m;
    for (let i = 0; i < 6 && cur; i++) {
        const k = WRAPPERS.find((w) => cur[w]?.message);
        if (!k) break;
        cur = cur[k].message;
    }
    return cur;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function downloadOnce(node, type) {
    const fixed = { ...node, mediaKey: keyToBuffer(node.mediaKey) };
    const stream = await downloadContentFromMessage(fixed, type);
    let buffer = Buffer.from([]);
    for await (const chunk of stream) buffer = Buffer.concat([buffer, chunk]);
    return buffer;
}

// Download ki koshish 3 baar (status ki media kabhi kabhi aate hi CDN par
// tayyar nahi hoti). Nakami par error phenkta hai jis mein ASAL WAJAH hoti hai,
// taake logs aur delete-report mein dikhe.
async function downloadWithRetry(node, type) {
    if (!node) throw new Error('media node nahi mila');
    if (!hasMediaKey(node)) throw new Error('mediaKey nahi aayi (WhatsApp ne is device ko key nahi bheji)');
    if (!(node.url || node.directPath)) throw new Error('url/directPath nahi hai (media is device tak nahi pahunchi)');
    let lastErr = null;
    for (let i = 0; i < 3; i++) {
        try {
            const buf = await downloadOnce(node, type);
            if (buf && buf.length > 0) return buf;
            throw new Error('khali file mili');
        } catch (e) {
            lastErr = e;
            if (i < 2) await sleep(1500 * (i + 1));
        }
    }
    throw new Error('download fail (3 koshish): ' + (lastErr && lastErr.message));
}

const MEDIA_KINDS = {
    imageMessage: { type: 'image', ext: 'jpg' },
    stickerMessage: { type: 'sticker', ext: 'webp' },
    videoMessage: { type: 'video', ext: 'mp4' },
    audioMessage: { type: 'audio', ext: 'mp3' }
};

function isStatusMessage(message) {
    const jid = message.key?.remoteJid || '';
    return jid === 'status@broadcast' || message.broadcast === true ||
        (!!message.key?.participant && !jid.endsWith('@g.us') && !jid.endsWith('@newsletter') && !jid.endsWith('@broadcast'));
}

async function storeMessage(message) {
    try {
        const config = loadAntideleteConfig();
        if (!config.enabled || !message.key?.id) return;

        const messageId = message.key.id;
        const remoteJid = message.key.remoteJid || '';
        let content = '';
        let mediaType = '';
        let mediaPath = '';
        let mediaNote = '';
        const sender = message.key.participant || remoteJid;
        const isStatus = isStatusMessage(message);

        const msg = unwrapMessage(message.message);
        if (!msg) return;

        if (msg.conversation) {
            content = msg.conversation;
        } else if (msg.extendedTextMessage?.text) {
            content = msg.extendedTextMessage.text;
        } else {
            const kindKey = Object.keys(MEDIA_KINDS).find((k) => msg[k]);
            if (kindKey) {
                const { type, ext } = MEDIA_KINDS[kindKey];
                const node = msg[kindKey];
                mediaType = type;
                if (type === 'image' || type === 'video') content = node.caption || '';
                try {
                    const buffer = await downloadWithRetry(node, type);
                    mediaPath = path.join(TEMP_MEDIA_DIR, `${messageId}.${ext}`);
                    await writeFile(mediaPath, buffer);
                } catch (e) {
                    mediaPath = '';
                    mediaNote = e.message;
                    console.log('[ANTIDELETE] media save nahi hui:', messageId, '|', type, '|', e.message);
                }
            }
        }

        // Pichli (in-memory) store ko chhota rakho
        if (messageStore.size >= MAX_STORE_SIZE) {
            const firstKey = messageStore.keys().next().value;
            messageStore.delete(firstKey);
        }

        const db = loadMessages();
        db[messageId] = {
            content,
            mediaType,
            mediaPath,
            mediaNote,
            sender,
            isStatus,
            group: remoteJid.endsWith('@g.us') ? remoteJid : null,
            timestamp: Date.now()
        };
        saveMessages(db);

        messageStore.set(messageId, {
            content,
            mediaType,
            mediaPath,
            sender,
            group: remoteJid.endsWith('@g.us') ? remoteJid : null,
            timestamp: new Date().toISOString()
        });

        if (isStatus) {
            console.log('[ANTIDELETE] status stored:', messageId, '| jid:', remoteJid, '| media:', mediaType || 'text', '| mediaSaved:', mediaPath ? 'yes' : 'no');
        }
    } catch (err) {
        // Pehle yahan khamoshi thi — ab asli wajah logs mein aayegi.
        console.log('[ANTIDELETE] storeMessage error:', err && err.message);
    }
}

async function handleMessageRevocation(sock, revocationMessage) {
    try {
        const config = loadAntideleteConfig();
        if (!config.enabled) return;

        const messageId = revocationMessage.message.protocolMessage.key.id;
        console.log('[ANTIDELETE] revoke seen:', messageId, '| jid:', revocationMessage.key.remoteJid);
        // Ek hi delete do raaston se aa sakta hai — report do dafa na jaye.
        if (recentRevokes.has(messageId) && Date.now() - recentRevokes.get(messageId) < 60000) {
            console.log('[ANTIDELETE] duplicate revoke ignored:', messageId);
            return;
        }
        recentRevokes.set(messageId, Date.now());
        const deletedBy = revocationMessage.participant || revocationMessage.key.participant || revocationMessage.key.remoteJid;
        const ownerNumber = sock.user.id.split(':')[0] + '@s.whatsapp.net';

        if (deletedBy.includes(sock.user.id) || deletedBy === ownerNumber) return;

        const db = loadMessages();
        const original = db[messageId];
        if (!original) {
            console.log('[ANTIDELETE] revoked message not in store:', messageId, revocationMessage.key.remoteJid);
            return;
        }

        const sender = original.sender;
        const senderName = sender.split('@')[0];
        const isStatus = revocationMessage.key.remoteJid === 'status@broadcast' || revocationMessage.broadcast === true || !!original.isStatus;
        const timeStr = new Date().toLocaleTimeString('en-PK', {
            timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true
        });

        let report;
        if (isStatus) {
            report = `🗑️ *DELETED STATUS*\n\n👤 *From:* @${senderName}\n\n🕒 *Time:* ${timeStr}\n\n`;
        } else {
            report = `╭━━━〔 ${toBold('ANTI-DELETE REPORT')} 〕━━━┈⊷\n` +
                `┃ 👤 ${toBold('Sender:')} @${senderName}\n` +
                `┃ 🗑️ ${toBold('Deleted By:')} @${deletedBy.split('@')[0]}\n` +
                `┃ 🕒 ${toBold('Time:')} ${timeStr}\n` +
                `┃ 📂 ${toBold('Type:')} ${original.mediaType || 'Text'}\n` +
                `╰━━━━━━━━━━━━━━━━━━┈⊷\n\n`;
        }

        if (original.content) {
            report += isStatus
                ? `📝 *Status Content:*\n${original.content}`
                : `📝 ${toBold('Message Content:')}\n${original.content}`;
        }

        // Media thi lekin save nahi hui to wajah saaf batao
        const mediaMissing = original.mediaType && !(original.mediaPath && fs.existsSync(original.mediaPath));
        if (mediaMissing) {
            report += `\n\n⚠️ *Media save nahi ho saki.*${original.mediaNote ? '\nWajah: ' + original.mediaNote : ''}`;
        }

        await sock.sendMessage(ownerNumber, { text: report, mentions: [deletedBy, sender] });
        console.log('[ANTIDELETE] report sent:', messageId, '| status:', isStatus, '| media:', original.mediaType || 'text', '| mediaSaved:', mediaMissing ? 'no' : (original.mediaType ? 'yes' : 'n/a'));

        if (original.mediaType && !mediaMissing) {
            const mediaOptions = {
                caption: isStatus
                    ? `🗑️ *Deleted Status From:* @${senderName}`
                    : `*Deleted ${original.mediaType}* from @${senderName}`,
                mentions: [sender]
            };
            if (original.mediaType === 'image') await sock.sendMessage(ownerNumber, { image: { url: original.mediaPath }, ...mediaOptions });
            else if (original.mediaType === 'sticker') await sock.sendMessage(ownerNumber, { sticker: { url: original.mediaPath }, ...mediaOptions });
            else if (original.mediaType === 'video') await sock.sendMessage(ownerNumber, { video: { url: original.mediaPath }, ...mediaOptions });
            else if (original.mediaType === 'audio') await sock.sendMessage(ownerNumber, { audio: { url: original.mediaPath }, mimetype: 'audio/mp4', ...mediaOptions });
        }
    } catch (err) { console.log('[ANTIDELETE] revocation error:', err.message); }
}

module.exports = handleAntideleteCommand;
module.exports.storeMessage = storeMessage;
module.exports.handleMessageRevocation = handleMessageRevocation;
module.exports.loadAntideleteConfig = loadAntideleteConfig;
