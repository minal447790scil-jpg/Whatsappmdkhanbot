// .anniversary — Chanda ke liye surprise anniversary banner
// Anniversary: 29 November (pehli anniversary 29 Nov 2026)
// Flow: reaction -> chhoti si animation -> text banner -> photo banner (image + caption)
const bannerBase64 = require('../lib/anniversaryBanner');

const FIRST_ANNIVERSARY_YEAR = 2026; // 29 Nov 2026 = 1st anniversary

function ordinal(n) {
    if (n % 100 >= 11 && n % 100 <= 13) return n + 'th';
    switch (n % 10) {
        case 1: return n + 'st';
        case 2: return n + 'nd';
        case 3: return n + 'rd';
        default: return n + 'th';
    }
}

function anniversaryCount() {
    // Pakistan time ke hisaab se gin-na hai
    const pk = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Karachi' }));
    let n = pk.getFullYear() - FIRST_ANNIVERSARY_YEAR + 1;
    // Agar is saal ka 29 November abhi nahi aaya, to pichli anniversary hi latest hai
    const beforeDate = pk.getMonth() < 10 || (pk.getMonth() === 10 && pk.getDate() < 29);
    if (beforeDate) n -= 1;
    return Math.max(1, n);
}

const wait = ms => new Promise(r => setTimeout(r, ms));

async function anniversaryCommand(sock, from, msg) {
    const ord = ordinal(anniversaryCount());

    await sock.sendMessage(from, { react: { text: '🎉', key: msg.key } }).catch(() => {});

    const { key } = await sock.sendMessage(from, { text: '🌙 *Ek khaas surprise tayyar ho raha hai...*' }, { quoted: msg });

    const frames = [
        '✨ *Surprise tayyar ho raha hai...* 💫',
        '🎊 *Bas ek lamha aur...* 🎉',
        '💖 *Ye sirf tumhare liye hai, Chanda!* 💖'
    ];
    for (const frame of frames) {
        await wait(450);
        await sock.sendMessage(from, { text: frame, edit: key }).catch(() => {});
    }
    await wait(450);

    const banner =
        `╭━━━〔 💖 𝗔𝗡𝗡𝗜𝗩𝗘𝗥𝗦𝗔𝗥𝗬 💖 〕━━━┈⊷\n` +
        `┃ 🌙 *CHANDA* 🌙\n` +
        `┃ 🎉 *Happy ${ord} Anniversary!*\n` +
        `┃ 📅 *29 November*\n` +
        `┃ 💫 *Ek aur saal, tumhare saath*\n` +
        `╰━━━━━━━━━━━━━━━━━━┈⊷`;
    await sock.sendMessage(from, { text: banner, edit: key }).catch(() => {});

    const caption =
        `💖 *Happy ${ord} Anniversary, Chanda!* 💖\n\n` +
        `🌙 Tum woh chaand ho jiski roshni se\n` +
        `meri har raat roshan hai ✨\n\n` +
        `📅 *29 November* — hamari kahani ka\n` +
        `sab se khoobsurat din 🎉\n\n` +
        `❤️ *Hamesha tumhara — Salman*`;

    try {
        const image = Buffer.from(bannerBase64, 'base64');
        await sock.sendMessage(from, { image, caption }, { quoted: msg });
    } catch (e) {
        await sock.sendMessage(from, { text: caption }, { quoted: msg }).catch(() => {});
    }
}

module.exports = anniversaryCommand;
