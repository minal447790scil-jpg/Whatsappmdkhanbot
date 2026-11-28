// .anniversary — Chanda ke liye surprise anniversary celebration
// Anniversary: 29 November (pehli anniversary 29 Nov 2026)
// Flow: reaction -> mazaydaar shuruaat (tease + drumroll + Love Meter + reveal + confetti)
//       -> pehle saal ke lamhe (numbers) -> text banner (Pehla Saal)
//       -> photo banner -> party banner -> anniversary video -> cake banner -> Certificate of Love
// Party/cake/certificate aur lamhon wali ginti pehli anniversary ki khaas edition hain.
const images = require('../lib/anniversaryBanner');
const videoBase64 = require('../lib/anniversaryVideo');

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
    const n = anniversaryCount();
    const ord = ordinal(n);
    const isFirst = n === 1;

    await sock.sendMessage(from, { react: { text: '❤️', key: msg.key } }).catch(() => {});

    const { key } = await sock.sendMessage(from, { text: '🚨 *Ruko ruko ruko...* aaj ka din koi aam din NAHI hai! 😍' }, { quoted: msg });
    const edit = async text => { await sock.sendMessage(from, { text, edit: key }).catch(() => {}); };

    // Mazaydaar shuruaat: tease -> drumroll -> Love Meter -> reveal -> confetti
    await wait(600);
    await edit('👀 *Koi hai... jo aaj bohat, bohat khaas hai...*');
    await wait(600);
    await edit('🥁 *Drumroll please...* 🥁🥁🥁');
    const meter = [
        '💘 *Love Meter:* [██░░░░░░░░] 20%',
        '💘 *Love Meter:* [█████░░░░░] 50%',
        '💘 *Love Meter:* [████████░░] 80%',
        '💘 *Love Meter:* [██████████] 100% — FULL! ❤️‍🔥'
    ];
    for (const m of meter) {
        await wait(450);
        await edit(m);
    }
    await wait(600);
    await edit(`🎉 *Kyunki aaj hai...* 💖 *CHANDA ki ${ord} ANNIVERSARY!* 💖 🎉`);
    await wait(500);
    await edit('🎊🎉🎊🎉🎊🎉🎊');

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
        `┃ 💫 *${isFirst ? 'Pehla Saal' : 'Ek aur saal'}, tumhare saath*\n` +
        `╰━━━━━━━━━━━━━━━━━━┈⊷`;
    await edit(banner);

    // Photo banner (golden poster)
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

    // Pehli anniversary ke extra banners: party + cake
    if (isFirst) {
        try {
            const party = Buffer.from(images.party, 'base64');
            await sock.sendMessage(from, {
                image: party,
                caption: '🎉 *Party to banti hai!* 🎈\nPehla saal, pehli party — sirf Chanda ke naam! 🥳'
            }, { quoted: msg });
        } catch (e) { /* banner fail ho to aage barho */ }

        // Anniversary video — party poster ki animated film
        try {
            const video = Buffer.from(videoBase64, 'base64');
            await sock.sendMessage(from, {
                video,
                caption: '🎬 *Aur ab... Chanda ke liye ek chhoti si film!* 🍿💖\nGirti confetti, jhoomte balloons — bilkul hamari kahani ki tarah rang-birangi ✨'
            }, { quoted: msg });
        } catch (e) { /* video fail ho to aage barho */ }

        try {
            const cake = Buffer.from(images.cake, 'base64');
            await sock.sendMessage(from, {
                image: cake,
                caption: '🎂 *One Year Of Us* 💖\nPehli candle bujhao aur ek wish mango, Chanda — meri har wish tumse shuru hoti hai ✨'
            }, { quoted: msg });
        } catch (e) { /* banner fail ho to aage barho */ }

        // Certificate of Love — aakhir mein, sab se khaas
        try {
            const cert = Buffer.from(images.certificate, 'base64');
            await sock.sendMessage(from, {
                image: cert,
                caption: '🏆 *Official Certificate of Love* 💖\nPehla saal mukammal — ye certificate sirf tumhare naam, Chanda! 🌹'
            }, { quoted: msg });
        } catch (e) { /* certificate fail ho to aage barho */ }
    }
}

module.exports = anniversaryCommand;
