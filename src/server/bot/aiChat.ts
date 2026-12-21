import { GoogleGenAI } from '@google/genai';

const DEFAULT_MODEL = 'gemini-helium';
const MAX_STORED_TURNS = 8;
const SESSION_TTL_MS = 30 * 60_000;
const MAX_SESSIONS = 200;

interface ChatTurnRecord {
  userText: string;
  assistantSteps: unknown[];
}

interface ChatSession {
  key: string;
  turns: ChatTurnRecord[];
  updatedAt: number;
}

const chatSessions = new Map<string, ChatSession>();

function getGeminiApiKey(): string {
  return (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
}

function createGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 60_000,
      headers: { 'User-Agent': 'aistudio-build' },
    },
  });
}

function makeSessionKey(waJid: string, waPhone: string): string {
  return `${waJid}|${waPhone || 'anon'}`;
}

function cleanupExpiredSessions(): void {
  const now = Date.now();
  for (const [k, s] of chatSessions.entries()) {
    if (now - s.updatedAt > SESSION_TTL_MS) {
      chatSessions.delete(k);
    }
  }
  if (chatSessions.size > MAX_SESSIONS) {
    const sorted = Array.from(chatSessions.values()).sort((a, b) => a.updatedAt - b.updatedAt);
    const excess = chatSessions.size - MAX_SESSIONS;
    for (let i = 0; i < excess; i += 1) {
      chatSessions.delete(sorted[i].key);
    }
  }
}

export function resetAiChatSession(waJid: string, waPhone: string): boolean {
  return chatSessions.delete(makeSessionKey(waJid, waPhone));
}

export function getAiChatTurnCount(waJid: string, waPhone: string): number {
  const key = makeSessionKey(waJid, waPhone);
  const s = chatSessions.get(key);
  if (!s) return 0;
  if (Date.now() - s.updatedAt > SESSION_TTL_MS) {
    chatSessions.delete(key);
    return 0;
  }
  return s.turns.length;
}

export interface AiChatReplyResult {
  reply: string;
  model: string;
  turnCount: number;
}

export async function sendAiChatMessage(params: {
  waJid: string;
  waPhone: string;
  prompt: string;
  imageBuffer?: Buffer | null;
  imageMimeType?: string;
}): Promise<AiChatReplyResult> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY belum diatur di server. Silakan atur API key di panel Settings > Secrets terlebih dahulu.',
    );
  }

  const prompt = params.prompt.trim().slice(0, 4000);
  if (!prompt) {
    throw new Error('Pertanyaan untuk AI tidak boleh kosong.');
  }

  cleanupExpiredSessions();
  const key = makeSessionKey(params.waJid, params.waPhone);
  const existing = chatSessions.get(key);
  const priorTurns =
    existing && Date.now() - existing.updatedAt <= SESSION_TTL_MS
      ? existing.turns.slice(-MAX_STORED_TURNS)
      : [];

  const systemInstruction =
    'Kamu adalah asisten AI pintar di dalam bot WhatsApp & Telegram BAXDEV. ' +
    'Jawab dalam Bahasa Indonesia yang jelas, ramah, ringkas, dan mudah dibaca di chat (gunakan format teks sederhana WhatsApp seperti *tebal* bila perlu).';

  const currentContent: Array<Record<string, unknown>> = [];
  if (params.imageBuffer && params.imageBuffer.length > 0) {
    currentContent.push({
      type: 'image',
      mime_type: params.imageMimeType || 'image/jpeg',
      data: params.imageBuffer.toString('base64'),
    });
  }
  currentContent.push({
    type: 'text',
    text: prompt,
  });

  const inputPayload =
    priorTurns.length > 0
      ? [
          ...priorTurns.flatMap((t) => [
            { type: 'user_input', content: [{ type: 'text', text: t.userText }] },
            ...t.assistantSteps,
          ]),
          { type: 'user_input', content: currentContent },
        ]
      : params.imageBuffer && params.imageBuffer.length > 0
        ? currentContent
        : prompt;

  const ai = createGeminiClient(apiKey);
  let interaction: {
    output_text?: string;
    steps?: unknown[];
  };

  try {
    interaction = await ai.interactions.create({
      model: DEFAULT_MODEL,
      input: inputPayload as Parameters<typeof ai.interactions.create>[0]['input'],
      system_instruction: systemInstruction,
      store: false,
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    if (/free tier is not available|set up billing|paid tier|billing/i.test(rawMsg)) {
      throw new Error(
        'Project Gemini API ini tidak memiliki akses free tier (403). Aktifkan billing/paid tier di Google AI Studio (https://aistudio.google.com/billing).',
      );
    }
    if (/API_KEY_INVALID|PERMISSION_DENIED|403|401/i.test(rawMsg)) {
      throw new Error(
        'API key AI tidak valid atau tidak memiliki izin. Silakan periksa GEMINI_API_KEY di panel Settings > Secrets.',
      );
    }
    if (/RESOURCE_EXHAUSTED|429/i.test(rawMsg)) {
      throw new Error(
        'Kuota AI sedang penuh (429). Coba lagi sebentar atau periksa tier API key di Settings > Secrets.',
      );
    }
    throw new Error(`Gagal menghubungi layanan AI: ${rawMsg.slice(0, 180)}`);
  }

  const replyText = (interaction.output_text || '').trim();
  if (!replyText) {
    throw new Error('AI tidak mengembalikan jawaban teks untuk pesan ini.');
  }

  const nextTurns: ChatTurnRecord[] = [
    ...priorTurns,
    {
      userText: prompt,
      assistantSteps: Array.isArray(interaction.steps) ? interaction.steps : [],
    },
  ].slice(-MAX_STORED_TURNS);

  chatSessions.set(key, {
    key,
    turns: nextTurns,
    updatedAt: Date.now(),
  });

  return {
    reply: replyText,
    model: DEFAULT_MODEL,
    turnCount: nextTurns.length,
  };
}
