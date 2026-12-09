// Video downloader (2026-12-09 rebuild).
// The old @raihan07/vidly backend is dead ("Failed to fetch video
// metadata: No video data found") — the same YouTube gating that
// broke .song. This version uses the bot's own Innertube stack
// (youtubei.js, the one .song already proves on this server):
// several clients are raced, muxed MP4 is preferred, adaptive
// video+audio is merged with ffmpeg when that is all YouTube
// offers, and Piped instances are the last resort. Long videos
// (movies) are supported: the file is downloaded to disk, and
// anything too big for a WhatsApp video goes out as a document
// so the FULL video still arrives.

const { Innertube } = require("youtubei.js");
const yts = require("yt-search");
const axios = require("axios");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const { pipeline } = require("stream/promises");
const { Readable } = require("stream");

// One Innertube session reused across calls (same pattern as .song).
let ytPromise = null;
function getYt(fresh = false) {
    if (!ytPromise || fresh)
        ytPromise = Innertube.create({ gl: "US", hl: "en" });
    return ytPromise;
}

const CLIENT_UA = {
    VISIONOS: "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
    ANDROID_VR: "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
    IOS: "com.google.ios.youtube/20.11.6 (iPhone10,4; U; CPU iOS 16_7_7 like Mac OS X)",
    YTMUSIC_ANDROID: "com.google.android.youtube/21.03.36(Linux; U; Android 16; en_US; SM-S908E Build/TP1A.220624.014) gzip"
};

const PIPED_INSTANCES = [
    "https://pipedapi.kavin.rocks",
    "https://pipedapi.adminforge.de",
    "https://api.piped.projectsegfau.lt",
    "https://pipedapi.leptons.xyz",
    "https://piped-api.privacy.com.de"
];

function getText(message) {
    const msg = message?.message || {};
    return (
        msg.conversation ||
        msg.extendedTextMessage?.text ||
        msg.imageMessage?.caption ||
        msg.videoMessage?.caption ||
        ""
    ).trim();
}

function tmpFile(tag, ext) {
    return path.join(
        os.tmpdir(),
        "vid-" + tag + "-" + Date.now() + "-" + Math.floor(Math.random() * 1e6) + ext
    );
}

function fileSize(f) {
    try {
        return fs.statSync(f).size;
    } catch (e) {
        return 0;
    }
}

function cleanup(...files) {
    for (const f of files) {
        if (f) fs.unlink(f, () => {});
    }
}

// Pipe a web/Node stream to disk with an overall time guard.
async function streamToFile(stream, file, timeoutMs = 12 * 60 * 1000) {
    const nodeStream = stream && typeof stream.pipe === "function"
        ? stream
        : Readable.fromWeb(stream);
    await Promise.race([
        pipeline(nodeStream, fs.createWriteStream(file)),
        new Promise((_, rej) =>
            setTimeout(() => rej(new Error("download timeout")), timeoutMs)
        )
    ]);
    return fileSize(file);
}

async function urlToFile(url, ua, file) {
    const headers = { "User-Agent": ua || "Mozilla/5.0" };
    // Chunked parallel download: YouTube throttles a single
    // connection from a server IP, so the file is fetched in 4
    // ranged parts at once and joined. Any problem and it falls
    // back to one plain stream.
    try {
        const probe = await axios.get(url, {
            responseType: "stream",
            timeout: 30000,
            headers: { ...headers, Range: "bytes=0-0" }
        });
        const total = parseInt(
            String(probe.headers["content-range"] || "").split("/")[1] || "0",
            10
        );
        probe.data.destroy();
        if (total > 4 * 1024 * 1024) {
            const PARTS = 4;
            const chunk = Math.ceil(total / PARTS);
            const parts = [];
            await Promise.all(
                Array.from({ length: PARTS }, async (_, i) => {
                    const start = i * chunk;
                    const end = Math.min(total - 1, start + chunk - 1);
                    const partFile = file + ".part" + i;
                    parts[i] = partFile;
                    const resp = await axios.get(url, {
                        responseType: "stream",
                        timeout: 12 * 60 * 1000,
                        headers: { ...headers, Range: `bytes=${start}-${end}` }
                    });
                    await pipeline(resp.data, fs.createWriteStream(partFile));
                })
            );
            await new Promise((resolve, reject) => {
                const out = fs.createWriteStream(file);
                let idx = 0;
                const next = () => {
                    if (idx >= parts.length) {
                        out.end();
                        resolve();
                        return;
                    }
                    const rs = fs.createReadStream(parts[idx++]);
                    rs.on("error", reject);
                    rs.on("end", next);
                    rs.pipe(out, { end: false });
                };
                out.on("error", reject);
                next();
            });
            cleanup(...parts);
            const size = fileSize(file);
            if (size === total) return size;
            console.log("[VIDEO] chunked size mismatch, refetching plain");
        }
    } catch (e) {
        console.log("[VIDEO] chunked download failed, falling back:", e.message);
    }
    const resp = await axios.get(url, {
        responseType: "stream",
        timeout: 12 * 60 * 1000,
        headers: { ...headers, Range: "bytes=0-" }
    });
    await pipeline(resp.data, fs.createWriteStream(file));
    return fileSize(file);
}

async function mergeAV(videoFile, audioFile, outFile) {
    const ffmpegPath = require("ffmpeg-static");
    if (!ffmpegPath) throw new Error("ffmpeg not available");
    await new Promise((resolve, reject) => {
        execFile(
            ffmpegPath,
            ["-y", "-i", videoFile, "-i", audioFile, "-c", "copy", outFile],
            { timeout: 10 * 60 * 1000 },
            (err) => (err ? reject(err) : resolve())
        );
    });
    return fileSize(outFile);
}

function pickMuxed(formats) {
    const muxed = (formats || [])
        .filter((f) => (f.mime_type || "").startsWith("video/mp4") && f.has_audio !== false)
        .sort((a, b) => (b.height || 0) - (a.height || 0));
    // Prefer the best quality at or under 720p; fall back to the
    // smallest thing above it, then to anything muxed at all.
    return (
        muxed.find((f) => (f.height || 0) <= 720 && (f.height || 0) >= 360) ||
        muxed.find((f) => (f.height || 0) < 360) ||
        muxed[0] ||
        null
    );
}

function pickAdaptiveVideo(formats) {
    const vids = (formats || [])
        .filter((f) => (f.mime_type || "").startsWith("video/mp4"))
        .sort((a, b) => (b.height || 0) - (a.height || 0));
    return vids.find((f) => (f.height || 0) <= 720) || vids[vids.length - 1] || null;
}

function pickAdaptiveAudio(formats) {
    const auds = (formats || [])
        .filter((f) => (f.mime_type || "").startsWith("audio/"))
        .sort((a, b) => {
            const am = (a.mime_type || "").startsWith("audio/mp4") ? 0 : 1;
            const bm = (b.mime_type || "").startsWith("audio/mp4") ? 0 : 1;
            return am - bm || (b.bitrate || 0) - (a.bitrate || 0);
        });
    return auds[0] || null;
}

// Returns { file, bytes, source } or null when every source failed.
async function fetchVideoFile(videoId) {
    const yt = await getYt();

    for (const client of ["VISIONOS", "ANDROID_VR", "IOS", "YTMUSIC_ANDROID"]) {
        try {
            const info = await yt.getBasicInfo(videoId, { client });
            const sd = info.streaming_data;
            if (!sd) {
                console.log("[VIDEO] client", client, ": no streaming data");
                continue;
            }

            // A) The library's own downloader — only when this client
            // actually has a ready-made muxed MP4. Trying it blindly
            // (most music videos have none) just burns time.
            const muxed = pickMuxed(sd.formats);
            if (muxed) {
                const outA = tmpFile("yt", ".mp4");
                try {
                    const stream = await info.download({
                        type: "video+audio",
                        quality: "best",
                        format: "mp4"
                    });
                    const bytes = await streamToFile(stream, outA);
                    if (bytes > 10000) {
                        console.log("[VIDEO] via", client, "library download,", bytes, "bytes");
                        return { file: outA, bytes, source: client };
                    }
                    console.log("[VIDEO] client", client, ": library download too small:", bytes);
                } catch (e) {
                    console.log("[VIDEO] client", client, "library download failed:", e.message);
                }
                cleanup(outA);
            }

            // B) Direct fetch of a deciphered muxed URL.
            if (muxed) {
                const outB = tmpFile("yt", ".mp4");
                try {
                    const url = await muxed.decipher(yt.session.player);
                    if (url) {
                        const bytes = await urlToFile(url, CLIENT_UA[client], outB);
                        if (bytes > 10000) {
                            console.log("[VIDEO] via", client, "muxed direct,", bytes, "bytes");
                            return { file: outB, bytes, source: client };
                        }
                    }
                } catch (e) {
                    console.log("[VIDEO] client", client, "muxed direct failed:", e.message);
                }
                cleanup(outB);
            }

            // C) Adaptive: best video + best audio, merged with ffmpeg.
            const vf = pickAdaptiveVideo(sd.adaptive_formats);
            const af = pickAdaptiveAudio(sd.adaptive_formats);
            if (vf && af) {
                const vF = tmpFile("v", ".mp4");
                const aF = tmpFile("a", ".m4a");
                const outC = tmpFile("yt", ".mp4");
                try {
                    const vUrl = await vf.decipher(yt.session.player);
                    const aUrl = await af.decipher(yt.session.player);
                    if (vUrl && aUrl) {
                        const [vb, ab] = await Promise.all([
                            urlToFile(vUrl, CLIENT_UA[client], vF),
                            urlToFile(aUrl, CLIENT_UA[client], aF)
                        ]);
                        if (vb > 10000 && ab > 1000) {
                            const bytes = await mergeAV(vF, aF, outC);
                            if (bytes > 10000) {
                                console.log("[VIDEO] via", client, "adaptive merge,", bytes, "bytes");
                                cleanup(vF, aF);
                                return { file: outC, bytes, source: client };
                            }
                        }
                    }
                } catch (e) {
                    console.log("[VIDEO] client", client, "adaptive merge failed:", e.message);
                }
                cleanup(vF, aF, outC);
            }
        } catch (e) {
            console.log("[VIDEO] client", client, "failed:", e.message);
        }
    }

    // Last resort: public Piped instances.
    for (const base of PIPED_INSTANCES) {
        try {
            const res = await axios.get(base + "/streams/" + videoId, {
                timeout: 20000,
                headers: { "User-Agent": "Mozilla/5.0" }
            });
            const streams = res.data.videoStreams || [];
            const audios = res.data.audioStreams || [];
            if (!streams.length) continue;

            const muxed = streams
                .filter((v) => v.videoOnly === false)
                .sort((a, b) => (b.height || 0) - (a.height || 0));
            const pickM = muxed.find((v) => (v.height || 0) <= 720) || muxed[0];
            if (pickM) {
                const out = tmpFile("piped", ".mp4");
                const bytes = await urlToFile(pickM.url, "Mozilla/5.0", out);
                if (bytes > 10000) {
                    console.log("[VIDEO] via piped muxed", base, bytes, "bytes");
                    return { file: out, bytes, source: "piped" };
                }
                cleanup(out);
            }

            const vids = streams
                .filter((v) => v.videoOnly !== false)
                .sort((a, b) => (b.height || 0) - (a.height || 0));
            const pickV = vids.find((v) => (v.height || 0) <= 720) || vids[vids.length - 1];
            const pickA = audios.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
            if (pickV && pickA) {
                const vF = tmpFile("v", ".mp4");
                const aF = tmpFile("a", ".m4a");
                const out = tmpFile("piped", ".mp4");
                const [vb, ab] = await Promise.all([
                    urlToFile(pickV.url, "Mozilla/5.0", vF),
                    urlToFile(pickA.url, "Mozilla/5.0", aF)
                ]);
                if (vb > 10000 && ab > 1000) {
                    const bytes = await mergeAV(vF, aF, out);
                    if (bytes > 10000) {
                        console.log("[VIDEO] via piped merge", base, bytes, "bytes");
                        cleanup(vF, aF);
                        return { file: out, bytes, source: "piped" };
                    }
                }
                cleanup(vF, aF, out);
            }
        } catch (e) {
            console.log("[VIDEO] piped failed:", base, e.message);
        }
    }

    return null;
}

async function videoCommand(sock, chatId, message) {
    let downloaded = null;
    try {
        const text = getText(message);
        const query = text.replace(/^\.video\s*/i, "").trim();

        if (!query) {
            return sock.sendMessage(
                chatId,
                { text: "🎥 Usage:\n.video video name" },
                { quoted: message }
            );
        }

        await sock.sendMessage(chatId, {
            react: { text: "🔎", key: message.key }
        });

        // A direct YouTube link is used as-is; anything else is a search.
        let video = null;
        const idMatch = query.match(
            /(?:youtube\.com\/(?:watch\?v=|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/
        );
        if (idMatch) {
            const byId = await yts({ videoId: idMatch[1] }).catch(() => null);
            video = byId && byId.title
                ? byId
                : {
                      title: "YouTube Video",
                      thumbnail:
                          "https://i.ytimg.com/vi/" + idMatch[1] + "/hqdefault.jpg",
                      videoId: idMatch[1]
                  };
        }
        if (!video) {
            const search = await yts(query);
            if (!search.videos.length) {
                throw new Error("No video found");
            }
            video = search.videos[0];
        }

        const videoId = video.videoId || idMatch?.[1];
        if (!videoId) throw new Error("No video found");

        const seconds = video.seconds || video.duration?.seconds || 0;
        const isLong = seconds > 20 * 60;

        await sock.sendMessage(
            chatId,
            {
                image: { url: video.thumbnail },
                caption:
                    `🎥 *${video.title}*\n\n` +
                    (isLong
                        ? "📥 Downloading full video — bari file hai, thora time lagega..."
                        : "📥 Downloading HD...")
            },
            { quoted: message }
        );

        downloaded = await fetchVideoFile(videoId);
        if (!downloaded) {
            throw new Error(
                "No working download source right now — YouTube is refusing this server. Thori dair baad phir try karo."
            );
        }

        const caption = `🎥 *${video.title}*\n\n✨ *Downloaded by SALMAN KHAN*`;
        const safeName =
            String(video.title || "video").replace(/[^\w\s.-]/g, "").trim().slice(0, 80) +
            ".mp4";

        if (downloaded.bytes <= 100 * 1024 * 1024) {
            // A normal playable WhatsApp video, sent by file path
            // (Baileys 7 crashes on raw streams); buffer is the backup.
            try {
                await sock.sendMessage(
                    chatId,
                    {
                        video: { url: downloaded.file },
                        mimetype: "video/mp4",
                        fileName: safeName,
                        caption
                    },
                    { quoted: message }
                );
            } catch (sendErr) {
                console.log(
                    "[VIDEO] video-by-path failed, retrying with buffer:",
                    sendErr.message
                );
                await sock.sendMessage(
                    chatId,
                    {
                        video: fs.readFileSync(downloaded.file),
                        mimetype: "video/mp4",
                        fileName: safeName,
                        caption
                    },
                    { quoted: message }
                );
            }
        } else {
            // Too big for a WhatsApp video — as a document the FULL
            // file (a whole movie included) still arrives. Baileys 7
            // crashes on a raw read stream, so the file goes by path;
            // if that ever fails, a plain buffer is the backup.
            try {
                await sock.sendMessage(
                    chatId,
                    {
                        document: { url: downloaded.file },
                        mimetype: "video/mp4",
                        fileName: safeName,
                        caption
                    },
                    { quoted: message }
                );
            } catch (sendErr) {
                console.log(
                    "[VIDEO] document-by-path failed, retrying with buffer:",
                    sendErr.message
                );
                await sock.sendMessage(
                    chatId,
                    {
                        document: fs.readFileSync(downloaded.file),
                        mimetype: "video/mp4",
                        fileName: safeName,
                        caption
                    },
                    { quoted: message }
                );
            }
        }

        await sock.sendMessage(chatId, {
            react: { text: "✅", key: message.key }
        });
    } catch (error) {
        console.log("VIDEO ERROR:", error);
        await sock.sendMessage(
            chatId,
            { text: `❌ *Video Download Failed*\n\n${error.message}` },
            { quoted: message }
        );
    } finally {
        if (downloaded) cleanup(downloaded.file);
    }
}

module.exports = videoCommand;
