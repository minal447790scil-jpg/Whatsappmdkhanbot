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

        // Audio stream URL. The default WEB client now returns formats with
        // no URL at all ("No valid URL to decipher"), so ask Innertube as a
        // mobile/TV client instead — those still carry decipherable audio
        // URLs. Try clients in order; prefer mp4 (m4a) audio, then any audio.
        let audioUrl = null;
        let mime = "audio/mp4";
        for (const client of ["ANDROID", "TV_EMBEDDED", "IOS"]) {
            try {
                const info = await yt.getBasicInfo(video.video_id, { client });
                const formats = (info.streaming_data?.adaptive_formats || [])
                    .filter((f) => (f.mime_type || "").startsWith("audio/"))
                    .sort((a, b) => {
                        const am = (a.mime_type || "").startsWith("audio/mp4") ? 0 : 1;
                        const bm = (b.mime_type || "").startsWith("audio/mp4") ? 0 : 1;
                        return am - bm || (b.bitrate || 0) - (a.bitrate || 0);
                    });
                for (const f of formats) {
                    try {
                        const url = await f.decipher(yt.session.player);
                        if (url) {
                            audioUrl = url;
                            // mime_type looks like 'audio/mp4; codecs="..."'.
                            mime = (f.mime_type || "audio/mp4").split(";")[0].trim();
                            break;
                        }
                    } catch (_) { /* try the next format */ }
                }
                if (audioUrl) {
                    console.log("[SONG] audio via client:", client, mime);
                    break;
                }
                console.log("[SONG] client", client, ": no usable audio URL");
            } catch (e) {
                console.log("[SONG] client", client, "failed:", e.message);
            }
        }

        if (!audioUrl) {
            throw new Error("No audio URL found");
        }

        const audio = await axios.get(audioUrl, {
            responseType: "arraybuffer",
            timeout: 180000
        });

        const ext = mime === "audio/webm" ? "webm" : mime === "audio/mpeg" ? "mp3" : "m4a";

        await sock.sendMessage(
            chatId,
            {
                audio: Buffer.from(audio.data),
                mimetype: mime,
                fileName: `${title}.${ext}`,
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
