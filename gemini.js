const { GoogleGenAI } = require('@google/genai');
const { buildSystemPrompt } = require('./prompt');

// تخزين محادثات كل شخص في الذاكرة (آخر 10 رسائل فقط للحفاظ على الرام أقل من 512MB)
const chatHistories = new Map();
const MAX_HISTORY = 10;

let runtimeApiKey = (process.env.GEMINI_API_KEY || '').trim().replace(/^["']|["']$/g, '');

function setApiKey(newKey) {
  runtimeApiKey = (newKey || '').trim().replace(/^["']|["']$/g, '');
}

function getKeyStatus() {
  if (!runtimeApiKey) {
    return { configured: false, validFormat: false, message: 'مفتاح GEMINI_API_KEY غير موجود' };
  }
  const looksLikeGemini = runtimeApiKey.startsWith('AIza');
  return {
    configured: true,
    validFormat: looksLikeGemini,
    prefix: runtimeApiKey.slice(0, 6) + '...',
    message: looksLikeGemini
      ? 'المفتاح مضبوط بصيغة جيميناي الصحيحة'
      : 'تنبيه: المفتاح لا يبدأ بـ AIza، تأكد إنه مفتاح Google AI Studio مش OpenAI'
  };
}

function getClient() {
  if (!runtimeApiKey) {
    throw new Error('مفتاح GEMINI_API_KEY مش متضاف. ضيفه في إعدادات الاستضافة أو من لوحة التحكم.');
  }
  return new GoogleGenAI({ apiKey: runtimeApiKey });
}

function appendHistory(chatId, role, text) {
  if (!chatHistories.has(chatId)) {
    chatHistories.set(chatId, []);
  }
  const history = chatHistories.get(chatId);
  history.push({ role, parts: [{ text }] });
  if (history.length > MAX_HISTORY) {
    history.splice(0, history.length - MAX_HISTORY);
  }
}

/**
 * توليد رد ذكي ومختصر من جيميناي (يدعم النص + الصوت + الصور)
 */
async function generateReply({ chatId, text, mediaBuffer, mimeType, isAlaa }) {
  const ai = getClient();
  const systemInstruction = buildSystemPrompt({
    ownerName: process.env.OWNER_NAME || 'صاحب الرقم',
    isAlaa
  });

  const userParts = [];

  if (mediaBuffer && mimeType) {
    userParts.push({
      inlineData: {
        data: mediaBuffer.toString('base64'),
        mimeType
      }
    });
  }

  const cleanText = (text || '').trim();
  if (cleanText) {
    userParts.push({ text: cleanText });
  } else if (mimeType?.startsWith('audio/')) {
    userParts.push({ text: 'اسمع الرسالة الصوتية دي ورد عليها باختصار بالمصري.' });
  } else if (mimeType?.startsWith('image/')) {
    userParts.push({ text: 'شوف الصورة دي وعلق عليها أو جاوب باختصار بالمصري.' });
  }

  const history = chatHistories.get(chatId) || [];
  const contents = [...history, { role: 'user', parts: userParts }];

  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash',
    contents,
    config: {
      systemInstruction,
      temperature: 0.7,
      maxOutputTokens: 250
    }
  });

  const replyText = (response.text || '').trim() || 'تمام، وصلتني رسالتك.';

  // نحفظ النص فقط في الذاكرة لتوفير الرام
  const historyNote = cleanText || (mimeType?.startsWith('audio/') ? '[رسالة صوتية]' : '[صورة]');
  appendHistory(chatId, 'user', historyNote);
  appendHistory(chatId, 'model', replyText);

  return replyText;
}

module.exports = { generateReply, setApiKey, getKeyStatus };
