const fs = require('fs');
const path = require('path');

// Welcome settings volume (sessions) par — redeploy par reset nahi hotay.
// File bot ke kisi purane version mein gum ho gayi thi; ye isi liye dobara
// likhi gayi hai ke index.js ke dono call sites (command + join event)
// pehle se is ki umeed karte thay.
const PERSIST_DIR = path.join(__dirname, '../sessions', 'welcome');
const CONFIG_PATH = path.join(PERSIST_DIR, 'welcome.json');

function loadConfig() {
    try {
        if (!fs.existsSync(CONFIG_PATH)) return { groups: {} };
        const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
        if (!cfg.groups) cfg.groups = {};
        return cfg;
    } catch (e) {
        return { groups: {} };
    }
}

function saveConfig(cfg) {
    try {
        if (!fs.existsSync(PERSIST_DIR)) fs.mkdirSync(PERSIST_DIR, { recursive: true });
        fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2));
    } catch (e) {}
}

async function welcomeCommand(sock, from, msg, isAdmin, botData, saveBotData, args) {
    if (!from.endsWith('@g.us')) {
        return await sock.sendMessage(from, { text: '❌ This command can only be used in groups.' }, { quoted: msg });
    }
    if (!isAdmin) {
        return await sock.sendMessage(from, { text: '❌ Only group admins can change welcome settings.' }, { quoted: msg });
    }

    const sub = (args && args[0] ? String(args[0]) : '').toLowerCase();
    const config = loadConfig();

    if (sub === 'on') {
        config.groups[from] = true;
        saveConfig(config);
        return await sock.sendMessage(from, { text: '✅ *Welcome messages ON* for this group.' }, { quoted: msg });
    }
    if (sub === 'off') {
        delete config.groups[from];
        saveConfig(config);
        return await sock.sendMessage(from, { text: '❌ *Welcome messages OFF* for this group.' }, { quoted: msg });
    }

    const state = config.groups[from] ? 'ON ✅' : 'OFF ❌';
    return await sock.sendMessage(from, {
        text: `👋 *Welcome Settings*\n\nStatus: ${state}\n\n• .welcome on — enable\n• .welcome off — disable`
    }, { quoted: msg });
}

// Naya member join ho to (sirf un groups mein jahan .welcome on hai)
welcomeCommand.handleJoinEvent = async (sock, groupId, participants) => {
    try {
        const config = loadConfig();
        if (!config.groups[groupId]) return;

        let groupName = 'this group';
        try {
            const meta = await sock.groupMetadata(groupId);
            if (meta && meta.subject) groupName = meta.subject;
        } catch (e) {}

        for (const p of participants || []) {
            const jid = typeof p === 'string' ? p : (p && (p.id || p.jid)) || '';
            if (!jid) continue;
            const user = jid.split('@')[0];
            await sock.sendMessage(groupId, {
                text: `👋 *Welcome* @${user}!\n\n🎉 Welcome to *${groupName}*`,
                mentions: [jid]
            }).catch(() => {});
        }
    } catch (e) {}
};

module.exports = welcomeCommand;
