const { jidNormalizedUser } = require('@whiskeysockets/baileys');

// .info <number> — kisi bhi number ki jo maloomat WhatsApp khud deta
// hai wo ikatthi karke card ki surat mein bhejta hai: WhatsApp par hai
// ya nahi, DP, About, Business hai to us ki details.
async function infoCommand(sock, from, msg, q) {
    try {
        const ctx = msg.message?.extendedTextMessage?.contextInfo || {};

        // Target: mention/reply ho to wo banda, warna likha hua number
        let targetJid = ctx.mentionedJid?.[0] || ctx.participant || null;
        let digits = '';

        if (!targetJid) {
            digits = String(q || '').replace(/\D/g, '');
            if (!digits) {
                return await sock.sendMessage(from, {
                    text: '❌ Number likho ya kisi ko mention/reply karo.\n\nExample: *.info 03416647737*'
                }, { quoted: msg });
            }
            // Pakistani local number (0 se shuru) ko 92 wala bana do
            if (digits.startsWith('0')) digits = '92' + digits.slice(1);
            targetJid = digits + '@s.whatsapp.net';
        } else {
            digits = targetJid.split('@')[0];
        }

        await sock.sendMessage(from, { react: { text: '🔍', key: msg.key } }).catch(() => {});

        // 1) WhatsApp par hai ya nahi
        let exists = null;
        let realJid = targetJid;
        try {
            const res = await sock.onWhatsApp(targetJid);
            if (Array.isArray(res) && res.length) {
                exists = !!res[0].exists;
                if (res[0].jid) realJid = res[0].jid;
            }
        } catch (e) {}

        if (exists === false) {
            await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});
            return await sock.sendMessage(from, {
                text: `🕵️ *Number Info*\n\n📱 *Number:* +${digits}\n❌ Ye number WhatsApp par *nahi* hai.`
            }, { quoted: msg });
        }

        // 2) DP
        let picUrl = null;
        try { picUrl = await sock.profilePictureUrl(jidNormalizedUser(realJid), 'image'); } catch (e) {}

        // 3) About (status text)
        let about = null;
        let aboutDate = null;
        try {
            const st = await sock.fetchStatus(jidNormalizedUser(realJid));
            const entry = Array.isArray(st) ? st[0] : st;
            if (entry && entry.status) {
                about = typeof entry.status === 'string' ? entry.status : entry.status.status;
                const d = entry.setAt || entry.status?.setAt;
                if (d) aboutDate = new Date(d).toLocaleDateString('en-GB', { timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric' });
            }
        } catch (e) {}

        // 4) Business profile (agar business account ho)
        let biz = null;
        try {
            const bp = await sock.getBusinessProfile(jidNormalizedUser(realJid));
            if (bp && (bp.description || bp.email || bp.category || (bp.websites && bp.websites.length) || bp.address)) biz = bp;
        } catch (e) {}

        const lines = [
            '🕵️ *Number Info*',
            '',
            `📱 *Number:* +${digits}`,
            exists === true ? '✅ *WhatsApp:* Hai' : '❔ *WhatsApp:* Confirm nahi ho saka',
            `🏢 *Type:* ${biz ? 'Business Account' : 'Personal Account'}`
        ];
        if (about) lines.push(`📝 *About:* ${about}`);
        if (aboutDate) lines.push(`🗓️ *About lagaya:* ${aboutDate}`);
        if (biz) {
            if (biz.category) lines.push(`🗂️ *Category:* ${biz.category}`);
            if (biz.description) lines.push(`🧾 *Business:* ${biz.description}`);
            if (biz.email) lines.push(`✉️ *Email:* ${biz.email}`);
            if (biz.address) lines.push(`📍 *Address:* ${biz.address}`);
            if (biz.websites && biz.websites.length) lines.push(`🌐 *Website:* ${biz.websites.join(', ')}`);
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
