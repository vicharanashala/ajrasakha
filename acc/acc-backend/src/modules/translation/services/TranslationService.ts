import { injectable } from 'inversify';
import { BadRequestError, InternalServerError } from 'routing-controllers';
import { appConfig } from '#root/config/app.js';
import {
  BodhanService,
  detectLanguageFromText,
} from '#shared/services/BodhanService.js';

const MAX_TOTAL_CHARS = 30000;
const BODHAN_MAX_CHUNK_CHARS = 12000;

@injectable()
export class TranslationService {
  private _splitIntoChunks(text: string, maxChars: number): string[] {
    if (text.length <= maxChars) return [text];

    const chunks: string[] = [];
    let remaining = text;

    while (remaining.length > maxChars) {
      let splitAt = remaining.lastIndexOf('\n', maxChars);
      if (splitAt < maxChars / 2) splitAt = remaining.lastIndexOf('. ', maxChars);
      if (splitAt < maxChars / 2) splitAt = maxChars;

      chunks.push(remaining.slice(0, splitAt + 1));
      remaining = remaining.slice(splitAt + 1);
    }

    if (remaining.length > 0) chunks.push(remaining);
    return chunks;
  }

  /**
   * Translates text to the target language using Bodhan AI (indic-translate),
   * automatically detecting source script and chunking large inputs.
   */
  async translate(
    text: string,
    targetLang: string,
    sourceLang?: string,
  ): Promise<{ translated_text: string }> {
    const cleanText = text?.trim();
    if (!cleanText) throw new BadRequestError('text is required');
    if (!targetLang) throw new BadRequestError('targetLang is required');
    if (cleanText.length > MAX_TOTAL_CHARS) {
      throw new BadRequestError(
        `Text exceeds maximum allowed length of ${MAX_TOTAL_CHARS} characters`,
      );
    }

    const resolvedSourceLang =
      sourceLang && sourceLang !== 'auto' && sourceLang !== 'unknown'
        ? sourceLang
        : detectLanguageFromText(cleanText);

    if (resolvedSourceLang === targetLang) {
      return { translated_text: cleanText };
    }

    const isTargetEnglish = targetLang === 'en-IN' || targetLang.startsWith('en');
    const isSourceEnglish =
      resolvedSourceLang === 'en-IN' || resolvedSourceLang.startsWith('en');
    if (isTargetEnglish && isSourceEnglish) {
      return { translated_text: cleanText };
    }

    if (!appConfig.bodhan.translateApiKey) {
      throw new BadRequestError('Bodhan Translation API key not configured');
    }

    const chunks = this._splitIntoChunks(cleanText, BODHAN_MAX_CHUNK_CHARS);
    const translatedChunks: string[] = [];

    for (let i = 0; i < chunks.length; i += 3) {
      const batch = chunks.slice(i, i + 3);
      const batchResults = await Promise.all(
        batch.map(async (chunk) => {
          try {
            return await BodhanService.translateText(chunk, targetLang, resolvedSourceLang);
          } catch (err: any) {
            throw new InternalServerError(err?.message || 'Bodhan translation failed');
          }
        }),
      );
      translatedChunks.push(...batchResults);
    }

    return { translated_text: translatedChunks.join(' ') };
  }
}
