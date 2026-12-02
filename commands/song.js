// Song downloader — search + audio via youtubei.js (Innertube API).
// Replaced yt-search (page scrape broke with "Header overflow") and
// @pontalabs/ytdl (signature decryption broke: "No audio URL found")
// on 2026-12-02. No youtube.com scraping, no ffmpeg, no API key.
// Audio note: Innertube audio-only mp4 is m4a (audio/mp4), NOT mp3 —
// the bytes are sent as received, no conversion.

const { Innertube, YTNodes } = require("youtubei.js");
const axios = require("axios");

// One Innertube session reused across calls (creating it is the slow part).
let ytPromise = null;
function getYt() {
    if (!ytPromise)
        ytPromise = Innertube.create({ gl: "US", hl: "en" });
    return ytPromise;
}

function getText(message) {
    let msg = message?.message || message;
    if (!msg) return "";
    if (msg.ephemeralMessage?.message)
        msg = msg.ephemeralMessage.message;
    if (msg.viewOnceMessage?.message)
        msg = msg.viewOnceMessage.message;
    if (msg.viewOnceMessageV2?.message)
        msg = msg.viewOnceMessageV2.message;
    return (
        msg.conversation ||
        msg.extendedTextMessage?.text ||
        msg.imageMessage?.caption ||
        msg.videoMessage?.caption ||
        ""
    ).trim();
}

async function songCommand(sock, chatId, message) {
    try {
        const text = getText(message);
        const query = text.replace(/^\.song\s*/i, "").trim();

        if (!query) {
            return sock.sendMessage(
                chatId,
                {
                    text:
`🎵 *Song Downloader*

Usage:
.song song name

Example:
.song Humsafar`
                },
                { quoted: message }
            );
        }

        await sock.sendMessage(chatId, {
            react: { text: "🔎", key: message.key }
        });

        const yt = await getYt();

        // Innertube search — v18 Search has .results (not .videos, that was v1).
        const search = await yt.search(query);
        const videos = search.results
            .filterType(YTNodes.Video)
            .filter((v) => !v.is_live && !v.is_upcoming);

        if (!videos.length) {
            throw new Error("Song not found");
        }

        const video = videos[0];
        const title = video.title?.text || query;
        const thumb = video.best_thumbnail?.url;

        if (thumb) {
            await sock.sendMessage(
                chatId,
                {
                    image: { url: thumb },
                    caption:
`🎵 *${title}*

⏳ Downloading...`
                },
                { quoted: message }
            );
        }

        // Audio-only mp4 (m4a) stream URL, deciphered by the library.
        const format = await yt.getStreamingData(video.video_id, {
            type: "audio",
            quality: "best",
            format: "mp4"
        });

        const audioUrl = format?.url;
        if (!audioUrl) {
            throw new Error("No audio URL found");
        }

        const audio = await axios.get(audioUrl, {
            responseType: "arraybuffer",
            timeout: 180000
        });

        // mime_type looks like 'audio/mp4; codecs="mp4a.40.2"' — strip params.
        const mime = (format.mime_type || "audio/mp4").split(";")[0].trim();

        await sock.sendMessage(
            chatId,
            {
                audio: Buffer.from(audio.data),
                mimetype: mime,
                fileName: `${title}.m4a`,
                ptt: false,
                caption:
`🎵 *${title}*

✨ Downloaded by SALMAN KHAN`
            },
            { quoted: message }
        );

        await sock.sendMessage(chatId, {
            react: { text: "✅", key: message.key }
        });
    } catch (err) {
        console.log("SONG ERROR", err);
        await sock.sendMessage(
            chatId,
            {
                text:
`❌ *Song Download Failed*

${err.message}`
            },
            { quoted: message }
        );
    }
}

module.exports = songCommand;
