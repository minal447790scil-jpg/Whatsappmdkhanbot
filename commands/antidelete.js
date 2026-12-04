const fs = require('fs');
const path = require('path');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const { writeFile } = require('fs/promises');

const messageStore = new Map();
const recentRevokes = new Map();
const MAX_STORE_SIZE = 1000; // Limit in-memory messages to prevent crashes
// Persistence ab volume par hai (Railway par sirf /app/sessions
// mehfooz rehta hai). Pehle ye data/ aur tmp/ mein tha jo har
// redeploy/restart par ur jata tha — delete-shuda status ka
// record hi gayab ho jata tha, is liye inbox mein kuch nahi
// aata tha. Purani jagah se ek dafa import kar lo.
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

const toBold = (text) => {
    const boldChars = {
        'a': '𝗮', 'b': '𝗯', 'c': '𝗰', 'd': '𝗱', 'e': '𝗲', 'f': '𝗳', 'g': '𝗴', 'h': '𝗵', 'i': '𝗶', 'j': '𝗷', 'k': '𝗸', 'l': '𝗹', 'm': '𝗺', 'n': '𝗻', 'o': '𝗼', 'p': '𝗽', 'q': '𝗾', 'r': '𝗿', 's': '𝘀', 't': '𝘁', 'u': '𝘂', 'v': '𝘃', 'w': '𝘄', 'x': '𝘅', 'y': '𝘆', 'z': '𝘇',
        'A': '𝗔', 'B': '𝗕', 'C': '𝗖', 'D': '𝗗', 'E': '𝗘', 'F': '𝗙', 'G': '𝗚', 'H': '𝗛', 'I': '𝗜', 'J': '𝗝', 'K': '𝗞', 'L': '𝗟', 'M': '𝗠', 'N': '𝗡', 'O': '𝗢', 'P': '𝗣', 'Q': '𝗤', 'R': '𝗥', 'S': '𝘀', 't': '𝘁', 'u': '𝘂', 'v': '𝘃', 'w': '𝘄', 'x': '𝘅', 'y': '𝘆', 'z': '𝘇',
        '0': '𝟬', '1': '𝟭', '2': '𝟮', '3': '𝟯', '4': '𝟰', '5': '𝟱', '6': '𝟲', '7': '𝟳', '8': '𝟴', '9': '𝟵'
    };
    return text.split('').map(c => boldChars[c] || c).join('');
};

// Ensure tmp dir exists
if (!fs.existsSync(TEMP_MEDIA_DIR)) {
    fs.mkdirSync(TEMP_MEDIA_DIR, { recursive: true });
}

// Function to get folder size in MB
const getFolderSizeInMB = (folderPath) => {
    try {
        const files = fs.readdirSync(folderPath);
        let totalSize = 0;
        for (const file of files) {
            const filePath = path.join(folderPath, file);
            if (fs.statSync(filePath).isFile()) {
                totalSize += fs.statSync(filePath).size;
            }
        }
        return totalSize / (1024 * 1024);
    } catch (err) {
        return 0;
    }
};

// Function to clean temp folder if size exceeds 100MB
const cleanTempFolderIfLarge = () => {
    try {
        if (getFolderSizeInMB(TEMP_MEDIA_DIR) > 500) {
            const files = fs.readdirSync(TEMP_MEDIA_DIR);
            for (const file of files) {
                fs.unlinkSync(path.join(TEMP_MEDIA_DIR, file));
            }
        }
    } catch (err) {}
};

setInterval(cleanTempFolderIfLarge, 60 * 1000);
setInterval(cleanupMessages, 60 * 60 * 1000);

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
        return JSON.parse(fs.readFileSync(MESSAGE_DB_PATH, "utf8"));
    } catch (err) {
        console.error("Load Messages Error:", err);
        return {};
    }
}

function saveMessages(data) {
    try {
        fs.writeFileSync(MESSAGE_DB_PATH, JSON.stringify(data, null, 2));
    } catch (err) {
        console.error("Save Messages Error:", err);
    }
}

function cleanupMessages() {
    const db = loadMessages();
    const now = Date.now();
    let changed = false;

    for (const id in db) {
        if (now - db[id].timestamp > 30 * 24 * 60 * 60 * 1000) {

            if (db[id].mediaPath && fs.existsSync(db[id].mediaPath)) {
                try {
                    fs.unlinkSync(db[id].mediaPath);
                } catch {}
            }

            delete db[id];
            changed = true;
        }
    }

    if (changed) saveMessages(db);
}   // 👈 Yeh closing bracket missing hai


async function handleAntideleteCommand(sock, chatId, message, isAdmin, botData, saveBotData, userId, args) {
    const config = loadAntideleteConfig();
    const match = args[0]?.toLowerCase();

    if (!match) {
        return sock.sendMessage(chatId, {
            text: `╭━━━〔 ${toBold("ANTI-DELETE SETUP")} 〕━━━┈⊷\n` +
                   `┃ ⋄ ${toBold("Status:")} ${config.enabled ? '✅ Enabled' : '❌ Disabled'}\n` +
                   `┃\n` +
                   `┃ ⋄ ${toBold(".antidelete on")} - Enable\n` +
                   `┃ ⋄ ${toBold(".antidelete off")} - Disable\n` +
                   `╰━━━━━━━━━━━━━━━━━━┈⊷`
        }, {quoted: message});
    }

    if (match === 'on') {
        config.enabled = true;
    } else if (match === 'off') {
        config.enabled = false;
    } else {
        return sock.sendMessage(chatId, { text: '*Invalid command. Use .antidelete to see usage.*' }, {quoted:message});
    }

    saveAntideleteConfig(config);
    return sock.sendMessage(chatId, { text: `*Antidelete ${match === 'on' ? 'enabled' : 'disabled'}*` }, {quoted:message});
}

// Jis media node ke paas mediaKey hi nahi, us ka download
// kabhi kamyab nahi ho sakta — WhatsApp view-once ko linked
// devices par aksar baghair mediaKey ke bhejta hai. Aisi copy
// par download ki koshish sirf error spam karti hai, is liye
// khamoshi se skip karo (null wapas). Aam media ke paas key
// hoti hai — wo bilkul waisa hi download hoga jaisa pehle tha.
// mediaKey har mumkin surat mein asal 32-byte Buffer banao.
// rc14 mein key kabhi base64 STRING ya {data:"base64..."} ki
// surat mein bhi aati hai — purana code use ghalat bytes bana
// kar deta tha, jis se AES "bad decrypt" error aata tha aur
// status ki media save hi nahi hoti thi (logs 2026-12-03).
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

// FIX (rc14 audit): pehle sirf key check hoti thi — keyed
// lekin pathless node (na url, na directPath) par
// downloadContentFromMessage "No valid media URL or
// directPath present in message" phenkta tha aur wo error
// spam banta tha. Ab download tab hi try hoga jab node
// mukammal ho: key + location dono. Aur key ko Buffer bana
// kar bhejo taake rc14 ka getMediaKeys plain-object key par
// fail na ho.
function isDownloadable(node) {
    return hasMediaKey(node) && !!(node.url || node.directPath || node.thumbnailDirectPath);
}

async function downloadIfKeyed(node, type) {
    if (!isDownloadable(node)) return null;
    const fixed = { ...node, mediaKey: keyToBuffer(node.mediaKey) };
    const stream = await downloadContentFromMessage(fixed, type);
    let buffer = Buffer.from([]);
    for await (const chunk of stream) buffer = Buffer.concat([buffer, chunk]);
    return buffer;
}

async function storeMessage(message) {
    try {
        const config = loadAntideleteConfig();
        if (!config.enabled || !message.key?.id) return;

        const messageId = message.key.id;
        let content = '';
        let mediaType = '';
        let mediaPath = '';
        const sender = message.key.participant || message.key.remoteJid;

        const msg = message.message?.ephemeralMessage?.message || 
                    message.message?.viewOnceMessage?.message || 
                    message.message?.viewOnceMessageV2?.message || 
                    message.message?.viewOnceMessageV2Extension?.message || 
                    message.message;

        if (!msg) return;

        if (msg.conversation) {
            content = msg.conversation;
        } else if (msg.extendedTextMessage?.text) {
            content = msg.extendedTextMessage.text;
        } else if (msg.imageMessage) {
            mediaType = 'image';
            content = msg.imageMessage.caption || '';
            try {
                const buffer = await downloadIfKeyed(msg.imageMessage, 'image');
                if (buffer) {
                    mediaPath = path.join(TEMP_MEDIA_DIR, `${messageId}.jpg`);
                    await writeFile(mediaPath, buffer);
                }
            } catch (e) { console.error('Antidelete download error:', e); }
        } else if (msg.stickerMessage) {
            mediaType = 'sticker';
            try {
                const buffer = await downloadIfKeyed(msg.stickerMessage, 'sticker');
                if (buffer) {
                    mediaPath = path.join(TEMP_MEDIA_DIR, `${messageId}.webp`);
                    await writeFile(mediaPath, buffer);
                }
            } catch (e) { console.error('Antidelete download error:', e); }
        } else if (msg.videoMessage) {
            mediaType = 'video';
            content = msg.videoMessage.caption || '';
            try {
                const buffer = await downloadIfKeyed(msg.videoMessage, 'video');
                if (buffer) {
                    mediaPath = path.join(TEMP_MEDIA_DIR, `${messageId}.mp4`);
                    await writeFile(mediaPath, buffer);
                }
            } catch (e) { console.error('Antidelete download error:', e); }
        } else if (msg.audioMessage) {
            mediaType = 'audio';
            try {
                const buffer = await downloadIfKeyed(msg.audioMessage, 'audio');
                if (buffer) {
                    mediaPath = path.join(TEMP_MEDIA_DIR, `${messageId}.mp3`);
                    await writeFile(mediaPath, buffer);
                }
            } catch (e) { console.error('Antidelete download error:', e); }
        }

        // Prune old messages if store is too large
        if (messageStore.size >= MAX_STORE_SIZE) {
            const firstKey = messageStore.keys().next().value;
            messageStore.delete(firstKey);
        }
const db = loadMessages();

db[messageId] = {
    content,
    mediaType,
    mediaPath,
    sender,
    isStatus: message.key.remoteJid === 'status@broadcast' || message.broadcast === true || (!!message.key.participant && !message.key.remoteJid.endsWith('@g.us') && !message.key.remoteJid.endsWith('@newsletter') && !message.key.remoteJid.endsWith('@broadcast')),
    group: message.key.remoteJid.endsWith('@g.us')
        ? message.key.remoteJid
        : null,
    timestamp: Date.now()
};

saveMessages(db);


        messageStore.set(messageId, {
            content,
            mediaType,
            mediaPath,
            sender,
            group: message.key.remoteJid.endsWith('@g.us') ? message.key.remoteJid : null,
            timestamp: new Date().toISOString()
        });

        if (message.key.remoteJid === 'status@broadcast' || message.broadcast === true || (!!message.key.participant && !message.key.remoteJid.endsWith('@g.us') && !message.key.remoteJid.endsWith('@newsletter') && !message.key.remoteJid.endsWith('@broadcast'))) {
            console.log('[ANTIDELETE] status stored:', messageId, '| jid:', message.key.remoteJid, '| media:', mediaType || 'text', '| mediaSaved:', mediaPath ? 'yes' : 'no');
        }
    } catch (err) {}
}

async function handleMessageRevocation(sock, revocationMessage) {
    try {
        const config = loadAntideleteConfig();
        if (!config.enabled) return;

        const messageId = revocationMessage.message.protocolMessage.key.id;
        console.log('[ANTIDELETE] revoke seen:', messageId, '| jid:', revocationMessage.key.remoteJid);
        // Ek hi delete kabhi kabhi do raaston se aa jata hai
        // (batch loop + main handler) — report do dafa na jaye.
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
        if (!original) { console.log('[ANTIDELETE] revoked message not in store:', messageId, revocationMessage.key.remoteJid); return; }

        const sender = original.sender;
        const senderName = sender.split('@')[0];
        
        const isStatus = revocationMessage.key.remoteJid === 'status@broadcast' || revocationMessage.broadcast === true || !!original.isStatus;
        
        let report;

if (isStatus) {
    report =
`🗑️ *DELETED STATUS*

👤 *From:* @${senderName}

🕒 *Time:* ${new Date().toLocaleTimeString("en-PK", {
    timeZone: "Asia/Karachi",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true
})}

`;
} else {
    report = `╭━━━〔 ${toBold("ANTI-DELETE REPORT")} 〕━━━┈⊷
┃ 👤 ${toBold("Sender:")} @${senderName}
┃ 🗑️ ${toBold("Deleted By:")} @${deletedBy.split('@')[0]}
┃ 🕒 ${toBold("Time:")} ${new Date().toLocaleTimeString("en-PK", {
    timeZone: "Asia/Karachi",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true
})}
┃ 📂 ${toBold("Type:")} ${original.mediaType || 'Text'}
╰━━━━━━━━━━━━━━━━━━┈⊷

`;
}

         if (original.content) {
    report += isStatus
        ? `📝 *Status Content:*\n${original.content}`
        : `📝 ${toBold("Message Content:")}\n${original.content}`;
}

        await sock.sendMessage(ownerNumber, { text: report, mentions: [deletedBy, sender] });
        console.log('[ANTIDELETE] report sent:', messageId, '| status:', isStatus, '| media:', original.mediaType || 'text', '| mediaSaved:', original.mediaPath ? 'yes' : 'no');

        if (original.mediaType && fs.existsSync(original.mediaPath)) {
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
     //   delete db[messageId];
//saveMessages(db);
    } catch (err) { console.log('[ANTIDELETE] revocation error:', err.message); }
}

module.exports = handleAntideleteCommand;
module.exports.storeMessage = storeMessage;
module.exports.handleMessageRevocation = handleMessageRevocation;
module.exports.loadAntideleteConfig = loadAntideleteConfig;
