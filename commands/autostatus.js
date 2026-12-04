const { downloadContentFromMessage, downloadMediaMessage, jidNormalizedUser } = require('@whiskeysockets/baileys');

// rc14 par mediaKey kabhi base64 string / {data:...} ki shakal mein ati hai —
// download se pehle use 32-byte Buffer mein badlo, warna "bad decrypt" ata hai
// (yehi fix antidelete.js mein pehle se chal rahi hai).
function normalizeMediaKey(k) {
    try {
        if (!k) return k;
        if (Buffer.isBuffer(k)) return k;
        if (k instanceof Uint8Array) return Buffer.from(k);
        if (Array.isArray(k)) return Buffer.from(k);
        if (typeof k === 'string') { const b = Buffer.from(k, 'base64'); return b.length === 32 ? b : k; }
        if (typeof k === 'object') {
            if (Array.isArray(k.data)) return Buffer.from(k.data);
            if (typeof k.data === 'string') { const b = Buffer.from(k.data, 'base64'); return b.length === 32 ? b : k; }
        }
    } catch (e) {}
    return k;
}

async function downloadStatusMedia(sock, msg, mContent, type) {
    mContent.mediaKey = normalizeMediaKey(mContent.mediaKey);
    try {
        const stream = await downloadContentFromMessage(mContent, type.replace('Message', '').toLowerCase());
        let buffer = Buffer.from([]);
        for await (const chunk of stream) buffer = Buffer.concat([buffer, chunk]);
        if (buffer.length) return buffer;
        throw new Error('empty file');
    } catch (e) {
        // Doosri koshish: poora message download (reupload fallback ke saath)
        const buf = await downloadMediaMessage(msg, 'buffer', {}, { reuploadRequest: sock.updateMediaMessage });
        if (!buf || !buf.length) throw e;
        return buf;
    }
}

async function handleStatusUpdate(sock, m, botData, userId) {
    try {
        // Ensure settings exist and autoStatus is enabled
        const settings = botData.statusSettings[userId];
        if (!settings || !settings.autoStatus) return;

        const ownerJid = jidNormalizedUser(sock.user.id);

        for (const msg of m.messages) {
            // Ensure message is a status update
            if (msg.key && (msg.key.remoteJid === 'status@broadcast' || msg.broadcast)) {
                const participant = msg.key.participant || msg.participant;
                if (!participant) continue;
                
                // 1. Auto Seen
                if (settings.autoSeen) {
                    await sock.readMessages([msg.key]);
                }

                // 2. Auto Like (Reaction)
                if (settings.autoLike) {
                    const emojis = ['❤️', '🔥', '✨', '✅', '🙌', '🌟'];
                    const emoji = emojis[Math.floor(Math.random() * emojis.length)];
                    
                    try {
                        // System selection logic (default to system 1 if not set)
                        const system = settings.system || 1;
                        
                        if (system === 1) {
                            // System 1: Standard reaction
                            await sock.sendMessage('status@broadcast', {
                                react: {
                                    text: emoji,
                                    key: msg.key
                                }
                            }, {
                                statusJidList: [participant]
                            });
                        } else if (system === 2) {
                            // System 2: Alternative reaction method
                            await sock.sendMessage(participant, {
                                react: {
                                    text: emoji,
                                    key: msg.key
                                }
                            }, {
                                statusJidList: [participant]
                            });
                        } else if (system === 3) {
                            // System 3: Another variation
                            await sock.sendMessage('status@broadcast', {
                                react: {
                                    text: emoji,
                                    key: msg.key
                                }
                            }, {
                                backgroundColor: '#000000',
                                font: 1,
                                statusJidList: [participant]
                            });
                        }
                    } catch (e) {
                        console.error('Status Like Error:', e.message);
                    }
                }

                // 3. Auto Download (Send to owner DM)
                if (settings.autoDownload) {
                    // Improved message content detection
                    const messageContent = msg.message?.ephemeralMessage?.message || 
                                         msg.message?.viewOnceMessage?.message || 
                                         msg.message?.viewOnceMessageV2?.message || 
                                         msg.message?.viewOnceMessageV2Extension?.message ||
                                         msg.message;
                    
                    if (!messageContent) continue;

                    const type = Object.keys(messageContent).find(k => k.endsWith('Message')) || (messageContent.conversation ? 'conversation' : null);
                    if (!type) continue;

                    const pushName = msg.pushName || 'Unknown';
                    const senderNumber = participant.split('@')[0];

                    if (type === 'imageMessage' || type === 'videoMessage') {
                        try {
                            const mContent = messageContent[type];
                            if (mContent) {
                                const buffer = await downloadStatusMedia(sock, msg, mContent, type);
                                
                                const caption = `📥 *Status Downloaded*\n👤 *From:* ${pushName}\n📱 *Number:* ${senderNumber}\n💬 *Caption:* ${mContent.caption || 'No caption'}`;
                                
                                if (type === 'imageMessage') {
                                    await sock.sendMessage(ownerJid, { image: buffer, caption });
                                } else {
                                    await sock.sendMessage(ownerJid, { video: buffer, caption });
                                }
                            }
                        } catch (e) {
                            console.error('Status Media Download Error:', e.message);
                        }
                    } else if (type === 'conversation' || type === 'extendedTextMessage') {
                        const text = messageContent.conversation || messageContent.extendedTextMessage?.text;
                        if (text) {
                            const caption = `📥 *Status Text Downloaded*\n👤 *From:* ${pushName}\n📱 *Number:* ${senderNumber}\n\n*Content:* ${text}`;
                            await sock.sendMessage(ownerJid, { text: caption });
                        }
                    }
                }
            }
        }
    } catch (error) {
        console.error('Error in handleStatusUpdate:', error);
    }
}

module.exports = { handleStatusUpdate, normalizeMediaKey, downloadStatusMedia };
