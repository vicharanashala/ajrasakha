import axios from 'axios';
import { appConfig } from '#root/config/app.js';

const SARVAM_TO_BODHAN_LANG: Record<string, string> = {
  'en-in': 'en',
  'hi-in': 'hi',
  'mr-in': 'mr',
  'te-in': 'te',
  'ta-in': 'ta',
  'kn-in': 'kn',
  'bn-in': 'bn',
  'gu-in': 'gu',
  'ml-in': 'ml',
  'pa-in': 'pa',
  'od-in': 'or',
  'or-in': 'or',
  'as-in': 'as',
  'ur-in': 'ur',
  'sa-in': 'sa',
  'ne-in': 'ne',
  'kok-in': 'kok',
  'ks-in': 'ks',
  'doi-in': 'doi',
  'mai-in': 'mai',
  'mni-in': 'mni',
  'sat-in': 'sat',
  'sd-in': 'sd',
  'brx-in': 'brx',
};

const BODHAN_TO_ACC_LANG: Record<string, string> = {
  en: 'en-IN',
  hi: 'hi-IN',
  mr: 'mr-IN',
  te: 'te-IN',
  ta: 'ta-IN',
  kn: 'kn-IN',
  bn: 'bn-IN',
  gu: 'gu-IN',
  ml: 'ml-IN',
  pa: 'pa-IN',
  or: 'od-IN',
  as: 'as-IN',
  ur: 'ur-IN',
  sa: 'sa-IN',
  ne: 'ne-IN',
  kok: 'kok-IN',
  ks: 'ks-IN',
  doi: 'doi-IN',
  mai: 'mai-IN',
  mni: 'mni-IN',
  sat: 'sat-IN',
  sd: 'sd-IN',
  brx: 'brx-IN',
  bhb: 'bhb',
  bho: 'bho',
};

/**
 * Converts an ACC/BCP-47 language code (e.g. "hi-IN", "od-IN") to Bodhan AI's ISO code (e.g. "hi", "or").
 */
export function toBodhanLangCode(code?: string | null): string | undefined {
  if (!code) return undefined;
  const normalized = code.trim().toLowerCase();
  if (!normalized || normalized === 'auto' || normalized === 'unknown') return undefined;
  if (SARVAM_TO_BODHAN_LANG[normalized]) return SARVAM_TO_BODHAN_LANG[normalized];
  const base = normalized.split('-')[0];
  if (base === 'od') return 'or';
  return base || undefined;
}

/**
 * Converts a Bodhan AI ISO language code (e.g. "or", "hi") back to ACC's internal "*-IN" format.
 */
export function fromBodhanLangCode(code?: string | null): string {
  if (!code) return 'unknown';
  const normalized = code.trim().toLowerCase();
  if (!normalized || normalized === 'auto' || normalized === 'unknown') return 'unknown';
  if (BODHAN_TO_ACC_LANG[normalized]) return BODHAN_TO_ACC_LANG[normalized];
  if (normalized.includes('-')) {
    const base = normalized.split('-')[0];
    return BODHAN_TO_ACC_LANG[base] || code;
  }
  return code;
}

/**
 * Detects ACC "*-IN" language code from Unicode character blocks with an optional hint.
 */
export function detectLanguageFromText(text: string, hint?: string | null): string {
  const clean = text?.trim();
  if (!clean) return hint && hint !== 'unknown' && hint !== 'auto' ? hint : 'unknown';

  const normalizedHint = hint && hint !== 'unknown' && hint !== 'auto' ? fromBodhanLangCode(hint) : undefined;

  if (/[\u0900-\u097F]/.test(clean)) {
    if (normalizedHint === 'mr-IN' || /[\u0933]/.test(clean)) return 'mr-IN';
    if (
      normalizedHint &&
      ['hi-IN', 'mr-IN', 'sa-IN', 'ne-IN', 'mai-IN', 'kok-IN', 'doi-IN', 'brx-IN'].includes(normalizedHint)
    ) {
      return normalizedHint;
    }
    return 'hi-IN';
  }
  if (/[\u0980-\u09FF]/.test(clean)) {
    if (normalizedHint === 'as-IN' || /[\u09F0\u09F1]/.test(clean)) return 'as-IN';
    return 'bn-IN';
  }
  if (/[\u0A00-\u0A7F]/.test(clean)) return 'pa-IN';
  if (/[\u0A80-\u0AFF]/.test(clean)) return 'gu-IN';
  if (/[\u0B00-\u0B7F]/.test(clean)) return 'od-IN';
  if (/[\u0B80-\u0BFF]/.test(clean)) return 'ta-IN';
  if (/[\u0C00-\u0C7F]/.test(clean)) return 'te-IN';
  if (/[\u0C80-\u0CFF]/.test(clean)) return 'kn-IN';
  if (/[\u0D00-\u0D7F]/.test(clean)) return 'ml-IN';
  if (/[\u0600-\u06FF]/.test(clean)) {
    if (normalizedHint && ['ur-IN', 'ks-IN', 'sd-IN'].includes(normalizedHint)) return normalizedHint;
    return 'ur-IN';
  }

  if (!/[\u0900-\u0D7F\u0600-\u06FF]/.test(clean)) {
    return 'en-IN';
  }

  return normalizedHint || 'unknown';
}

export interface BodhanTranscriptionResult {
  text: string;
  detectedLanguage: string;
}

export class BodhanService {
  private static getBaseUrl(): string {
    return (appConfig.bodhan.baseUrl || 'https://api.bodhan.ai').replace(/\/+$/, '');
  }

  private static getSttApiKey(): string {
    return appConfig.bodhan.sttApiKey || '';
  }

  private static getTranslateApiKey(): string {
    return appConfig.bodhan.translateApiKey || '';
  }

  /**
   * Transcribes a WAV/FLAC/OGG/MP3 audio buffer via Bodhan AI (POST /v1/audio/transcriptions).
   * Audio must be <= 30 seconds per request.
   */
  static async transcribeAudio(
    audioBuffer: Buffer,
    options?: {
      filename?: string;
      mimeType?: string;
      languageHint?: string;
      timeoutMs?: number;
    },
  ): Promise<BodhanTranscriptionResult> {
    const apiKey = this.getSttApiKey();
    if (!apiKey) {
      throw new Error('BODHAN_STT_API_KEY is not configured');
    }

    const filename = options?.filename || 'audio.wav';
    const mimeType = options?.mimeType || 'audio/wav';
    const bodhanLang = toBodhanLangCode(options?.languageHint);

    const formData = new FormData();
    const blob = new Blob([new Uint8Array(audioBuffer)], { type: mimeType });
    formData.append('file', blob, filename);
    formData.append('model', 'indic-transcribe');
    if (bodhanLang) {
      formData.append('language', bodhanLang);
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), options?.timeoutMs ?? 15000);

    try {
      const response = await fetch(`${this.getBaseUrl()}/v1/audio/transcriptions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
        body: formData,
        signal: controller.signal,
      });

      if (!response.ok) {
        const errText = await response.text().catch(() => response.statusText);
        throw new Error(`Bodhan STT API error (${response.status}): ${errText}`);
      }

      const data = (await response.json()) as { text?: string; transcript?: string; language?: string; language_code?: string };
      const text = (data.text || data.transcript || '').trim();
      const rawLang = data.language_code || data.language;
      const detectedLanguage = rawLang
        ? fromBodhanLangCode(rawLang)
        : detectLanguageFromText(text, options?.languageHint);

      return { text, detectedLanguage };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Translates text via Bodhan AI (POST /translate, indic-translate model).
   */
  static async translateText(
    text: string,
    targetLang: string,
    sourceLang?: string,
    timeoutMs = 15000,
  ): Promise<string> {
    const cleanText = text.trim();
    if (!cleanText) return '';

    const apiKey = this.getTranslateApiKey();
    if (!apiKey) {
      throw new Error('BODHAN_TRANSLATE_API_KEY is not configured');
    }

    const targetCode = toBodhanLangCode(targetLang) || targetLang;
    const sourceCode = toBodhanLangCode(sourceLang);

    const payload: Record<string, string> = {
      text: cleanText,
      target_language: targetCode,
    };
    if (sourceCode) {
      payload.source_language = sourceCode;
    }

    const response = await axios.post(`${this.getBaseUrl()}/translate`, payload, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      timeout: timeoutMs,
    });

    const translated =
      response.data?.translated_text ??
      response.data?.translation ??
      response.data?.text ??
      response.data?.data?.translated_text;

    if (typeof translated !== 'string' || !translated.trim()) {
      throw new Error('Bodhan Translate API returned empty translation');
    }

    return translated.trim();
  }
}
