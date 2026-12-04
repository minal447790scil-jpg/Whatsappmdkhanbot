// lib/patchBaileysStatus.js
// -----------------------------------------------------------------------------
// WhatsApp ne (Nov 2026 se) contacts ke STATUS ko normal <message> ki jagah
// top-level <status> stanza mein bhejna shuru kiya. Baileys 7.0.0-rc14 mein is
// stanza ka handler hi nahi hai, is liye:
//   - status kabhi messages.upsert (status@broadcast) tak nahi pahunchta
//     => antidelete ke liye status save hi nahi hota
//   - stanza ack na hone par ~50 min baad WhatsApp stream band kar deta hai
// Ye file Baileys ki messages-recv.js mein ek chhota handler jorti hai
// (Baileys PR #2866 / issue #2903 ki soch ke mutabiq). Har start par chalti hai,
// dobara chalane se kuch double nahi hota, aur kuch na mile to bot ko nahi todti.
// -----------------------------------------------------------------------------
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const MARK = 'PATCH-STATUS-STANZA';

const SNIPPET = `
    // ${MARK}: <status> stanza ko handleMessage se guzaro (<enc> ho to), warna sirf ack.
    try {
        let __statusLogs = 0;
        ws.on('CB:status', (node) => {
            try {
                const hasEnc = Array.isArray(node.content) && node.content.some((c) => c && c.tag === 'enc');
                if (__statusLogs++ < 20) console.log('[STATUS-PATCH] <status> stanza aaya | from:', node.attrs && node.attrs.from, '| enc:', hasEnc);
                if (hasEnc) {
                    processNode('message', node, 'processing status stanza', handleMessage);
                } else {
                    Promise.resolve(sendMessageAck(node)).catch(() => {});
                }
            } catch (e) {
                console.log('[STATUS-PATCH] error:', e && e.message);
                try { Promise.resolve(sendMessageAck(node)).catch(() => {}); } catch (_) {}
            }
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

        const src = fs.readFileSync(file, 'utf8');
        if (src.includes(MARK)) return console.log('[STATUS-PATCH] pehle se laga hua hai');
        if (/['"]CB:status['"]/.test(src)) return console.log('[STATUS-PATCH] Baileys mein CB:status handler pehle se hai, skip');

        const m = /ws\.on\(\s*['"]CB:receipt['"]/.exec(src) || /ws\.on\(\s*['"]CB:notification['"]/.exec(src);
        if (!m) return console.log('[STATUS-PATCH] anchor nahi mila (Baileys ka code alag hai), skip');

        // Sirf apne snippet ki syntax check (baqi file ESM/CJS kuch bhi ho sakti hai)
        try { new vm.Script('(function(){' + SNIPPET + '})'); }
        catch (e) { return console.log('[STATUS-PATCH] snippet syntax error:', e.message); }

        const out = src.slice(0, m.index) + SNIPPET.trimStart() + '\n    ' + src.slice(m.index);
        const backup = file + '.orig';
        if (!fs.existsSync(backup)) fs.writeFileSync(backup, src);
        fs.writeFileSync(file, out);
        console.log('[STATUS-PATCH] laga diya:', file);
    } catch (e) {
        console.log('[STATUS-PATCH] patch fail (bot chalta rahega):', e && e.message);
    }
}

apply();
module.exports = { apply };
