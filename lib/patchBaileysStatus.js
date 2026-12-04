// lib/patchBaileysStatus.js  (v2 — research ke baad behtar kiya gaya)
// -----------------------------------------------------------------------------
// WhatsApp ne contacts ke STATUS ko normal <message> ki jagah top-level
// <status> stanza mein bhejna shuru kiya (Baileys issue #2858: pehla case
// 2026-09-28, server-side gradual rollout — kuch accounts par ye hota hai,
// kuch par purana tareeqa chalta hai). Baileys 7.0.0-rc14 mein is stanza ka
// handler hi nahi hai, is liye status kabhi messages.upsert tak nahi
// pahunchta => antidelete ke liye status save hi nahi hota.
//
// v2 mein research se mili teen behtariyan:
//  1. <enc> wala stanza processNode('status', ...) se handleMessage ko jata
//     hai (ordered queue — sender-key (pkmsg) aur content (skmsg) ki race
//     nahi hoti), aur offlineNodeProcessor ke map mein bhi ['status',
//     handleMessage] jora gaya hai taake disconnect ke doran aye hue
//     (offline) status bhi process hon.
//  2. Processing ke baad EXACTLY EK plain ack bheja jata hai. handleMessage
//     kamyabi par sirf receipt bhejta hai, ack nahi — ack ke baghair stanza
//     pending rehta hai: baar baar redelivery aur ~50 minute par stream
//     error (yehi issue #2858 ki asal alamat thi). buildAckStanza class ko
//     node.tag se leta hai, to ye ack class="status" hi banega.
//  3. Newsletter ke <status> stanza decode nahi hote (sirf ack) — wo channel
//     updates hain, kisi ka status nahi.
//
// PR #2866 / #2883 sirf ack-only hain (status ka content phenk dete hain);
// decode wala tareeqa issue #2903 aur OpenWA ke production patch se liya
// gaya hai. Har start par chalti hai, dobara chalane se kuch double nahi
// hota, aur kuch na mile to bot ko nahi todti.
// -----------------------------------------------------------------------------
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const MARK = 'PATCH-STATUS-STANZA';

const SNIPPET = `
    // ${MARK}: <status> stanza ko handleMessage se guzaro (<enc> ho to), phir ek plain ack.
    try {
        let __statusLogs = 0;
        ws.on('CB:status', (node) => {
            (async () => {
                try {
                    const from = (node.attrs && node.attrs.from) || '';
                    const hasEnc = Array.isArray(node.content) && node.content.some((c) => c && c.tag === 'enc');
                    if (__statusLogs++ < 20) console.log('[STATUS-PATCH] <status> stanza aaya | from:', from, '| part:', (node.attrs && node.attrs.participant) || '-', '| enc:', hasEnc);
                    if (hasEnc && !from.includes('@newsletter')) {
                        await processNode('status', node, 'processing status stanza', handleMessage);
                    }
                    await Promise.resolve(sendMessageAck(node)).catch(() => {});
                } catch (e) {
                    console.log('[STATUS-PATCH] error:', e && e.message);
                    try { await Promise.resolve(sendMessageAck(node)).catch(() => {}); } catch (_) {}
                }
            })();
        });
    } catch (e) { console.log('[STATUS-PATCH] setup error:', e && e.message); }
`;

function findPkgDir() {
    let entry;
    try { entry = require.resolve('@whiskeysockets/baileys'); } catch (e) { return null; }
    let dir = path.dirname(entry);
    for (let i = 0; i < 6; i++) {
        const pj = path.join(dir, 'package.json');
        if (fs.existsSync(pj)) {
            try {
                if (JSON.parse(fs.readFileSync(pj, 'utf8')).name === '@whiskeysockets/baileys') return dir;
            } catch (e) {}
        }
        const up = path.dirname(dir);
        if (up === dir) break;
        dir = up;
    }
    return null;
}

function apply() {
    try {
        const dir = findPkgDir();
        if (!dir) return console.log('[STATUS-PATCH] baileys folder nahi mila, skip');
        const file = path.join(dir, 'lib', 'Socket', 'messages-recv.js');
        if (!fs.existsSync(file)) return console.log('[STATUS-PATCH] messages-recv.js nahi mili, skip');

        let src = fs.readFileSync(file, 'utf8');
        if (src.includes(MARK)) return console.log('[STATUS-PATCH] pehle se laga hua hai');
        if (/['"]CB:status['"]/.test(src)) return console.log('[STATUS-PATCH] Baileys mein CB:status handler pehle se hai, skip');

        const m = /ws\.on\(\s*['"]CB:receipt['"]/.exec(src) || /ws\.on\(\s*['"]CB:notification['"]/.exec(src);
        if (!m) return console.log('[STATUS-PATCH] anchor nahi mila (Baileys ka code alag hai), skip');

        // Sirf apne snippet ki syntax check (baqi file ESM/CJS kuch bhi ho sakti hai)
        try { new vm.Script('(function(){' + SNIPPET + '})'); }
        catch (e) { return console.log('[STATUS-PATCH] snippet syntax error:', e.message); }

        // Offline queue ke map mein 'status' ki entry (disconnect ke doran aye status ke liye)
        const mapAnchor = "['notification', handleNotification]";
        if (src.includes(mapAnchor) && !src.includes("['status', handleMessage]")) {
            src = src.replace(mapAnchor, mapAnchor + ",\n        ['status', handleMessage]");
            console.log('[STATUS-PATCH] offline map mein status entry jor di');
        }

        const at = /ws\.on\(\s*['"]CB:receipt['"]/.exec(src) || /ws\.on\(\s*['"]CB:notification['"]/.exec(src);
        const out = src.slice(0, at.index) + SNIPPET.trimStart() + '\n    ' + src.slice(at.index);
        const backup = file + '.orig';
        if (!fs.existsSync(backup)) fs.writeFileSync(backup, src);
        fs.writeFileSync(file, out);
        console.log('[STATUS-PATCH] laga diya (v2):', file);
    } catch (e) {
        console.log('[STATUS-PATCH] patch fail (bot chalta rahega):', e && e.message);
    }
}

apply();
module.exports = { apply };
