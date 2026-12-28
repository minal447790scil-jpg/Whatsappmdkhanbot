
const { igdl2 } = require("ruhend-scraper");
const { getInfo } = require("@raihan07/vidly");
const axios = require("axios");

// Media pehle khud buffer mein download karke bhejo — seedha
// URL-send WhatsApp ke fetcher par chhuta tha jo kuch CDN links
// par khamoshi se fail ho jata tha (video aata hi nahi tha).
// Buffer fail ho to URL-send akhri sahara hai.
async function fetchBuffer(url, maxMB = 64) {
    const res = await axios.get(url, {
        responseType: "arraybuffer",
        headers: { "User-Agent": "Mozilla/5.0" },
        timeout: 45000,
        maxContentLength: maxMB * 1024 * 1024,
        maxBodyLength: maxMB * 1024 * 1024
    });
    return Buffer.from(res.data);
}

// Media fetch: vidly aur igdl2 DONO ek sath (parallel) chalte hain —
// jo pehle VALID media de de, wahi jeet jata hai. Pehle vidly akela
// ~20s leta tha aur bar 20% par atki rehti thi. Dono par 30s timeout
// hai taake koi backend hang ho to command hamesha ke liye na atke.
// igdl2 ke sirf woh items valid hain jinka URL asal path rakhta ho
// (wo kabhi kabhi "https://snapsave.app&dl=1" jaisa kata hua URL
// de deta hai jo download nahi ho sakta).
function withTimeout(promise, ms, name) {
    let timer;
    return Promise.race([
        promise,
        new Promise((_, reject) => {
            timer = setTimeout(
                () => reject(new Error(name + " timeout (" + ms / 1000 + "s)")),
                ms
            );
        })
    ]).finally(() => clearTimeout(timer));
}

// Carousel ki saari pics scrapers nahi dete (sirf pehli pic ke
// size ate hain) — Instagram ke apne embed page mein sidecar
// ke saare children display_url ke saath hote hain, wahan se lo.
async function fetchFromEmbed(cleanUrl) {
    const m = cleanUrl.match(/instagram\.com\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)/i);
    if (!m) throw new Error("embed: shortcode nahi mila");
    const res = await axios.get(
        "https://www.instagram.com/p/" + m[1] + "/embed/captioned/",
        { headers: { "User-Agent": "Mozilla/5.0" }, timeout: 20000 }
    );
    let html = String(res.data).split('\\"').join('"');
    const i = html.indexOf("edge_sidecar_to_children");
    if (i < 0) throw new Error("embed: sidecar nahi (single media?)");
    const seg = html.slice(i, i + 400000);
    const re = /"shortcode":"([^"]+)","is_video":(true|false),"display_url":"([^"]+)"/g;
    const seen = new Map();
    let hit;
    while ((hit = re.exec(seg)) !== null) {
        if (!seen.has(hit[1])) {
            let url = hit[3].replace(/\\+\//g, "/").replace(/\\u0025/g, "%");
            seen.set(hit[1], { url, type: hit[2] === "true" ? "video" : "image" });
        }
    }
    const items = [...seen.values()].slice(0, 10);
    if (!items.length) throw new Error("embed: koi child nahi mila");
    console.log("[IG] embed: carousel ke", items.length, "items mile");
    return items;
}

async function fetchInstagramMedia(cleanUrl) {
    if (/instagram\.com\/p\//i.test(cleanUrl)) {
        try {
            return await withTimeout(fetchFromEmbed(cleanUrl), 25000, "embed");
        } catch (e) {
            console.log("[IG] embed fail, scrapers par jao:", e.message);
        }
    }

    const fromVidly = (async () => {
        const info = await withTimeout(getInfo(cleanUrl), 30000, "vidly");
        const direct = info?.highQuality || info?.lowQuality;

        if (typeof direct === "string" && /^https?:\/\//i.test(direct)) {
            console.log("[IG] vidly: direct CDN link mila (race winner)");
            return [{ url: direct, type: "video" }];
        }

        throw new Error("vidly: koi direct link nahi");
    })();

    const fromIgdl2 = (async () => {
        const data = await withTimeout(igdl2(cleanUrl), 30000, "igdl2");
        const items = Array.isArray(data?.data)
            ? data.data
            : Array.isArray(data)
                ? data
                : [];

        const valid = items.filter((it) => {
            const u = it?.url;
            if (typeof u !== "string") return false;
            try {
                return new URL(u).pathname.length > 1;
            } catch {
                return false;
            }
        });

        if (valid.length) {
            // Photo carousel mein har pic ke kai size ate hain
            // (2026-12-28 test: 5 pics x 5 size = 25 items, type
            // bhi nahi hota) — thumbnail se dedupe, har pic ka
            // aakhri (sab se bara) version rakho.
            const byThumb = new Map();
            for (const it of valid) {
                const key = it.thumbnail || it.url;
                byThumb.set(key, it);
            }
            const deduped = [...byThumb.values()].slice(0, 10);
            console.log("[IG] igdl2: valid media mila (race winner)", valid.length, "-> dedupe", deduped.length);
            return deduped;
        }

        throw new Error("igdl2: koi valid media nahi");
    })();

    try {
        return await Promise.any([fromVidly, fromIgdl2]);
    } catch (e) {
        const reasons = (e?.errors || [])
            .map((x) => x?.message || String(x))
            .join(" | ");
        console.log("[IG] dono fetchers fail:", reasons || e?.message || e);
        throw new Error("Scraper failed: dono sources se media nahi mila");
    }
}

async function instagramCommand(sock, chatId, message) {
    let downloadData = null;

    // Animated status message (edit-in-place progress bar)
    let statusKey = null;
    let progressTimer = null;
    const setStatus = async (text) => {
        if (statusKey) {
            await sock.sendMessage(chatId, { text, edit: statusKey }).catch(() => {});
        }
    };
    const stopProgress = () => {
        if (progressTimer) {
            clearInterval(progressTimer);
            progressTimer = null;
        }
    };

    try {
        // Extract message text
        const msg =
            message.message?.ephemeralMessage?.message ||
            message.message?.extendedTextMessage?.contextInfo?.quotedMessage ||
            message.message;

        const text =
            msg?.conversation ||
            msg?.extendedTextMessage?.text ||
            message.message?.conversation ||
            message.message?.extendedTextMessage?.text ||
            "";

        // Extract Instagram URL
        const match = text.match(
            /https?:\/\/(?:www\.|m\.|)?instagram\.com\/[^\s]+/i
        );

        const query = match
            ? match[0].replace(/[),.!]+$/, "")
            : text.replace(/^\.(insta|ig|instagram)\s+/i, "").trim();

        if (!query) {
            return await sock.sendMessage(
                chatId,
                {
                    text:
                        "❌ Instagram link do.\n\n" +
                        "Example:\n" +
                        ".ig https://www.instagram.com/reel/XXXXXXXX/"
                },
                { quoted: message }
            );
        }

        // Validate URL
        let parsedUrl;

        try {
            parsedUrl = new URL(query);
        } catch {
            return await sock.sendMessage(
                chatId,
                { text: "❌ Invalid URL. Sahi Instagram link do." },
                { quoted: message }
            );
        }

        if (
            !["instagram.com", "www.instagram.com", "m.instagram.com"]
                .includes(parsedUrl.hostname.toLowerCase())
        ) {
            return await sock.sendMessage(
                chatId,
                { text: "❌ Sirf Instagram links supported hain." },
                { quoted: message }
            );
        }

        // /share/ wala link asal post par redirect hota hai — scrapers
        // ko asal /p/ ya /reel/ URL do, share wala nahi.
        let cleanUrl = parsedUrl.toString();
        if (/\/share\//i.test(parsedUrl.pathname)) {
            try {
                const r = await axios.get(cleanUrl, {
                    maxRedirects: 0,
                    validateStatus: () => true,
                    headers: { "User-Agent": "Mozilla/5.0" },
                    timeout: 15000
                });
                if (r.headers && r.headers.location) {
                    const loc = new URL(r.headers.location, cleanUrl);
                    loc.search = "";
                    cleanUrl = loc.toString();
                    console.log("[IG] share link resolve ho gaya:", cleanUrl);
                }
            } catch (e) {
                console.log("[IG] share resolve fail, asal link hi use hoga:", e.message);
            }
        }

        await sock.sendMessage(chatId, {
            react: { text: "📥", key: message.key }
        });

        try {
            const statusMsg = await sock.sendMessage(chatId, {
                text: "📥 *Downloading...*\n[██░░░░░░░░] 20%"
            }, { quoted: message });
            statusKey = statusMsg.key;
        } catch {}

        // Fetch ke doran bar aahista aahista aage barhti rahe —
        // warna lambi fetch par 20% par atki hui lagti hai
        if (statusKey) {
            const frames = [
                "📥 *Downloading...*\n[███░░░░░░░] 30%",
                "📥 *Downloading...*\n[████░░░░░░] 40%",
                "📥 *Downloading...*\n[█████░░░░░] 50%",
                "📥 *Downloading...*\n[██████░░░░] 60%"
            ];
            let fi = 0;
            progressTimer = setInterval(() => {
                setStatus(frames[fi % frames.length]);
                fi++;
            }, 400);
        }

        console.log("\n========== INSTAGRAM DOWNLOADER ==========");
        console.log("[IG] URL:", cleanUrl);
        console.log("[IG] Fetching media (vidly + igdl2 race)...");

        // Fetch media
        try {
            downloadData = await fetchInstagramMedia(cleanUrl);
        } catch (err) {
            stopProgress();
            console.error("[IG] scraper failed:", err);
            console.error("[IG] Stack:", err?.stack);

            throw new Error(
                `Scraper failed: ${err?.message || String(err)}`
            );
        }
        stopProgress();

        console.log(
            "[IG] Raw response:",
            JSON.stringify(downloadData, null, 2)
        );

        await setStatus("🎬 *Sending...*\n[███████░░░] 70%");
        await new Promise(r => setTimeout(r, 700));

        // Normalize result
        let mediaList = [];

        if (Array.isArray(downloadData)) {
            mediaList = downloadData;
        } else if (Array.isArray(downloadData?.data)) {
            mediaList = downloadData.data;
        } else if (Array.isArray(downloadData?.result)) {
            mediaList = downloadData.result;
        } else if (Array.isArray(downloadData?.urls)) {
            mediaList = downloadData.urls;
        } else if (downloadData) {
            mediaList = [downloadData];
        }

        if (!mediaList.length) {
            throw new Error(
                "Scraper returned no media. Check the URL and library response."
            );
        }

        let sent = 0;
        const sentHashes = new Set();

        for (const media of mediaList) {
            try {
                let mediaUrl = null;
                let mediaType = "";

                if (typeof media === "string") {
                    mediaUrl = media;
                } else if (media && typeof media === "object") {
                    mediaUrl =
                        media.url ||
                        media.download_url ||
                        media.downloadUrl ||
                        media.video_url ||
                        media.videoUrl ||
                        media.image_url ||
                        media.display_url ||
                        media.src ||
                        media.download ||
                        media.video ||
                        media.image ||
                        media.link;

                    mediaType = String(
                        media.type || media.media_type || ""
                    ).toLowerCase();

                    if (typeof mediaUrl === "function") {
                        mediaUrl = await mediaUrl();
                    }
                }

                if (
                    typeof mediaUrl !== "string" ||
                    !/^https?:\/\//i.test(mediaUrl)
                ) {
                    console.log("[IG] Skipping unsupported item:", media);
                    continue;
                }

                let isImage =
                    mediaType.includes("image") ||
                    /\.(jpe?g|png|webp)(?:[?#]|$)/i.test(mediaUrl);

                console.log(
                    `[IG] Sending ${isImage ? "image" : "video"}:`,
                    mediaUrl
                );

                // Pehle buffer, phir URL (akhri sahara)
                let delivered = false;
                try {
                    const buf = await fetchBuffer(mediaUrl);
                    // Magic bytes: JPEG FFD8, PNG 89504E47, WebP RIFF....WEBP
                    const hex = buf.slice(0, 12).toString("hex");
                    if (hex.startsWith("ffd8") || hex.startsWith("89504e47") ||
                        (hex.startsWith("52494646") && hex.slice(16, 24) === "57454250")) {
                        isImage = true;
                    } else if (hex.slice(8, 16) === "66747970") { // ftyp = mp4
                        isImage = false;
                    }
                    // WebP pic WhatsApp par aksar ek hi dikhti hai /
                    // baqi khamoshi se gir jati hain — JPEG bana kar bhejo
                    // Ek hi pic ke kai size ate hain — content hash se
                    // duplicate roko, warna wohi pic bar bar jati hai
                    const hash = require("crypto").createHash("md5").update(buf).digest("hex");
                    if (sentHashes.has(hash)) {
                        console.log("[IG] duplicate pic skip");
                        continue;
                    }
                    sentHashes.add(hash);
                    let sendBuf = buf;
                    if (isImage) {
                        try {
                            const sharp = require("sharp");
                            sendBuf = await sharp(buf).jpeg({ quality: 92 }).toBuffer();
                        } catch (e) {
                            console.log("[IG] jpeg convert fail, asal buffer:", e.message);
                        }
                    }
                    await sock.sendMessage(
                        chatId,
                        isImage
                            ? {
                                  image: sendBuf,
                                  caption: "✅ *DOWNLOADED BY SALMAN KHAN*"
                              }
                            : {
                                  video: sendBuf,
                                  mimetype: "video/mp4",
                                  caption: "✅ *DOWNLOADED BY SALMAN KHAN*"
                              },
                        { quoted: message }
                    );
                    delivered = true;
                    console.log("[IG] sent via buffer");
                } catch (bufErr) {
                    console.error("[IG] buffer send fail:", bufErr?.message || bufErr);
                }

                if (!delivered) {
                    await sock.sendMessage(
                        chatId,
                        isImage
                            ? {
                                  image: { url: mediaUrl },
                                  caption: "✅ *DOWNLOADED BY SALMAN KHAN*"
                              }
                            : {
                                  video: { url: mediaUrl },
                                  caption: "✅ *DOWNLOADED BY SALMAN KHAN*"
                              },
                        { quoted: message }
                    );
                    console.log("[IG] sent via url fallback");
                }

                sent++;
                await new Promise(r => setTimeout(r, 1200));
            } catch (err) {
                console.error("[IG] Failed to send media:", err);
            }
        }

        if (sent === 0) {
            throw new Error(
                "No supported media could be sent. Inspect the raw response in terminal."
            );
        }

        await sock.sendMessage(chatId, {
            react: { text: "✅", key: message.key }
        });

        // TikTok ki tarah: sirf mukammal bar, "Downloaded" lafz nahi
        await setStatus("[██████████] 100%");

        console.log(`[IG] Success. Sent ${sent} media item(s).`);
        console.log("==========================================\n");

    } catch (err) {
        stopProgress();
        console.error("[IG] COMMAND ERROR:", err);
        console.error("[IG] Stack:", err?.stack);

        // Chat saaf rakho: bara error paragraph nahi — sirf ek
        // line ka fail note status mein (delete bhi nahi hota),
        // asal wajah logs mein hai
        await setStatus("❌ *Download failed*");

        try {
            await sock.sendMessage(chatId, {
                react: { text: "❌", key: message.key }
            });
        } catch {}
    }
}

module.exports = instagramCommand;
