// .anniversary — Chanda ke liye surprise anniversary celebration
// Anniversary: 29 November (pehli anniversary 29 Nov 2026)
// Flow: reaction -> countdown -> pehle saal ke lamhe (numbers) -> text banner
//       -> photo banner -> Certificate of Love (sirf pehli anniversary par)
//       -> voice wish (Edge TTS, mardana awaaz) -> closing line
// Voice wish fail ho jaye to khamoshi se skip — baqi celebration nahi rukta.
const images = require('../lib/anniversaryBanner');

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

const URDU_ORDINALS = { 1: 'پہلی', 2: 'دوسری', 3: 'تیسری', 4: 'چوتھی', 5: 'پانچویں' };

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

// --- Voice wish: Microsoft Edge neural TTS (ur-PK-AsadNeural, mardana awaaz) ---
// Lazy require + har step guarded: fail ho to null, celebration aage barhta hai.
async function makeVoiceWish(n) {
    try {
        const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');
        const urduOrd = URDU_ORDINALS[n] || '';
        const text = `السلام علیکم چاندہ۔ ہماری ${urduOrd} سالگرہ بہت بہت مبارک ہو۔ ` +
            `تم میری زندگی کی سب سے خوبصورت دعا ہو۔ ` +
            `اللہ کرے ہمارا ساتھ ہمیشہ اسی طرح پیار اور خوشیوں سے بھرا رہے۔ ` +
            `تمہارا، سلمان۔`;
        const tts = new MsEdgeTTS();
        try {
            await tts.setMetadata('ur-PK-AsadNeural', OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
            const { audioStream } = tts.toStream(text);
            const chunks = [];
            await Promise.race([
                new Promise((resolve, reject) => {
                    audioStream.on('data', c => chunks.push(c));
                    audioStream.on('end', resolve);
                    audioStream.on('error', reject);
                }),
                new Promise((_, reject) => setTimeout(() => reject(new Error('Edge TTS timeout')), 30000))
            ]);
            const buf = Buffer.concat(chunks);
            return buf.length ? buf : null;
        } finally {
            try { tts.close(); } catch (_) {}
        }
    } catch (e) {
        console.log('[ANNIV] voice wish skipped:', e.message);
        return null;
    }
}

async function anniversaryCommand(sock, from, msg) {
    const n = anniversaryCount();
    const ord = ordinal(n);
    const isFirst = n === 1;

    await sock.sendMessage(from, { react: { text: '🎉', key: msg.key } }).catch(() => {});

    const { key } = await sock.sendMessage(from, { text: '🌙 *Chanda ke liye ek khaas surprise...*' }, { quoted: msg });
    const edit = async text => { await sock.sendMessage(from, { text, edit: key }).catch(() => {}); };

    // Countdown
    for (const c of ['3️⃣', '2️⃣', '1️⃣']) {
        await wait(500);
        await edit(`🎁 *Surprise khulne wala hai...* ${c}`);
    }

    // Pehle saal ke lamhe — sirf pehli anniversary ki khaas peshkash
    if (isFirst) {
        const moments = [
            '💖 *Pehla Saal — lamhon mein gina jaye to...*',
            '🌙 *12 Mahine*',
            '📅 *52 Hafte*',
            '☀️ *365 Din*',
            '⏰ *8,760 Ghante*',
            '💫 *525,600 Lamhe — aur har lamha tumhare saath khoobsurat tha* ❤️'
        ];
        for (const m of moments) {
            await wait(550);
            await edit(m);
        }
    }

    await wait(500);
    const banner =
        `╭━━━〔 💖 𝗔𝗡𝗡𝗜𝗩𝗘𝗥𝗦𝗔𝗥𝗬 💖 〕━━━┈⊷\n` +
        `┃ 🌙 *CHANDA* 🌙\n` +
        `┃ 🎉 *Happy ${ord} Anniversary!*\n` +
        `┃ 📅 *29 November*\n` +
        `┃ 💫 *Ek aur saal, tumhare saath*\n` +
        `╰━━━━━━━━━━━━━━━━━━┈⊷`;
    await edit(banner);

    // Photo banner
    const caption =
        `💖 *Happy ${ord} Anniversary, Chanda!* 💖\n\n` +
        `🌙 Tum woh chaand ho jiski roshni se\n` +
        `meri har raat roshan hai ✨\n\n` +
        `📅 *29 November* — hamari kahani ka\n` +
        `sab se khoobsurat din 🎉\n\n` +
        `❤️ *Hamesha tumhara — Salman*`;
    try {
        const image = Buffer.from(images.banner, 'base64');
        await sock.sendMessage(from, { image, caption }, { quoted: msg });
    } catch (e) {
        await sock.sendMessage(from, { text: caption }, { quoted: msg }).catch(() => {});
    }

    // Certificate of Love — pehli anniversary ki khaas edition
    if (isFirst) {
        try {
            const cert = Buffer.from(images.certificate, 'base64');
            await sock.sendMessage(from, {
                image: cert,
                caption: '🏆 *Official Certificate of Love* 💖\nPehla saal mukammal — ye certificate sirf tumhare naam, Chanda! 🌹'
            }, { quoted: msg });
        } catch (e) { /* certificate fail ho to aage barho */ }
    }

    // Voice wish — bot khud bol kar wish karega
    const voice = await makeVoiceWish(n);
    if (voice) {
        await sock.sendMessage(from, { audio: voice, ptt: true, mimetype: 'audio/mpeg' }, { quoted: msg }).catch(() => {});
    }

    await sock.sendMessage(from, { text: '💌 *Ye to sirf shuruaat hai, Chanda... aage har saal is se bara surprise milega* ✨' }, { quoted: msg }).catch(() => {});
}

module.exports = anniversaryCommand;
