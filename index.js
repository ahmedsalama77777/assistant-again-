require('dotenv').config();
const express = require('express');
const pino = require('pino');
const QRCode = require('qrcode');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion
} = require('@whiskeysockets/baileys');

const { generateReply, setApiKey, getKeyStatus } = require('./gemini');

const app = express();
app.use(express.json());

let latestQR = null;
let connectionStatus = 'جاري التشغيل...';
let connectedPhone = null;

// لوحة تحكم بسيطة على الويب لمسح QR كود ومتابعة الحالة
app.get('/', async (req, res) => {
  const keyInfo = getKeyStatus();
  let qrHtml = '';

  if (latestQR) {
    const qrDataUrl = await QRCode.toDataURL(latestQR);
    qrHtml = `
      <div style="margin:20px 0;">
        <p>افتح واتساب على موبايلك &larr; الأجهزة المرتبطة &larr; ربط جهاز، وامسح الكود:</p>
        <img src="${qrDataUrl}" alt="WhatsApp QR Code" style="width:260px;height:260px;border:2px solid #25D366;border-radius:12px;" />
      </div>`;
  }

  res.send(`<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="refresh" content="10" />
  <title>مساعد - بوت الواتساب</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #0f172a; color: #f8fafc; text-align: center; padding: 30px 15px; }
    .card { max-width: 480px; margin: 0 auto; background: #1e293b; padding: 24px; border-radius: 16px; box-shadow: 0 10px 25px rgba(0,0,0,0.3); }
    .badge { display: inline-block; padding: 6px 14px; border-radius: 999px; font-weight: bold; background: #334155; margin: 8px 0; }
    .ok { background: #166534; color: #dcfce7; }
    .warn { background: #991b1b; color: #fee2e2; }
  </style>
</head>
<body>
  <div class="card">
    <h2>مساعد الواتساب الذكي</h2>
    <div class="badge ${connectedPhone ? 'ok' : ''}">الحالة: ${connectionStatus}</div>
    ${connectedPhone ? `<p>الرقم المتصل: <b>${connectedPhone}</b></p>` : ''}
    <div class="badge ${keyInfo.validFormat ? 'ok' : 'warn'}">مفتاح جيميناي: ${keyInfo.message}</div>
    ${qrHtml}
    <p style="font-size:12px;color:#94a3b8;margin-top:20px;">الصفحة بتتحدث تلقائياً كل 10 ثواني</p>
  </div>
</body>
</html>`);
});

// نقطة فحص سريعة للاستضافة (Health Check)
app.get('/health', (req, res) => {
  res.json({ status: 'ok', whatsapp: connectionStatus, key: getKeyStatus() });
});

// لتحديث المفتاح مؤقتاً عبر API لو احتجت
app.post('/set-key', (req, res) => {
  const adminPin = process.env.ADMIN_PIN || '1234';
  if (req.body?.pin !== adminPin) {
    return res.status(403).json({ error: 'PIN غير صحيح' });
  }
  setApiKey(req.body?.apiKey);
  res.json({ ok: true, key: getKeyStatus() });
});

async function startWhatsApp() {
  const { state, saveCreds } = await useMultiFileAuthState('./auth_info');
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: true,
    browser: ['Mosaed Bot', 'Chrome', '1.0.0']
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      latestQR = qr;
      connectionStatus = 'في انتظار مسح QR كود';
      console.log('تم إنشاء QR كود جديد - افتح رابط الموقع لمسحه.');
    }

    if (connection === 'open') {
      latestQR = null;
      connectedPhone = sock.user?.id?.split(':')[0] || 'متصل';
      connectionStatus = 'متصل وشغال';
      console.log('تم الاتصال بواتساب بنجاح:', connectedPhone);
    }

    if (connection === 'close') {
      connectedPhone = null;
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
      connectionStatus = shouldReconnect ? 'انقطع الاتصال، جاري إعادة المحاولة...' : 'تم تسجيل الخروج';
      if (shouldReconnect) {
        setTimeout(startWhatsApp, 4000);
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      try {
        if (!msg.message || msg.key.fromMe) continue;

        const chatId = msg.key.remoteJid;
        if (!chatId || chatId === 'status@broadcast') continue;

        const isGroup = chatId.endsWith('@g.us');
        if (isGroup && process.env.REPLY_IN_GROUPS !== 'true') continue;

        // استخراج النص من الرسالة
        const text =
          msg.message.conversation ||
          msg.message.extendedTextMessage?.text ||
          msg.message.imageMessage?.caption ||
          '';

        // استخراج الصوت أو الصورة لو موجودين
        let mediaBuffer = null;
        let mimeType = null;

        if (msg.message.audioMessage) {
          mediaBuffer = await downloadMediaMessage(msg, 'buffer', {});
          mimeType = msg.message.audioMessage.mimetype || 'audio/ogg; codecs=opus';
        } else if (msg.message.imageMessage) {
          mediaBuffer = await downloadMediaMessage(msg, 'buffer', {});
          mimeType = msg.message.imageMessage.mimetype || 'image/jpeg';
        }

        if (!text && !mediaBuffer) continue;

        // التحقق هل المرسل هي آلاء
        const alaaPhone = (process.env.ALAA_PHONE || '').replace(/\D/g, '');
        const senderPhone = chatId.split('@')[0].replace(/\D/g, '');
        const pushName = (msg.pushName || '').trim();
        const isAlaa =
          (alaaPhone && senderPhone.endsWith(alaaPhone)) ||
          pushName.includes('آلاء') ||
          pushName.toLowerCase().includes('alaa');

        await sock.sendPresenceUpdate('composing', chatId);

        const reply = await generateReply({
          chatId,
          text,
          mediaBuffer,
          mimeType,
          isAlaa
        });

        await sock.sendMessage(chatId, { text: reply }, { quoted: msg });
      } catch (err) {
        console.error('خطأ أثناء الرد:', err.message);
      }
    }
  });
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`سيرفر مساعد شغال على بورت ${PORT}`);
  startWhatsApp().catch((err) => console.error('خطأ في تشغيل واتساب:', err));
});
