const { jidNormalizedUser } = require('@whiskeysockets/baileys');

// .info <number> — kisi bhi number ki jo maloomat asal mein nikal sakti
// hai wo saari ikatthi karke deta hai: WhatsApp hai ya nahi, DP, About
// (+ kab lagaya), Business details, aur bot ke saath common groups.
// (Naam/CNIC/address WhatsApp deta hi nahi — ye sirf wahi hai jo
// WhatsApp khud har kisi ko query par deta hai.)
const COUNTRY = {
    '92': 'Pakistan 🇵🇰', '91': 'India 🇮🇳', '971': 'UAE 🇦🇪', '966': 'Saudi Arabia 🇸🇦',
    '974': 'Qatar 🇶🇦', '965': 'Kuwait 🇰🇼', '968': 'Oman 🇴🇲', '973': 'Bahrain 🇧🇭',
    '44': 'UK 🇬🇧', '1': 'USA/Canada 🇺🇸', '86': 'China 🇨🇳', '90': 'Turkey 🇹🇷',
    '880': 'Bangladesh 🇧🇩', '93': 'Afghanistan 🇦🇫', '98': 'Iran 🇮🇷', '60': 'Malaysia 🇲🇾'
};

function countryOf(digits) {
    for (const len of [3, 2, 1]) {
        const code = digits.slice(0, len);
        if (COUNTRY[code]) return COUNTRY[code];
    }
    return null;
}

async function infoCommand(sock, from, msg, q) {
    try {
        const ctx = msg.message?.extendedTextMessage?.contextInfo || {};

        let targetJid = ctx.mentionedJid?.[0] || ctx.participant || null;
        let digits = '';

        if (!targetJid) {
            digits = String(q || '').replace(/\D/g, '');
            if (!digits) {
                return await sock.sendMessage(from, {
                    text: '❌ Number likho ya kisi ko mention/reply karo.\n\nExample: *.info 03416647737*'
                }, { quoted: msg });
            }
            if (digits.startsWith('0')) digits = '92' + digits.slice(1);
            targetJid = digits + '@s.whatsapp.net';
        } else {
            digits = targetJid.split('@')[0];
        }

        await sock.sendMessage(from, { react: { text: '🔍', key: msg.key } }).catch(() => {});

        const pnJid = jidNormalizedUser(targetJid);

        // LID bhi nikaal lo (kai queries LID par jawab deti hain)
        let lidJid = null;
        if (pnJid.endsWith('@s.whatsapp.net')) {
            try {
                const lid = await sock.signalRepository?.lidMapping?.getLIDForPN(pnJid);
                if (lid) lidJid = lid;
            } catch (e) {}
        }
        const jidForms = [pnJid, lidJid].filter(Boolean);

        // 1) WhatsApp par hai ya nahi
        let exists = null;
        try {
            const res = await sock.onWhatsApp(pnJid);
            if (Array.isArray(res) && res.length) exists = !!res[0].exists;
        } catch (e) {}

        if (exists === false) {
            await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});
            return await sock.sendMessage(from, {
                text: `🕵️ *Number Info*\n\n📱 *Number:* +${digits}\n❌ Ye number WhatsApp par *nahi* hai.`
            }, { quoted: msg });
        }

        // 2) DP — dono JID forms try karo
        let picUrl = null;
        for (const j of jidForms) {
            try { picUrl = await sock.profilePictureUrl(j, 'image'); if (picUrl) break; } catch (e) {}
        }

        // 3) About — PN par na mile to LID par try karo
        let about = null;
        let aboutDate = null;
        for (const j of jidForms) {
            if (about) break;
            try {
                const st = await sock.fetchStatus(j);
                const list = Array.isArray(st) ? st : (st?.list || []);
                for (const entry of list) {
                    const s = entry?.status;
                    if (s && typeof s.status === 'string' && s.status) {
                        about = s.status;
                        if (s.setAt) aboutDate = new Date(s.setAt).toLocaleDateString('en-GB', { timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric' });
                        break;
                    }
                }
            } catch (e) {}
        }

        // 4) Business profile
        let biz = null;
        try {
            const bp = await sock.getBusinessProfile(pnJid);
            if (bp && (bp.description || bp.email || bp.category || (bp.websites && bp.websites.length) || bp.address)) biz = bp;
        } catch (e) {}

        // 5) Common groups — jin groups mein bot bhi hai aur ye number bhi
        let commonGroups = [];
        try {
            const all = await sock.groupFetchAllParticipating();
            for (const g of Object.values(all || {})) {
                const hit = (g.participants || []).some(p => {
                    const pid = String(p.id || '');
                    const phone = String(p.phoneNumber || '');
                    return pid.split('@')[0] === digits || phone.split('@')[0] === digits ||
                        (lidJid && pid === lidJid) || pid === pnJid;
                });
                if (hit) commonGroups.push(g.subject || 'Group');
            }
        } catch (e) {}

        const country = countryOf(digits);
        const lines = [
            '🕵️ *Number Info*',
            '',
            `📱 *Number:* +${digits}`
        ];
        if (country) lines.push(`🌍 *Country:* ${country}`);
        lines.push(exists === true ? '✅ *WhatsApp:* Hai' : '❔ *WhatsApp:* Confirm nahi ho saka');
        lines.push(`🏢 *Type:* ${biz ? 'Business Account' : 'Personal Account'}`);
        if (about) lines.push(`📝 *About:* ${about}`);
        if (aboutDate) lines.push(`🗓️ *About lagaya:* ${aboutDate}`);
        if (biz) {
            if (biz.category) lines.push(`🗂️ *Category:* ${biz.category}`);
            if (biz.description) lines.push(`🧾 *Business:* ${biz.description}`);
            if (biz.email) lines.push(`✉️ *Email:* ${biz.email}`);
            if (biz.address) lines.push(`📍 *Address:* ${biz.address}`);
            if (biz.websites && biz.websites.length) lines.push(`🌐 *Website:* ${biz.websites.join(', ')}`);
        }
        if (commonGroups.length) {
            lines.push(`👥 *Common groups:* ${commonGroups.length} — ${commonGroups.slice(0, 5).join(', ')}${commonGroups.length > 5 ? '…' : ''}`);
        }
        lines.push('', '> DOWNLOADED BY SALMAN');

        const text = lines.join('\n');

        if (picUrl) {
            await sock.sendMessage(from, { image: { url: picUrl }, caption: text }, { quoted: msg });
        } else {
            await sock.sendMessage(from, { text }, { quoted: msg });
        }

        await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});
    } catch (err) {
        console.error('Info command error:', err);
        await sock.sendMessage(from, { text: `❌ Error: ${err.message}` }, { quoted: msg }).catch(() => {});
    }
}

module.exports = infoCommand;
