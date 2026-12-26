// Song downloader (2026-12-02 rebuild).
// Search: yt-search first (reliable once Node's HTTP header limit was
// raised in the start script), youtubei.js (Innertube) search as fallback.
// Audio: Innertube streaming data — @pontalabs/ytdl's signature decryption
// is broken ("No audio URL found") and the plain WEB client now returns
// formats with no URL at all, so several Innertube clients are tried in
// order, each with its own downloader / User-Agent, until real audio
// bytes arrive. No ffmpeg, no conversion: audio is sent as received
// (mp4/m4a preferred).

const { Innertube, YTNodes } = require("youtubei.js");
const yts = require("yt-search");
const axios = require("axios");

// One Innertube session reused across calls (creating it is the slow
// part); getYt(true) forces a fresh session when one looks poisoned.
let ytPromise = null;
function getYt(fresh = false) {
    if (!ytPromise || fresh)
        ytPromise = Innertube.create({ gl: "US", hl: "en" });
    return ytPromise;
}

// The HLS downloads are fragmented-MP4 pieces joined together; the
// joined file is complete but some players (WhatsApp included) misread
// its duration. A stream-copy remux (no re-encode, no quality change)
// rewrites it as a standard m4a every player reads correctly.
async function remuxToM4a(buf) {
    try {
        const { execFile } = require("child_process");
        const os = require("os");
        const path = require("path");
        const fsp = require("fs").promises;
        const ffmpegPath = require("ffmpeg-static");
        if (!ffmpegPath) return buf;
        const id = "sc-" + Date.now() + "-" + Math.floor(Math.random() * 1e6);
        const inFile = path.join(os.tmpdir(), id + ".in");
        const outFile = path.join(os.tmpdir(), id + ".m4a");
        await fsp.writeFile(inFile, buf);
        await new Promise((resolve, reject) => {
            execFile(ffmpegPath, ["-y", "-i", inFile, "-vn", "-c", "copy", outFile], { timeout: 60000 }, (err) => (err ? reject(err) : resolve()));
        });
        const out = await fsp.readFile(outFile);
        fsp.unlink(inFile).catch(() => {});
        fsp.unlink(outFile).catch(() => {});
        if (out.length > 50000) {
            console.log("[SONG] remuxed to clean m4a,", out.length, "bytes");
            return out;
        }
        return buf;
    } catch (e) {
        console.log("[SONG] remux failed, sending raw:", e.message);
        return buf;
    }
}

// SoundCloud: a non-YouTube catalogue that carries most Desi indie
// tracks (Khasara included). Uses SoundCloud's public web client_id —
// scraped from their site, the same one every browser gets — against
// the api-v2 search/stream endpoints.
let scClientId = null;
async function getScClientId(refresh) {
    if (scClientId && !refresh) return scClientId;
    const ua = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36" };
    const page = await axios.get("https://soundcloud.com", { headers: ua, timeout: 20000 });
    const scripts = [...String(page.data).matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[0-9a-zA-Z-]+\.js/g)].map((m) => m[0]);
    if (!scripts.length) throw new Error("soundcloud: no asset scripts found");
    const js = await axios.get(scripts[scripts.length - 1], { headers: ua, timeout: 20000 });
    const m = String(js.data).match(/client_id:"([a-zA-Z0-9]+)"/);
    if (!m) throw new Error("soundcloud: client_id not found");
    scClientId = m[1];
    return scClientId;
}

async function fetchViaSoundCloud(query, ytTitle, ytSeconds) {
    const ua = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36" };
    const cid = await getScClientId(false);

    // Relevance matching: SoundCloud search returns covers, loops and
    // unrelated songs with similar names, so candidates are scored
    // against the real song (artist + title from the YouTube result)
    // and only a confident match is downloaded.
    const STOP = new Set(["lyrics", "lyric", "official", "video", "audio", "song", "full", "feat", "ft", "the", "and", "new", "hd", "4k"]);
    const BAD = ["cover", "loop", "slowed", "reverb", "remix", "karaoke", "instrumental", "ringtone", "status", "mashup", "8d"];
    const tokens = (s) => [...new Set(String(s || "").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w.length >= 3 && !STOP.has(w)))];
    const target = tokens((ytTitle || "") + " " + query);
    if (!target.length) return null;

    const cleanTitle = String(ytTitle || query)
        .replace(/\(.*?\)|\[.*?\]/g, " ")
        .replace(/\b(lyrics?|official|video|audio|song|full)\b/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
    const queries = [...new Set([cleanTitle, query].filter(Boolean))];

    const candidates = new Map();
    for (const q of queries) {
        try {
            const search = await axios.get("https://api-v2.soundcloud.com/search/tracks", {
                params: { q, client_id: cid, limit: 25 },
                headers: ua, timeout: 20000
            });
            for (const t of (search.data && search.data.collection) || []) {
                if (t && t.id && !candidates.has(t.id)) candidates.set(t.id, t);
            }
        } catch (e) {
            console.log("[SONG] soundcloud search failed:", e.message);
        }
    }

    const scored = [];
    for (const t of candidates.values()) {
        const trans = ((t.media || {}).transcodings || []).filter((x) => x && x.url && !/encrypted/.test((x.format && x.format.protocol) || ""));
        if (!trans.length) continue;
        const hay = (String(t.title || "") + " " + String((t.user || {}).username || "")).toLowerCase();
        const titleLow = String(t.title || "").toLowerCase();
        let hits = 0;
        for (const tok of target) if (hay.includes(tok)) hits++;
        let score = hits / target.length;
        if (BAD.some((b) => titleLow.includes(b)) && !BAD.some((b) => String(query).toLowerCase().includes(b))) score -= 0.35;
        if (ytSeconds && t.duration) {
            const ratio = (t.duration / 1000) / ytSeconds;
            if (ratio >= 0.9 && ratio <= 1.15) score += 0.1;
            else if (ratio < 0.8) score -= 0.5; // short upload — not the full song
            else if (ratio > 1.6) score -= 0.3; // loops / compilations
        }
        scored.push({ t, trans, score, hits });
    }
    scored.sort((a, b) => b.score - a.score);
    if (!scored.length) console.log("[SONG] soundcloud: no streamable candidates for:", query);

    for (const { t, trans, score, hits } of scored.slice(0, 10)) {
        if (hits < 2 || score < 0.45) {
            console.log("[SONG] soundcloud: no confident match (best:", t.title, ", score", score.toFixed(2) + ")");
            break;
        }
        const chosen = trans.find((x) => x.format && x.format.protocol === "progressive")
            || trans.find((x) => x.format && x.format.protocol === "hls" && /mp4/.test(x.format.mime_type || ""))
            || trans[0];
        try {
            const resolved = await axios.get(chosen.url, { params: { client_id: cid }, headers: ua, timeout: 20000 });
            const mediaUrl = resolved.data && resolved.data.url;
            if (!mediaUrl) continue;
            if ((chosen.format && chosen.format.protocol) === "progressive") {
                const resp = await axios.get(mediaUrl, { responseType: "arraybuffer", headers: ua, timeout: 60000 });
                const buf = Buffer.from(resp.data);
                // Major-label tracks are often preview-only (~30s) on
                // SoundCloud — a full song can't be this small. Judge
                // against the real song length (YouTube duration).
                const trackSecs = (t.duration || 0) / 1000;
                const expectedSecs = ytSeconds || trackSecs;
                if (expectedSecs > 60 && buf.length < expectedSecs * 8000) {
                    console.log("[SONG] soundcloud: preview-sized file, skipping:", t.title);
                    continue;
                }
                if (buf.length > 50000) {
                    console.log("[SONG] soundcloud match:", t.title, "(score", score.toFixed(2) + ")");
                    return { buf, mime: "audio/mpeg" };
                }
                continue;
            }
            // HLS: fetch the playlist, then every segment in order
            // (init segment first when present) and concatenate.
            const pl = await axios.get(mediaUrl, { headers: ua, timeout: 20000 });
            const lines = String(pl.data).split("\n").map((l) => l.trim()).filter(Boolean);
            // Preview check: if the playlist's total segment time is far
            // below the track's real duration, this upload is a ~30s
            // preview (common for major-label songs) — skip it and try
            // the next candidate instead of sending a cut song.
            const trackSecs = (t.duration || 0) / 1000;
            const expectedSecs = ytSeconds || trackSecs;
            const playlistSecs = lines.reduce((acc, l) => {
                const m = l.match(/#EXTINF:([\d.]+)/);
                return acc + (m ? parseFloat(m[1]) : 0);
            }, 0);
            if (expectedSecs > 60 && playlistSecs > 0 && playlistSecs < expectedSecs * 0.8) {
                console.log("[SONG] soundcloud: incomplete track, skipping:", t.title, "(" + Math.round(playlistSecs) + "s of " + Math.round(expectedSecs) + "s)");
                continue;
            }
            const base = mediaUrl.slice(0, mediaUrl.lastIndexOf("/") + 1);
            const abs = (u) => (u.startsWith("http") ? u : base + u);
            const parts = [];
            for (const line of lines) {
                const map = line.match(/#EXT-X-MAP:URI="([^"]+)"/);
                if (map) parts.push(abs(map[1]));
                else if (!line.startsWith("#")) parts.push(abs(line));
            }
            if (!parts.length) continue;
            const chunks = [];
            for (const partUrl of parts) {
                const seg = await axios.get(partUrl, { responseType: "arraybuffer", headers: ua, timeout: 30000 });
                chunks.push(Buffer.from(seg.data));
            }
            const raw = Buffer.concat(chunks);
            if (raw.length > 50000) {
                console.log("[SONG] soundcloud match:", t.title, "(score", score.toFixed(2) + ")");
                const buf = await remuxToM4a(raw);
                return { buf, mime: "audio/mp4" };
            }
        } catch (e) {
            console.log("[SONG] soundcloud track failed:", t.title, "-", e.message);
        }
    }
    return null;
}

// A completely different YouTube downloader: @distube/ytdl-core reads
// the watch page itself (and solves the current player's ciphers)
// instead of calling the Innertube API.
async function fetchViaDistube(videoId) {
    const ytdl = require("@distube/ytdl-core");
    const info = await ytdl.getInfo("https://www.youtube.com/watch?v=" + videoId);
    const format = ytdl.chooseFormat(info.formats, { filter: "audioonly", quality: "highestaudio" });
    if (!format) throw new Error("distube: no audio format");
    const stream = ytdl.downloadFromInfo(info, { format });
    const collect = (async () => {
        const chunks = [];
        for await (const c of stream) chunks.push(Buffer.from(c));
        return Buffer.concat(chunks);
    })();
    const buf = await Promise.race([
        collect,
        new Promise((_, rej) => setTimeout(() => rej(new Error("distube: download timeout")), 60000))
    ]);
    if (buf.length < 10000) throw new Error("distube: file too small: " + buf.length);
    return { buf, mime: (format.mimeType || "audio/mp4").split(";")[0].trim() };
}

// Fallback source: the JioSaavn catalogue (via the public saavn API,
// which fetches from its own servers). Most songs this bot is asked
// for — Pakistani/Indian tracks — are on JioSaavn in 320kbps quality.
// Ek mirror 429 (rate limit) de to dusra darwaza try karo — dono
// sumitkolhe/jiosaavn-api ke hi public deployments hain, jawab ka
// format ek jaisa hai. 2026-12-26: saavn.sumit.co 429 de raha tha,
// saavnx.vercel.app chal raha tha (local test mein verify).
const SAAVN_MIRRORS = ["https://saavnx.vercel.app", "https://saavn.sumit.co"];

function saavnTokens(str) {
    return new Set(String(str || "").toLowerCase()
        .replace(/[^a-z0-9\u0600-\u06FF ]/g, " ")
        .split(/\s+/)
        .filter(w => w.length >= 3 &&
            !["the","and","song","lyrics","official","video","audio","full","feat","with","from"].includes(w)));
}

async function fetchSaavnAudioOnce(query, base, ytTitle, ytSeconds) {
    const res = await axios.get(base + "/api/search/songs", {
        params: { query },
        timeout: 20000
    });
    const results = res.data && res.data.data && res.data.data.results;
    if (!results || !results.length) {
        console.log("[SONG] saavn: no results");
        return null;
    }
    // Pehla result andha-dhund mat uthao — Saavn qareebi naam wala
    // ghalat gana bhi de deta hai (2026-12-26: Kohistani ganay ki
    // jagah "Kharo Kharo Yamuna Ji" aa gaya tha). Title ke lafzon se
    // match score karo; kamzor match par kuch mat bhejo.
    const want = saavnTokens((ytTitle || "") + " " + query);
    let song = null, bestScore = 0;
    for (const r of results) {
        const artists = ((r.artists && r.artists.primary) || []).map(a => a.name).join(" ");
        const have = saavnTokens((r.name || "") + " " + artists);
        let hits = 0;
        for (const w of want) if (have.has(w)) hits++;
        let score = want.size ? hits / want.size : 0;
        if (ytSeconds && r.duration && Math.abs(r.duration - ytSeconds) <= 12) score += 0.25;
        if (score > bestScore) { bestScore = score; song = r; }
    }
    console.log("[SONG] saavn best match:", song && song.name, "score", bestScore.toFixed(2));
    if (!song || bestScore < 0.4) {
        console.log("[SONG] saavn: match kamzor hai, ghalat gana nahi bhejna");
        return null;
    }
    const urls = (song.downloadUrl || []).filter((u) => u && u.url);
    if (!urls.length) {
        console.log("[SONG] saavn: no download urls for", song.name);
        return null;
    }
    const best = urls[urls.length - 1];
    console.log("[SONG] saavn match:", song.name, "-", best.quality);
    const resp = await axios.get(best.url, { responseType: "arraybuffer", timeout: 30000 });
    const buf = Buffer.from(resp.data);
    if (buf.length < 50000) {
        console.log("[SONG] saavn: file too small:", buf.length);
        return null;
    }
    return { buf, mime: "audio/mp4" };
}

// Saavn API 429 (rate limit) deti hai: ruk kar dobara try, aur saaf query bhi try.
async function fetchSaavnAudio(query, ytTitle, ytSeconds) {
    const clean = query
        .replace(/\(.*?\)|\[.*?\]/g, " ")
        .replace(/\b(lyrics?|official|video|audio|song|full)\b/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
    const variants = [query];
    if (clean && clean !== query) variants.push(clean);
    let lastErr = null;
    for (const base of SAAVN_MIRRORS) {
        for (const q of variants) {
            for (let attempt = 0; attempt < 3; attempt++) {
                try {
                    const r = await fetchSaavnAudioOnce(q, base, ytTitle, ytSeconds);
                    if (r) return r;
                    break;
                } catch (e) {
                    lastErr = e;
                    const st = e.response && e.response.status;
                    console.log("[SONG] saavn retry", attempt + 1, "mirror:", base, "status:", st || e.message);
                    if (st === 429) break; // ye mirror thak gaya, dusra try karo
                    if (!st || st >= 500) {
                        await new Promise((res) => setTimeout(res, 3000 * Math.pow(2, attempt)));
                        continue;
                    }
                    break;
                }
            }
        }
        // Agle mirror se pehle thora saans — rate limit ko aur na uksao
        await new Promise((res) => setTimeout(res, 3000));
    }
    if (lastErr) throw lastErr;
    return null;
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

        // ---- Search: yt-search primary, Innertube fallback ----
        let videoId = null;
        let title = query;
        let thumb = null;
        let ytSeconds = 0;
        try {
            const s = await yts(query);
            if (s.videos && s.videos.length) {
                const v = s.videos[0];
                videoId = v.videoId;
                title = v.title || query;
                thumb = v.thumbnail || null;
                ytSeconds = v.seconds || 0;
                console.log("[SONG] search via yt-search:", title);
            }
        } catch (e) {
            console.log("[SONG] yt-search failed:", e.message);
        }
        if (!videoId) {
            for (let attempt = 0; attempt < 2 && !videoId; attempt++) {
                try {
                    const yt = await getYt(attempt === 1);
                    const search = await yt.search(query);
                    const vids = search.results
                        .filterType(YTNodes.Video)
                        .filter((v) => !v.is_live && !v.is_upcoming);
                    if (vids.length) {
                        const v = vids[0];
                        videoId = v.video_id;
                        title = v.title?.text || query;
                        thumb = v.best_thumbnail?.url || null;
                        console.log("[SONG] search via innertube:", title);
                    }
                } catch (e) {
                    console.log("[SONG] innertube search failed:", e.message);
                }
            }
        }
        if (!videoId) {
            throw new Error("Song not found");
        }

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

        // ---- Audio: race Innertube clients until real bytes arrive ----
        // YouTube gates every client differently (WEB: no URL at all;
        // ANDROID: no decipherable URL; IOS: URL issued but its media
        // fetch is PO-gated and usually 403s from a server IP;
        // TV_EMBEDDED/WEB_EMBEDDED: often "video unavailable").
        // Live results on Railway (2026-12-02): VISIONOS is the client
        // whose library download actually delivers audio (ANDROID_VR and
        // IOS URLs 403 on fetch, YTMUSIC_ANDROID's player request 400s,
        // TV has no audio formats, the embedded clients report the video
        // unavailable) — so VISIONOS goes first and the list stays short,
        // so a stalled attempt fails over in seconds, not minutes. Per
        // client, try the library's own downloader first, then a direct
        // fetch of the deciphered URL with that client's exact User-Agent.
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

        // Quick YouTube check first: one shot at VISIONOS, the client
        // that worked before the block. If YouTube is still refusing
        // this server it answers within about a second and SoundCloud
        // below takes over; when the block lifts, songs come from
        // YouTube again with no further change needed.
        try {
            const yt0 = await getYt();
            const info0 = await yt0.getBasicInfo(videoId, { client: "VISIONOS" });
            const fmts0 = ((info0.streaming_data && info0.streaming_data.adaptive_formats) || [])
                .filter((f) => (f.mime_type || "").startsWith("audio/"));
            if (fmts0.length) {
                const stream = await info0.download({ type: "audio", quality: "best", format: "mp4" });
                const collect = (async () => {
                    const chunks = [];
                    for await (const c of stream) chunks.push(Buffer.from(c));
                    return Buffer.concat(chunks);
                })();
                const buf = await Promise.race([
                    collect,
                    new Promise((_, rej) => setTimeout(() => rej(new Error("quick try timeout")), 45000))
                ]);
                if (buf.length > 10000) {
                    audioBuf = buf;
                    mime = "audio/mp4";
                    console.log("[SONG] audio via youtube quick try,", buf.length, "bytes");
                }
            } else {
                console.log("[SONG] youtube quick try: no formats (still blocked)");
            }
        } catch (e) {
            console.log("[SONG] youtube quick try failed:", e.message);
        }

        // Then SoundCloud — a different catalogue entirely.
        if (!audioBuf) try {
            const sc = await fetchViaSoundCloud(query, title, ytSeconds);
            if (sc) {
                audioBuf = sc.buf;
                mime = sc.mime;
                console.log("[SONG] audio via soundcloud,", sc.buf.length, "bytes");
            }
        } catch (e) {
            console.log("[SONG] soundcloud failed:", e.message);
        }

        // Then the page-based downloader — a different surface
        // from the Innertube API YouTube is currently stripping.
        if (!audioBuf) try {
            const d = await fetchViaDistube(videoId);
            audioBuf = d.buf;
            mime = d.mime;
            console.log("[SONG] audio via distube,", d.buf.length, "bytes");
        } catch (e) {
            console.log("[SONG] distube failed:", e.message);
        }
        // If YouTube strips the formats for the reused session (its
        // anti-bot escalation after sustained automated traffic — every
        // client suddenly returns "no audio formats"), run the whole
        // race once more on a FRESH session before giving up.
        for (let round = 0; round < 2 && !audioBuf; round++) {
            const yt = await getYt(round === 1);
        for (const client of ["VISIONOS", "ANDROID_VR", "IOS", "YTMUSIC_ANDROID"]) {
            try {
                const info = await yt.getBasicInfo(videoId, { client });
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
                // A fast failure here is usually a transient dead media node,
                // so retry once immediately; a stall (timeout) is not retried.
                for (let dlTry = 0; dlTry < 2 && !audioBuf; dlTry++) {
                    try {
                        const stream = await info.download({ type: "audio", quality: "best", format: "mp4" });
                        const collect = (async () => {
                            const chunks = [];
                            for await (const chunk of stream) chunks.push(Buffer.from(chunk));
                            return Buffer.concat(chunks);
                        })();
                        const buf = await Promise.race([
                            collect,
                            new Promise((_, rej) => setTimeout(() => rej(new Error("library download timeout")), 45000))
                        ]);
                        if (buf.length > 10000) {
                            audioBuf = buf;
                            console.log("[SONG] audio via", client, "library download,", buf.length, "bytes");
                        } else {
                            console.log("[SONG] client", client, ": library download too small:", buf.length);
                        }
                    } catch (e) {
                        console.log("[SONG] client", client, "library download failed:", e.message);
                        if (e.message === "library download timeout") break;
                    }
                }
                if (audioBuf) break;
                // 2) Direct fetch of the deciphered URL with the client's UA.
                for (const f of formats.slice(0, 2)) {
                    try {
                        const url = await f.decipher(yt.session.player);
                        if (!url) continue;
                        const resp = await axios.get(url, {
                            responseType: "arraybuffer",
                            timeout: 30000,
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
            if (!audioBuf) console.log("[SONG] round", round + 1, "ended with no audio");
        }

        if (!audioBuf) {
            // YouTube handed out no formats at all — its gating against
            // this server comes and goes in waves. Fall back to the
            // JioSaavn catalogue before giving up.
            try {
                const s = await fetchSaavnAudio(query, title, ytSeconds);
                if (s) {
                    audioBuf = s.buf;
                    mime = s.mime;
                    console.log("[SONG] audio via saavn fallback,", s.buf.length, "bytes");
                }
            } catch (e) {
                console.log("[SONG] saavn fallback failed:", e.message);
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
