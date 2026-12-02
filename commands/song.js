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

        // Audio download. YouTube gates every Innertube client differently
        // (WEB returns formats with no URL at all; an IOS URL 403s when it is
        // fetched without the iOS app's User-Agent; TV_EMBEDDED often reports
        // the video unavailable), so try clients in order and, per client,
        // first the library's own downloader, then a direct fetch of the
        // deciphered URL with that client's User-Agent, until one attempt
        // returns real audio bytes.
        const CLIENT_UA = {
            ANDROID_VR: "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
            YTMUSIC_ANDROID: "com.google.android.youtube/21.03.36(Linux; U; Android 16; en_US; SM-S908E Build/TP1A.220624.014) gzip",
            IOS: "com.google.ios.youtube/20.11.6 (iPhone10,4; U; CPU iOS 16_7_7 like Mac OS X)",
            VISIONOS: "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
            ANDROID: "com.google.android.youtube/21.03.36(Linux; U; Android 16; en_US; SM-S908E Build/TP1A.220624.014) gzip",
            TV: "Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version",
            WEB_EMBEDDED: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            TV_EMBEDDED: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
        };
        let audioBuf = null;
        let mime = "audio/mp4";
        // ANDROID_VR and YTMUSIC_ANDROID go first: they are the clients that
        // currently still hand out playable audio without a PO token. IOS is
        // kept as a later fallback (it issues a URL, but its media fetch is
        // PO-gated and usually 403s from a server IP).
        for (const client of ["ANDROID_VR", "YTMUSIC_ANDROID", "IOS", "VISIONOS", "ANDROID", "TV", "WEB_EMBEDDED", "TV_EMBEDDED"]) {
            try {
                const info = await yt.getBasicInfo(video.video_id, { client });
                const formats = (info.streaming_data?.adaptive_formats || [])
                    .filter((f) => (f.mime_type || "").startsWith("audio/"))
                    .sort((a, b) => {
                        const am = (a.mime_type || "").startsWith("audio/mp4") ? 0 : 1;
                        const bm = (b.mime_type || "").startsWith("audio/mp4") ? 0 : 1;
                        return am - bm || (b.bitrate || 0) - (a.bitrate || 0);
                    });
                if (!formats.length) {
                    console.log("[SONG] client", client, ": no audio formats");
                    continue;
                }
                mime = (formats[0].mime_type || "audio/mp4").split(";")[0].trim();
                // 1) The library's own downloader (client-consistent request).
                try {
                    const stream = await info.download({ type: "audio", quality: "best", format: "mp4" });
                    const collect = (async () => {
                        const chunks = [];
                        for await (const chunk of stream) chunks.push(Buffer.from(chunk));
                        return Buffer.concat(chunks);
                    })();
                    const buf = await Promise.race([
                        collect,
                        new Promise((_, rej) => setTimeout(() => rej(new Error("library download timeout")), 90000))
                    ]);
                    if (buf.length > 10000) {
                        audioBuf = buf;
                        console.log("[SONG] audio via", client, "library download,", buf.length, "bytes");
                        break;
                    }
                    console.log("[SONG] client", client, ": library download too small:", buf.length);
                } catch (e) {
                    console.log("[SONG] client", client, "library download failed:", e.message);
                }
                // 2) Direct fetch of the deciphered URL with the client's UA.
                for (const f of formats.slice(0, 2)) {
                    try {
                        const url = await f.decipher(yt.session.player);
                        if (!url) continue;
                        const resp = await axios.get(url, {
                            responseType: "arraybuffer",
                            timeout: 180000,
                            headers: { "User-Agent": CLIENT_UA[client], Range: "bytes=0-" }
                        });
                        if (resp.data && resp.data.byteLength > 10000) {
                            audioBuf = Buffer.from(resp.data);
                            mime = (f.mime_type || "audio/mp4").split(";")[0].trim();
                            console.log("[SONG] audio via", client, "direct fetch,", audioBuf.length, "bytes");
                            break;
                        }
                    } catch (e) {
                        console.log("[SONG] client", client, "direct fetch failed:", e.response?.status || e.message);
                    }
                }
                if (audioBuf) break;
            } catch (e) {
                console.log("[SONG] client", client, "failed:", e.message);
            }
        }

        if (!audioBuf) {
            throw new Error("No audio URL found");
        }

        const ext = mime === "audio/webm" ? "webm" : mime === "audio/mpeg" ? "mp3" : "m4a";

        await sock.sendMessage(
            chatId,
            {
                audio: audioBuf,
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
