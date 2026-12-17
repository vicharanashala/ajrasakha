import 'reflect-metadata';
import {
  Post,
  HttpCode,
  Authorized,
  JsonController,
  UploadedFile,
  BodyParam,
  BadRequestError,
  InternalServerError,
} from 'routing-controllers';
import { OpenAPI } from 'routing-controllers-openapi';
import { injectable } from 'inversify';
import multer from 'multer';
import { BodhanService } from '#shared/services/BodhanService.js';

interface UploadedAudioFile {
  buffer: Buffer;
  originalname?: string;
  mimetype?: string;
}

@OpenAPI({
  tags: ['stt'],
  description: 'Operations for Speech-to-Text via Bodhan AI',
})
@injectable()
@JsonController('/stt')
export class SttController {
  @Post('/transcribe')
  @HttpCode(200)
  @Authorized()
  @OpenAPI({ summary: 'Transcribe WAV/FLAC/OGG/MP3 audio via Bodhan AI' })
  async transcribe(
    @UploadedFile('file', { options: { storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } } })
    file: UploadedAudioFile,
    @BodyParam('languageCode', { required: false }) languageCode?: string,
  ): Promise<{ transcript: string; languageCode: string }> {
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestError('Audio file is required');
    }

    try {
      const result = await BodhanService.transcribeAudio(file.buffer, {
        filename: file.originalname || 'speech.wav',
        mimeType: file.mimetype || 'audio/wav',
        languageHint: languageCode,
        timeoutMs: 25000,
      });

      return {
        transcript: result.text,
        languageCode: result.detectedLanguage || 'unknown',
      };
    } catch (err: any) {
      throw new InternalServerError(err?.message || 'Bodhan STT transcription failed');
    }
  }
}
