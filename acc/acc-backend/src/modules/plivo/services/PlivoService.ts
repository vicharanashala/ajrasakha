// import fs from 'fs';
// import path from 'path';
import { inject, injectable } from 'inversify';
import { appConfig } from '../../../config/app.js';
import { aiConfig } from '../../../config/ai.js';
import { WebSocket } from 'ws';
import { SocksProxyAgent } from 'socks-proxy-agent';
import plivo from 'plivo';
import axios, { AxiosInstance } from 'axios';
import { ObjectId } from 'mongodb';
import { PLIVO_TYPES } from '../types.js';
import type { ICallDetailsRepository, CallTranscriptMessage } from '#shared/database/interfaces/ICallDetailsRepository.js';
import { logger } from '#root/utils/logger.js';


interface WsSession {
  ws: WebSocket;
  queue: Buffer[];
  isOpen: boolean;
  authRejected?: boolean;
}

export type StreamSpeakerRole = 'caller' | 'agent' | 'supervisor';

export interface TranscriptEmitResult {
  track: 'inbound' | 'outbound';
  speaker: StreamSpeakerRole;
  speakerName?: string;
  originalText: string;
  translatedText: string;
  detectedLanguage: string;
}

interface SarvamStreamSession {
  streamKey: string;
  speaker: StreamSpeakerRole;
  speakerName?: string;
  summaryKey: 'inbound' | 'outbound' | 'supervisor';
  transcribeWsSession: WsSession;
  onTranscript: (result: TranscriptEmitResult) => void;
  lastOriginal: string;
  detectedLanguage: string;
  pendingOriginal: string;
  debounceTimer: NodeJS.Timeout | null;
}

@injectable()
export class PlivoService {

  /*
  // SOCKS5 proxy agent for Tailscale network (localhost:1055)
  private readonly httpAgent = new SocksProxyAgent('socks5://localhost:1055', {
    keepAlive: true,
    maxSockets: 50,
  });

  private createAxiosInstance(): AxiosInstance {
    return axios.create({
      httpAgent: this.httpAgent,
      httpsAgent: this.httpAgent,
    });
  }
  */
  private sarvamApiKey: string;
  // private readonly TIMEOUT = aiConfig.accAgentTimeout;
  // private readonly translateApiUrl = aiConfig.accTranslateApiUrl || 'http://100.100.108.44:8110/v1/translate/to-english';
  private activeTranscriptions: Map<string, string> = new Map();
  private activeTranslations: Map<string, string> = new Map();
  private activeTranscriptTurns: Map<string, CallTranscriptMessage[]> = new Map();
  private detectedLanguages: Map<string, string> = new Map();
  private activeStreams: Map<string, SarvamStreamSession> = new Map();
  private plivoClient: plivo.Client;
  private callAgentMapping: Map<string, string> = new Map();
  private callParticipantsMapping: Map<string, Set<string>> = new Map();
  private legToParentMap: Map<string, string> = new Map();
  private legSpeakerMap: Map<
    string,
    { parentCallUuid: string; speaker: StreamSpeakerRole; speakerName?: string; userId?: string }
  > = new Map();
  private streamedLegsSet: Set<string> = new Set();
  private activeMediaWsCount: Map<string, number> = new Map();
  private callMetadataMap: Map<string, { from?: string; to?: string; agentUserId?: string; agentNumber?: string; direction?: 'inbound' | 'outbound'; streamOnCustomerLeg?: boolean; startTime?: Date }> = new Map();
  private pendingAgentAlerts: Map<string, Array<{ callUuid: string; callerNumber: string; timestamp: Date; reason: string }>> = new Map();
  private terminalStatusMap: Map<string, string> = new Map();

  private lastActivityMap: Map<string, number> = new Map();
  private callEventBroadcaster?: (
    callUuid: string,
    payload: Record<string, any>,
    extraRecipientIds?: string[],
  ) => number;
  // private audioDumpBuffers: Map<string, Buffer[]> = new Map();

  constructor(
    @inject(PLIVO_TYPES.CallDetailsRepository)
    private readonly callDetailsRepository: ICallDetailsRepository
  ) {
    this.sarvamApiKey = appConfig.sarvamAPI;
    this.plivoClient = new plivo.Client(process.env.PLIVO_AUTH_ID, process.env.PLIVO_AUTH_TOKEN, { timeout: 30000 });

    // Periodic GC sweep every 15 minutes to clear stale call sessions older than 1 hour
    setInterval(() => {
      this.cleanupStaleSessions();
    }, 15 * 60 * 1000);
  }

  cleanupStaleSessions(): void {
    const now = Date.now();
    const maxRetentionMs = 30 * 60 * 1000; // 30 minutes TTL for call metadata

    // 1. Purge stale call metadata, agent mappings, and ended call markers
    for (const [uuid, meta] of this.callMetadataMap.entries()) {
      const callTime = meta.startTime ? meta.startTime.getTime() : 0;
      if (now - callTime > maxRetentionMs) {
        this.callMetadataMap.delete(uuid);
        this.callAgentMapping.delete(uuid);
        this.callParticipantsMapping.delete(uuid);
        this.endedCalls.delete(uuid);
        this.terminalStatusMap.delete(uuid);
        for (const [leg, parent] of this.legToParentMap.entries()) {
          if (parent === uuid) this.legToParentMap.delete(leg);
        }
        for (const [leg, meta2] of this.legSpeakerMap.entries()) {
          if (meta2.parentCallUuid === uuid) {
            this.legSpeakerMap.delete(leg);
            this.streamedLegsSet.delete(leg);
          }
        }
        this.activeMediaWsCount.delete(uuid);
      }
    }

    // 2. Purge stale transcription/stream sessions older than 30 minutes
    for (const [callId, lastTime] of this.lastActivityMap.entries()) {
      if (now - lastTime > maxRetentionMs) {
        console.log(`[PLIVO-SERVICE GC] Purging stale in-memory call session for ${callId}`);
        this.clearTranscript(callId);
      }
    }
  }

  /*
  // Generates a standard 44-byte RIFF/WAV header for 16-bit linear PCM audio.
  private createWavHeader(dataLength: number, sampleRate = 16000, numChannels = 1, bitsPerSample = 16): Buffer {
    const header = Buffer.alloc(44);
    const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
    const blockAlign = numChannels * (bitsPerSample / 8);

    // RIFF chunk descriptor
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + dataLength, 4);
    header.write('WAVE', 8);

    // "fmt " sub-chunk
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16); // Subchunk1Size (16 for PCM)
    header.writeUInt16LE(1, 20); // AudioFormat (1 = PCM)
    header.writeUInt16LE(numChannels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(bitsPerSample, 34);

    // "data" sub-chunk
    header.write('data', 36);
    header.writeUInt32LE(dataLength, 40);

    return header;
  }

  // Saves accumulated raw PCM chunks for a call track into a single playable WAV file.
  saveAudioDump(callId: string, track: 'inbound' | 'outbound'): void {
    const key = `${callId}_${track}`;
    const chunks = this.audioDumpBuffers.get(key);
    if (!chunks || chunks.length === 0) {
      this.audioDumpBuffers.delete(key);
      return;
    }

    try {
      const dumpDir = path.resolve(process.cwd(), 'uploads', 'audio-dumps');
      if (!fs.existsSync(dumpDir)) {
        fs.mkdirSync(dumpDir, { recursive: true });
      }

      const pcmData = Buffer.concat(chunks);
      const wavHeader = this.createWavHeader(pcmData.length, 16000, 1, 16);
      const wavFile = Buffer.concat([wavHeader, pcmData]);

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const filename = `${callId}_${track}_${timestamp}.wav`;
      const filePath = path.join(dumpDir, filename);

      fs.writeFileSync(filePath, wavFile);
      const durationSec = (pcmData.length / 32000).toFixed(1);
      const sizeKB = (wavFile.length / 1024).toFixed(1);
      console.log(`💾 [PLIVO-SERVICE] Saved single audio dump for call ${callId} (${track}) to ${filePath} (${durationSec}s, ${sizeKB} KB)`);
    } catch (err) {
      console.error(`❌ [PLIVO-SERVICE] Failed to save audio dump for ${key}:`, err);
    } finally {
      this.audioDumpBuffers.delete(key);
    }
  }
  */

  /**
   * Fast text translation using Sarvam AI's sarvam-translate:v1 model.
   * Auto-detects English / ASCII and returns instantly (0ms).
   * Gracefully falls back to original text on timeout / error so stream never hangs.
   */
  async translateText(text: string, sourceLang?: string): Promise<string> {
    const cleanText = text.trim();
    if (!cleanText) return '';

    // Instant bypass for English / ASCII text (0ms)
    const isEnglish = (sourceLang && sourceLang.startsWith('en')) || /^[\x00-\x7F]*$/.test(cleanText);
    if (isEnglish) {
      return cleanText;
    }

    if (!this.sarvamApiKey) {
      return cleanText;
    }

    try {
      const sourceLangCode = sourceLang && sourceLang !== 'unknown' ? sourceLang : 'auto';

      const response = await axios.post(
        'https://api.sarvam.ai/translate',
        {
          input: cleanText,
          source_language_code: sourceLangCode,
          target_language_code: 'en-IN',
          model: 'sarvam-translate:v1',
          mode: 'formal',
        },
        {
          headers: {
            'api-subscription-key': this.sarvamApiKey,
            'Content-Type': 'application/json',
          },
          timeout: 5000,
        }
      );

      /*
      // Previously used VM endpoint via SOCKS5 proxy:
      const api = this.createAxiosInstance();
      const response = await api.post(
        this.translateApiUrl,
        {
          text: cleanText,
          source_language: sourceLangCode,
        },
        {
          headers: { 'Content-Type': 'application/json' },
          timeout: this.TIMEOUT,
        }
      );
      */

      const translated = response.data?.translated_text?.trim();
      return translated || cleanText;
    } catch (err: any) {
      console.warn(`⚠️ [PLIVO-SERVICE] Translation API warning (${err.message}). Falling back to original text.`);
      return cleanText;
    }
  }

  initializeStreams(
    callId: string,
    onTranscript: (result: TranscriptEmitResult) => void
  ): void {
    this.lastActivityMap.set(callId, Date.now());
    this.initializeTrackStream(callId, 'inbound', 'caller', undefined, onTranscript);
    this.initializeTrackStream(callId, 'outbound', 'agent', undefined, onTranscript);
  }

  initializeLegStream(
    callId: string,
    streamKey: string,
    speaker: StreamSpeakerRole,
    speakerName: string | undefined,
    onTranscript: (result: TranscriptEmitResult) => void
  ): void {
    this.lastActivityMap.set(callId, Date.now());
    const fullKey = `${callId}_${streamKey}`;
    if (this.activeStreams.has(fullKey)) return;
    this.initializeTrackStream(callId, streamKey, speaker, speakerName, onTranscript);
  }

  private initializeTrackStream(
    callId: string,
    streamKey: string,
    speaker: StreamSpeakerRole,
    speakerName: string | undefined,
    onTranscript: (result: TranscriptEmitResult) => void
  ): void {
    const key = `${callId}_${streamKey}`;
    const summaryKey: 'inbound' | 'outbound' | 'supervisor' =
      speaker === 'caller' ? 'inbound' : speaker === 'supervisor' ? 'supervisor' : 'outbound';
    console.log(`🔌 [PLIVO-SERVICE] Initializing Sarvam STT WebSocket stream for call ${callId} (${streamKey}, speaker=${speaker})`);

    const transcribeUrl = `wss://api.sarvam.ai/speech-to-text/ws?model=saaras:v3&mode=transcribe&language-code=unknown&sample_rate=16000&input_audio_codec=pcm_l16&high_vad_sensitivity=false`;

    const headers = {
      'api-subscription-key': this.sarvamApiKey,
      'Api-Subscription-Key': this.sarvamApiKey,
    };

    const transcribeWs = new WebSocket(transcribeUrl, { headers });

    const transcribeWsSession: WsSession = {
      ws: transcribeWs,
      queue: [],
      isOpen: false,
    };

    const session: SarvamStreamSession = {
      streamKey,
      speaker,
      speakerName,
      summaryKey,
      transcribeWsSession,
      onTranscript,
      lastOriginal: '',
      detectedLanguage: 'unknown',
      pendingOriginal: '',
      debounceTimer: null,
    };

    this.activeStreams.set(key, session);

    transcribeWs.on('open', () => {
      transcribeWsSession.isOpen = true;
      this.flushQueue(transcribeWsSession);
    });

    transcribeWs.on('message', (data) => {
      try {
        const response = JSON.parse(data.toString());
        if (response.type === 'data') {
          const current = (response.data?.transcript || '').trim();
          if (!current) return;

          if (response.data.language_code) {
            session.detectedLanguage = response.data.language_code;
            this.detectedLanguages.set(`${callId}_${summaryKey}`, response.data.language_code);
          }

          const prev = session.lastOriginal;
          let delta = '';
          if (prev && current.startsWith(prev)) {
            delta = current.substring(prev.length).trim();
          } else {
            delta = current;
          }

          if (delta) {
            session.lastOriginal = current;
            session.pendingOriginal = session.pendingOriginal
              ? `${session.pendingOriginal} ${delta}`.trim()
              : delta;
            this.triggerDebounce(callId, streamKey);
          }
        } else if (response.type === 'error') {
          console.error(`❌ [PLIVO-SERVICE] Transcribe WS error response for call ${callId} (${streamKey}):`, response.data);
        }
      } catch (err) {
        console.error(`❌ [PLIVO-SERVICE] Error parsing transcribe WS message for call ${callId} (${streamKey}):`, err);
      }
    });

    transcribeWs.on('error', (err) => {
      if (/\b40[13]\b/.test(err?.message || '')) {
        transcribeWsSession.authRejected = true;
        console.error(`❌ [PLIVO-SERVICE] Sarvam STT rejected WS connection (${err.message}) for call ${callId} (${streamKey}) — verify SARVAM_API_KEY; skipping reconnect.`);
        return;
      }
      console.error(`❌ [PLIVO-SERVICE] Transcribe WS socket error for call ${callId} (${streamKey}):`, err);
    });

    transcribeWs.on('close', (code, reason) => {
      console.log(`🔌 [PLIVO-SERVICE] Transcribe WS closed for call ${callId} (${streamKey}). Code: ${code}, Reason: ${reason}`);
      transcribeWsSession.isOpen = false;
      if (this.activeStreams.has(key) && !transcribeWsSession.authRejected) {
        console.warn(`[PLIVO-SERVICE] Reconnecting Sarvam transcribe WS for ${key}...`);
        setTimeout(() => {
          if (this.activeStreams.has(key) && !transcribeWsSession.authRejected) {
            this.reconnectTrackWs(callId, streamKey);
          }
        }, 2000);
      }
    });
  }

  private reconnectTrackWs(callId: string, streamKey: string): void {
    const key = `${callId}_${streamKey}`;
    const session = this.activeStreams.get(key);
    if (!session) return;

    const url = `wss://api.sarvam.ai/speech-to-text/ws?model=saaras:v3&mode=transcribe&language-code=unknown&sample_rate=16000&input_audio_codec=pcm_l16&high_vad_sensitivity=false`;
    const headers = {
      'api-subscription-key': this.sarvamApiKey,
      'Api-Subscription-Key': this.sarvamApiKey,
    };
    const newWs = new WebSocket(url, { headers });

    const wsSession = session.transcribeWsSession;
    wsSession.ws = newWs;
    wsSession.isOpen = false;

    newWs.on('open', () => {
      wsSession.isOpen = true;
      this.flushQueue(wsSession);
      console.log(`✅ [PLIVO-SERVICE] Reconnected Sarvam transcribe WS for ${key}`);
    });

    newWs.on('message', (data) => {
      try {
        const response = JSON.parse(data.toString());
        if (response.type === 'data') {
          const current = (response.data?.transcript || '').trim();
          if (!current) return;

          if (response.data.language_code) {
            session.detectedLanguage = response.data.language_code;
            this.detectedLanguages.set(`${callId}_${session.summaryKey}`, response.data.language_code);
          }

          const prev = session.lastOriginal;
          let delta = '';
          if (prev && current.startsWith(prev)) {
            delta = current.substring(prev.length).trim();
          } else {
            delta = current;
          }

          if (delta) {
            session.lastOriginal = current;
            session.pendingOriginal = session.pendingOriginal
              ? `${session.pendingOriginal} ${delta}`.trim()
              : delta;
            this.triggerDebounce(callId, streamKey);
          }
        }
      } catch (err) {
        console.error(`[PLIVO-SERVICE] Error parsing reconnected transcribe WS message for ${key}:`, err);
      }
    });

    newWs.on('error', (err) => {
      if (/\b40[13]\b/.test(err?.message || '')) {
        wsSession.authRejected = true;
        console.error(`❌ [PLIVO-SERVICE] Sarvam STT rejected WS reconnect (${err.message}) for call ${callId} (${streamKey}) — stopping reconnect.`);
        return;
      }
      console.error(`❌ [PLIVO-SERVICE] Reconnected transcribe WS error for call ${callId} (${streamKey}):`, err);
    });

    newWs.on('close', (code, reason) => {
      console.log(`🔌 [PLIVO-SERVICE] Reconnected transcribe WS closed for call ${callId} (${streamKey}). Code: ${code}, Reason: ${reason}`);
      wsSession.isOpen = false;
      if (this.activeStreams.has(key) && !wsSession.authRejected) {
        setTimeout(() => {
          if (this.activeStreams.has(key) && !wsSession.authRejected) {
            this.reconnectTrackWs(callId, streamKey);
          }
        }, 2000);
      }
    });
  }

  private flushQueue(wsSession: WsSession): void {
    while (wsSession.queue.length > 0) {
      const chunk = wsSession.queue.shift();
      if (chunk) {
        this.sendAudio(wsSession, chunk);
      }
    }
  }

  private sendAudio(wsSession: WsSession, audioBuffer: Buffer): void {
    if (wsSession.isOpen && wsSession.ws.readyState === WebSocket.OPEN) {
      try {
        const base64Data = audioBuffer.toString('base64');
        const msg = JSON.stringify({
          audio: {
            data: base64Data,
            sample_rate: 16000,
            encoding: 'audio/wav',
          },
        });
        wsSession.ws.send(msg);
      } catch (err) {
        console.error('❌ [PLIVO-SERVICE] Error sending audio chunk over WS:', err);
      }
    } else {
      wsSession.queue.push(audioBuffer);
    }
  }

  private resolveTurnMapping(
    callId: string,
    session: SarvamStreamSession,
  ): { mappedTrack: 'inbound' | 'outbound'; speaker: StreamSpeakerRole; summaryBucket: string } {
    if (session.speaker === 'supervisor') {
      return {
        mappedTrack: 'outbound',
        speaker: 'supervisor',
        summaryBucket: `${callId}_supervisor`,
      };
    }
    if (session.speaker === 'agent') {
      return {
        mappedTrack: 'outbound',
        speaker: 'agent',
        summaryBucket: `${callId}_outbound`,
      };
    }
    if (session.streamKey === 'inbound' || session.streamKey === 'outbound') {
      const { callerTrack } = this.getTrackRoles(callId);
      const mappedTrack: 'inbound' | 'outbound' =
        callerTrack === 'outbound'
          ? session.streamKey === 'inbound'
            ? 'outbound'
            : 'inbound'
          : (session.streamKey as 'inbound' | 'outbound');
      return {
        mappedTrack,
        speaker: mappedTrack === 'inbound' ? 'caller' : 'agent',
        summaryBucket: `${callId}_${mappedTrack}`,
      };
    }
    return {
      mappedTrack: 'inbound',
      speaker: 'caller',
      summaryBucket: `${callId}_inbound`,
    };
  }

  private triggerDebounce(callId: string, streamKey: string): void {
    const key = `${callId}_${streamKey}`;
    const session = this.activeStreams.get(key);
    if (!session) return;

    if (session.debounceTimer) {
      clearTimeout(session.debounceTimer);
    }

    session.debounceTimer = setTimeout(async () => {
      const originalText = session.pendingOriginal.trim();
      session.pendingOriginal = '';
      session.lastOriginal = '';

      if (originalText) {
        const { mappedTrack, speaker, summaryBucket } = this.resolveTurnMapping(callId, session);

        const currentOrig = this.activeTranscriptions.get(summaryBucket) || '';
        this.activeTranscriptions.set(summaryBucket, (currentOrig + ' ' + originalText).trim());

        const finalTranslatedText = await this.translateText(originalText, session.detectedLanguage);

        if (finalTranslatedText) {
          const currentTrans = this.activeTranslations.get(summaryBucket) || '';
          this.activeTranslations.set(summaryBucket, (currentTrans + ' ' + finalTranslatedText).trim());
        }

        const turns = this.activeTranscriptTurns.get(callId) || [];
        turns.push({
          track: mappedTrack,
          speaker,
          ...(session.speakerName ? { speakerName: session.speakerName } : {}),
          originalText,
          translatedText: finalTranslatedText || '',
          detectedLanguage: session.detectedLanguage,
          timestamp: new Date(),
        });
        this.activeTranscriptTurns.set(callId, turns);

        session.onTranscript({
          track: mappedTrack,
          speaker,
          ...(session.speakerName ? { speakerName: session.speakerName } : {}),
          originalText,
          translatedText: finalTranslatedText,
          detectedLanguage: session.detectedLanguage,
        });
      }
      session.debounceTimer = null;
    }, 1500);
  }

  async finalizeTrackStream(
    callId: string,
    streamKey: string
  ): Promise<{
    originalText: string;
    translatedText: string;
    track: 'inbound' | 'outbound';
    speaker: StreamSpeakerRole;
    speakerName?: string;
  }> {
    const key = `${callId}_${streamKey}`;
    const session = this.activeStreams.get(key);
    if (!session) {
      return {
        originalText: '',
        translatedText: '',
        track: streamKey === 'outbound' || streamKey.startsWith('agent_') || streamKey.startsWith('supervisor_') ? 'outbound' : 'inbound',
        speaker: streamKey.startsWith('supervisor_') ? 'supervisor' : streamKey === 'outbound' || streamKey.startsWith('agent_') ? 'agent' : 'caller',
      };
    }

    const { mappedTrack, speaker, summaryBucket } = this.resolveTurnMapping(callId, session);
    const flushMsg = JSON.stringify({ type: 'flush' });
    try {
      if (session.transcribeWsSession.isOpen && session.transcribeWsSession.ws.readyState === WebSocket.OPEN) {
        session.transcribeWsSession.ws.send(flushMsg);
      }
    } catch (err) {
      console.error(`Error sending flush signal for ${streamKey}:`, err);
    }

    await new Promise((resolve) => setTimeout(resolve, 1000));

    if (session.debounceTimer) {
      clearTimeout(session.debounceTimer);
      session.debounceTimer = null;
    }

    const remainingOriginal = session.pendingOriginal.trim();
    session.pendingOriginal = '';
    session.lastOriginal = '';
    let remainingTranslated = '';

    if (remainingOriginal) {
      const currentOrig = this.activeTranscriptions.get(summaryBucket) || '';
      this.activeTranscriptions.set(summaryBucket, (currentOrig + ' ' + remainingOriginal).trim());

      remainingTranslated = await this.translateText(remainingOriginal, session.detectedLanguage);
      if (remainingTranslated) {
        const currentTrans = this.activeTranslations.get(summaryBucket) || '';
        this.activeTranslations.set(summaryBucket, (currentTrans + ' ' + remainingTranslated).trim());
      }

      const turns = this.activeTranscriptTurns.get(callId) || [];
      turns.push({
        track: mappedTrack,
        speaker,
        ...(session.speakerName ? { speakerName: session.speakerName } : {}),
        originalText: remainingOriginal,
        translatedText: remainingTranslated || '',
        detectedLanguage: session.detectedLanguage,
        timestamp: new Date(),
      });
      this.activeTranscriptTurns.set(callId, turns);
    }

    try {
      if (session.transcribeWsSession.ws.readyState !== WebSocket.CLOSED) {
        session.transcribeWsSession.ws.close();
      }
    } catch (e) {
      console.error(`Error closing Sarvam WebSocket for ${streamKey}:`, e);
    }

    this.activeStreams.delete(key);

    return {
      originalText: remainingOriginal,
      translatedText: remainingTranslated,
      track: mappedTrack,
      speaker,
      speakerName: session.speakerName,
    };
  }

  async finalizeStreams(callId: string): Promise<{ originalText: string; translatedText: string }> {
    const res = await this.processRemainingAudio(callId);
    return res.inbound;
  }

  async transcribeAudio(
    audioBuffer: Buffer,
    callId: string,
    streamKey: string = 'inbound'
  ): Promise<{ originalText: string; translatedText: string }> {
    this.lastActivityMap.set(callId, Date.now());
    const key = `${callId}_${streamKey}`;
    const session = this.activeStreams.get(key);
    if (session) {
      this.sendAudio(session.transcribeWsSession, audioBuffer);
    }
    return { originalText: '', translatedText: '' };
  }

  getTranscript(callId: string, track: 'inbound' | 'outbound' = 'inbound'): string {
    const key = `${callId}_${track}`;
    return this.activeTranscriptions.get(key) || '';
  }

  getTranslation(callId: string, track: 'inbound' | 'outbound' = 'inbound'): string {
    const key = `${callId}_${track}`;
    return this.activeTranslations.get(key) || '';
  }

  getDetectedLanguage(callId: string, track: 'inbound' | 'outbound' = 'inbound'): string {
    const key = `${callId}_${track}`;
    return this.detectedLanguages.get(key) || 'unknown';
  }

  clearTranscript(callId: string): void {
    this.lastActivityMap.delete(callId);
    this.endedCalls.delete(callId);
    this.activeTranscriptTurns.delete(callId);
    const prefix = `${callId}_`;
    for (const key of Array.from(this.activeTranscriptions.keys())) {
      if (key.startsWith(prefix)) this.activeTranscriptions.delete(key);
    }
    for (const key of Array.from(this.activeTranslations.keys())) {
      if (key.startsWith(prefix)) this.activeTranslations.delete(key);
    }
    for (const key of Array.from(this.detectedLanguages.keys())) {
      if (key.startsWith(prefix)) this.detectedLanguages.delete(key);
    }
    this.activeTranscriptTurns.delete(callId);
    for (const [key, session] of Array.from(this.activeStreams.entries())) {
      if (key.startsWith(prefix)) {
        if (session.debounceTimer) {
          clearTimeout(session.debounceTimer);
        }
        try {
          if (session.transcribeWsSession.ws.readyState !== WebSocket.CLOSED) {
            session.transcribeWsSession.ws.close();
          }
        } catch (e) {
          // ignore
        }
        this.activeStreams.delete(key);
      }
    }
    this.callAgentMapping.delete(callId);
    this.callParticipantsMapping.delete(callId);
    this.activeMediaWsCount.delete(callId);
    for (const [leg, parent] of this.legToParentMap.entries()) {
      if (parent === callId) {
        this.legToParentMap.delete(leg);
        this.streamedLegsSet.delete(leg);
      }
    }
    for (const [leg, meta2] of this.legSpeakerMap.entries()) {
      if (meta2.parentCallUuid === callId) {
        this.legSpeakerMap.delete(leg);
        this.streamedLegsSet.delete(leg);
      }
    }
  }

  getTranscriptTurns(callId: string): CallTranscriptMessage[] {
    return this.activeTranscriptTurns.get(callId) || [];
  }


  registerCall(callUuid: string, info: { from?: string; to?: string; agentUserId?: string; agentNumber?: string; direction?: 'inbound' | 'outbound'; streamOnCustomerLeg?: boolean; startTime?: Date }): void {
    // Inline purge if memory map grows above 500 entries (TTL 30 minutes)
    if (this.callMetadataMap.size > 500) {
      const now = Date.now();
      const maxRetentionMs = 30 * 60 * 1000;
      for (const [uuid, meta] of this.callMetadataMap.entries()) {
        const callTime = meta.startTime ? meta.startTime.getTime() : 0;
        if (now - callTime > maxRetentionMs) {
          this.callMetadataMap.delete(uuid);
          this.callAgentMapping.delete(uuid);
          this.endedCalls.delete(uuid);
        }
      }
    }

    const existing = this.callMetadataMap.get(callUuid) || {};
    this.callMetadataMap.set(callUuid, {
      ...existing,
      ...info,
      startTime: info.startTime || existing.startTime || new Date(),
    });
    if (info.agentUserId) {
      this.callAgentMapping.set(callUuid, info.agentUserId);
      this.addCallParticipant(callUuid, info.agentUserId);
    }
    console.log(`📞 [PLIVO-SERVICE] Registered call metadata for ${callUuid}: from=${info.from}, to=${info.to}, direction=${info.direction || 'inbound'}, agent=${info.agentUserId}, agentNumber=${info.agentNumber}`);
  }

  getCallMetadata(callUuid: string): { from?: string; to?: string; agentUserId?: string; agentNumber?: string; direction?: 'inbound' | 'outbound'; streamOnCustomerLeg?: boolean; startTime?: Date } | undefined {
    return this.callMetadataMap.get(callUuid);
  }

  setCallAgent(callUuid: string, agentUserId: string): void {
    this.callAgentMapping.set(callUuid, agentUserId);
    this.addCallParticipant(callUuid, agentUserId);
    const existing = this.callMetadataMap.get(callUuid) || {};
    this.callMetadataMap.set(callUuid, { ...existing, agentUserId });
    console.log(`✅ [PLIVO-SERVICE] Set agent ${agentUserId} for call ${callUuid}`);
  }

  addCallParticipant(callUuid: string, userId: string): void {
    if (!callUuid || !userId) return;
    if (!this.callParticipantsMapping.has(callUuid)) {
      this.callParticipantsMapping.set(callUuid, new Set());
    }
    this.callParticipantsMapping.get(callUuid)!.add(userId);
  }

  removeCallParticipant(callUuid: string, userId: string): void {
    if (!callUuid || !userId) return;
    this.callParticipantsMapping.get(callUuid)?.delete(userId);
  }

  getCallRecipients(callUuid: string): Set<string> {
    const recipients = new Set<string>();
    const primary = this.getCallAgent(callUuid);
    if (primary) recipients.add(primary);
    const set = this.callParticipantsMapping.get(callUuid);
    if (set) {
      for (const uid of set) recipients.add(uid);
    }
    return recipients;
  }

  registerCallEventBroadcaster(
    broadcaster: (callUuid: string, payload: Record<string, any>, extraRecipientIds?: string[]) => number,
  ): void {
    this.callEventBroadcaster = broadcaster;
  }

  emitCallEvent(callUuid: string, payload: Record<string, any>, extraRecipientIds?: string[]): void {
    if (!callUuid || !this.callEventBroadcaster) return;
    try {
      this.callEventBroadcaster(callUuid, payload, extraRecipientIds);
    } catch (err) {
      console.warn(`[PLIVO-SERVICE] Failed to emit call event for ${callUuid}:`, err);
    }
  }

  mapLegToParent(legCallUuid: string, parentCallUuid: string): void {
    if (legCallUuid && parentCallUuid) {
      this.legToParentMap.set(legCallUuid, parentCallUuid);
    }
  }

  resolveParentCallUuid(callUuid: string): string {
    return this.legToParentMap.get(callUuid) || callUuid;
  }

  registerLegSpeaker(
    legCallUuid: string,
    meta: { parentCallUuid: string; speaker: StreamSpeakerRole; speakerName?: string; userId?: string },
  ): void {
    if (!legCallUuid || !meta?.parentCallUuid) return;
    this.legToParentMap.set(legCallUuid, meta.parentCallUuid);
    this.legSpeakerMap.set(legCallUuid, meta);
  }

  getLegSpeaker(
    legCallUuid: string,
  ): { parentCallUuid: string; speaker: StreamSpeakerRole; speakerName?: string; userId?: string } | undefined {
    return this.legSpeakerMap.get(legCallUuid);
  }

  markLegStreamAttached(legCallUuid: string): boolean {
    if (!legCallUuid) return false;
    if (this.streamedLegsSet.has(legCallUuid)) return false;
    this.streamedLegsSet.add(legCallUuid);
    return true;
  }

  incrementMediaWsCount(callId: string): number {
    const next = (this.activeMediaWsCount.get(callId) || 0) + 1;
    this.activeMediaWsCount.set(callId, next);
    return next;
  }

  decrementMediaWsCount(callId: string): number {
    const next = Math.max(0, (this.activeMediaWsCount.get(callId) || 1) - 1);
    if (next === 0) {
      this.activeMediaWsCount.delete(callId);
    } else {
      this.activeMediaWsCount.set(callId, next);
    }
    return next;
  }

  getCallAgent(callUuid: string): string | undefined {
    return this.callAgentMapping.get(callUuid) || this.callMetadataMap.get(callUuid)?.agentUserId;
  }

  getCallDirection(callUuid: string): 'inbound' | 'outbound' {
    return this.callMetadataMap.get(callUuid)?.direction || 'inbound';
  }

  /**
   * Resolves which audio stream track represents the farmer vs staff.
   * For MPC inbound & outbound, <Stream> attaches to the Customer leg so inbound=caller, outbound=agent mix.
   */
  getTrackRoles(
    callUuid: string,
    fallbackDirection?: string,
  ): { callerTrack: 'inbound' | 'outbound'; agentTrack: 'inbound' | 'outbound' } {
    const meta = this.callMetadataMap.get(callUuid);
    const direction = meta?.direction || fallbackDirection || 'inbound';
    const useReversedOutboundTracks = direction === 'outbound' && meta?.streamOnCustomerLeg === false;
    return {
      callerTrack: useReversedOutboundTracks ? 'outbound' : 'inbound',
      agentTrack: useReversedOutboundTracks ? 'inbound' : 'outbound',
    };
  }

  addAgentAlert(agentUserId: string, alert: { callUuid: string; callerNumber: string; reason: string }): void {
    const existing = this.pendingAgentAlerts.get(agentUserId) || [];
    existing.push({ ...alert, timestamp: new Date() });
    this.pendingAgentAlerts.set(agentUserId, existing.slice(-5));
  }

  getAndClearAgentAlerts(agentUserId: string): Array<{ callUuid: string; callerNumber: string; timestamp: Date; reason: string }> {
    const alerts = this.pendingAgentAlerts.get(agentUserId) || [];
    this.pendingAgentAlerts.delete(agentUserId);
    return alerts;
  }

  markCallTerminalStatus(callUuid: string, status: string): void {
    if (callUuid && status) {
      this.terminalStatusMap.set(callUuid, status.toLowerCase());
      console.log(`📌 [PLIVO-SERVICE] Marked terminal status for ${callUuid}: ${status}`);
    }
  }

  getCallTerminalStatus(callUuid: string): string | undefined {
    return this.terminalStatusMap.get(callUuid);
  }

  findParentCallUuid(phoneNumber?: string, agentUserId?: string): string | undefined {
    const now = Date.now();
    // Dialing times out in 40s. A 90s window is ample for incoming bridge connection.
    const maxWindowMs = 90 * 1000;
    const cleanTargetPhone = phoneNumber ? phoneNumber.replace(/[^\d]/g, '').slice(-10) : '';

    // Sort newest-first by startTime to guarantee most recent call ordering
    const entries = Array.from(this.callMetadataMap.entries()).sort((a, b) => {
      const timeA = a[1].startTime ? a[1].startTime.getTime() : 0;
      const timeB = b[1].startTime ? b[1].startTime.getTime() : 0;
      return timeB - timeA;
    });

    // Priority 1: Exact match on BOTH phone number AND assigned agent for an ACTIVE (non-ended) call
    if (cleanTargetPhone && agentUserId) {
      for (const [uuid, meta] of entries) {
        if (this.endedCalls.has(uuid)) continue;
        if (meta.direction && meta.direction !== 'inbound') continue;
        const startTimeMs = meta.startTime ? meta.startTime.getTime() : 0;
        if (now - startTimeMs > maxWindowMs) continue;

        const cleanFrom = meta.from ? meta.from.replace(/[^\d]/g, '').slice(-10) : '';
        const matchesAgent = meta.agentUserId === agentUserId || meta.agentNumber === agentUserId;
        if (cleanFrom === cleanTargetPhone && matchesAgent) {
          return uuid;
        }
      }
    }

    // Priority 2: Match on assigned agent ALONE for an ACTIVE (non-ended) call in the ringing window (45s)
    // If this agent's softphone was dialed and answered, this is their active call
    if (agentUserId) {
      for (const [uuid, meta] of entries) {
        if (this.endedCalls.has(uuid)) continue;
        if (meta.direction && meta.direction !== 'inbound') continue;
        const startTimeMs = meta.startTime ? meta.startTime.getTime() : 0;
        if (now - startTimeMs > 45 * 1000) continue;

        const matchesAgent = meta.agentUserId === agentUserId || meta.agentNumber === agentUserId;
        if (matchesAgent) {
          return uuid;
        }
      }
    }

    // Priority 3: Match on phone number alone for an ACTIVE (non-ended) call
    // NEVER match a call that is explicitly assigned to a DIFFERENT agent
    if (cleanTargetPhone) {
      for (const [uuid, meta] of entries) {
        if (this.endedCalls.has(uuid)) continue;
        if (meta.direction && meta.direction !== 'inbound') continue;
        const startTimeMs = meta.startTime ? meta.startTime.getTime() : 0;
        if (now - startTimeMs > maxWindowMs) continue;

        // If agentUserId is known, do NOT steal a call registered to a different agent
        if (agentUserId) {
          const hasDifferentAgent =
            (meta.agentUserId && meta.agentUserId !== agentUserId) ||
            (meta.agentNumber && meta.agentNumber !== agentUserId);
          if (hasDifferentAgent) continue;
        }

        const cleanFrom = meta.from ? meta.from.replace(/[^\d]/g, '').slice(-10) : '';
        if (cleanFrom && (cleanFrom === cleanTargetPhone || cleanFrom.includes(cleanTargetPhone) || cleanTargetPhone.includes(cleanFrom))) {
          return uuid;
        }
      }
    }

    return undefined;
  }

  async saveCallDetails(callUuid: string): Promise<void> {
    try {
      const inMemoryMeta = this.callMetadataMap.get(callUuid);
      let plivoCall: any = null;
      try {
        plivoCall = await this.plivoClient.calls.get(callUuid);
      } catch (e) {
        console.warn(`⚠️ [PLIVO-SERVICE] Could not fetch Plivo details for ${callUuid}:`, e);
      }

      const plivoDir = plivoCall?.callDirection || plivoCall?.direction;
      const isOutbound = (inMemoryMeta?.direction || plivoDir) === 'outbound';
      const { callerTrack, agentTrack } = this.getTrackRoles(callUuid, plivoDir);

      const callerTranscript = this.getTranscript(callUuid, callerTrack);
      const callerTranslation = this.getTranslation(callUuid, callerTrack);
      const callerLanguage = this.getDetectedLanguage(callUuid, callerTrack);

      const agentTranscript = this.getTranscript(callUuid, agentTrack);
      const agentTranslation = this.getTranslation(callUuid, agentTrack);
      const agentLanguage = this.getDetectedLanguage(callUuid, agentTrack);
      const rawAgentUserId = this.getCallAgent(callUuid) || inMemoryMeta?.agentUserId;
      let agentUserIdObj: ObjectId | undefined = undefined;
      if (rawAgentUserId) {
        const idStr = String(rawAgentUserId);
        if (ObjectId.isValid(idStr) && idStr.length === 24) {
          try {
            agentUserIdObj = new ObjectId(idStr);
          } catch {
            agentUserIdObj = undefined;
          }
        }
      }

      const myPlivoNumber = appConfig.plivo.plivo_number;
      const fromNumber = isOutbound
        ? (myPlivoNumber || inMemoryMeta?.from)
        : (plivoCall?.from || plivoCall?.fromNumber || plivoCall?.from_number || inMemoryMeta?.from);
      const toNumber = isOutbound
        ? (inMemoryMeta?.to || plivoCall?.to || plivoCall?.toNumber || plivoCall?.to_number)
        : (plivoCall?.to || plivoCall?.toNumber || plivoCall?.to_number || inMemoryMeta?.to);

      let duration = plivoCall?.duration || plivoCall?.callDuration || plivoCall?.totalDuration;
      if (duration !== undefined && duration !== null) {
        duration = Math.max(0, Math.round(Number(duration)));
      } else if (inMemoryMeta?.startTime) {
        duration = Math.max(0, Math.round((Date.now() - inMemoryMeta.startTime.getTime()) / 1000));
      }

      const existingCall = await this.callDetailsRepository.getByCallUuid(callUuid);
      const terminalStatuses = ['completed', 'rejected', 'no-answer', 'busy', 'failed', 'canceled'];
      let status: string;

      if (existingCall?.status && terminalStatuses.includes(existingCall.status.toLowerCase())) {
        status = existingCall.status.toLowerCase();
      } else {
        const rawPlivoStatus = String(plivoCall?.callStatus || plivoCall?.status || '').toLowerCase();
        const hangupCause = String(
          plivoCall?.hangupCauseName ||
          plivoCall?.hangup_cause_name ||
          plivoCall?.hangupCause ||
          ''
        ).toLowerCase();
        const hangupSource = String(plivoCall?.hangupSource || plivoCall?.hangup_source || '').toLowerCase();
        const isCallerCancel =
          hangupCause.includes('cancel') ||
          hangupCause.includes('originator') ||
          hangupSource === 'caller';

        if (existingCall?.status === 'connected') {
          status = 'completed';
        } else if (hangupCause.includes('reject') || hangupCause.includes('decline')) {
          status = 'rejected';
        } else if (isCallerCancel) {
          status = 'canceled';
        } else if (hangupCause.includes('busy') || rawPlivoStatus === 'busy') {
          status = 'busy';
        } else if (rawPlivoStatus === 'no-answer' || hangupCause.includes('timeout') || hangupCause.includes('no-answer')) {
          status = 'no-answer';
        } else if (rawPlivoStatus === 'failed') {
          status = 'failed';
        } else {
          status = existingCall?.status === 'ringing' ? 'no-answer' : 'completed';
        }
      }

      const direction = isOutbound ? 'outbound' : (plivoCall?.callDirection || plivoCall?.direction || 'inbound');

      const isUncompleted = ['rejected', 'no-answer', 'canceled', 'failed'].includes(status);
      const finalDuration = isUncompleted ? 0 : (duration || 0);

      const callDetails = {
        callUuid,
        from: fromNumber,
        to: toNumber,
        duration: finalDuration,
        status: status,
        direction: direction,
        caller: {
          transcript: callerTranscript,
          translation: callerTranslation,
          detectedLanguage: callerLanguage,
        },
        agent: {
          transcript: agentTranscript,
          translation: agentTranslation,
          detectedLanguage: agentLanguage,
          userid: agentUserIdObj,
        },
        conversations: this.activeTranscriptTurns.get(callUuid) || [],
      };

      if (existingCall) {
        await this.callDetailsRepository.updateCallDetails(callUuid, callDetails);
        console.log(`✅ [PLIVO-SERVICE] Updated existing call details for ${callUuid} in database (status: ${status}).`);
      } else {
        await this.callDetailsRepository.create(callDetails);
        console.log(`✅ [PLIVO-SERVICE] Saved new call details for ${callUuid} to database (status: ${status}).`);
      }
    } catch (err: any) {
      logger.error({
        stage: 'CALL_PERSISTENCE',
        callUuid,
        agentUserId: this.getCallAgent(callUuid),
        message: `Error saving call details for ${callUuid}: ${err.message}`,
        error: err.message,
        stack: err.stack,
      });
      throw err;
    }
  }

  async processRemainingAudio(callId: string): Promise<{
    inbound: { originalText: string; translatedText: string };
    outbound: { originalText: string; translatedText: string };
  }> {
    const prefix = `${callId}_`;
    const matchingKeys = Array.from(this.activeStreams.keys())
      .filter((k) => k.startsWith(prefix))
      .map((k) => k.slice(prefix.length));

    let inboundRes = { originalText: '', translatedText: '' };
    let outboundRes = { originalText: '', translatedText: '' };

    for (const sk of matchingKeys) {
      const res = await this.finalizeTrackStream(callId, sk);
      if (res.track === 'inbound') {
        inboundRes = { originalText: res.originalText, translatedText: res.translatedText };
      } else {
        outboundRes = { originalText: res.originalText, translatedText: res.translatedText };
      }
    }
    this.markCallEnded(callId);
    return { inbound: inboundRes, outbound: outboundRes };
  }

  private endedCalls: Set<string> = new Set();

  markCallEnded(callId: string): void {
    this.endedCalls.add(callId);
    console.log(`📞 [PLIVO-SERVICE] Marked call ${callId} as ended/hung up.`);
  }

  isCallActive(callId: string): boolean {
    if (this.endedCalls.has(callId)) {
      return false;
    }
    if ((this.activeMediaWsCount.get(callId) || 0) > 0) {
      return true;
    }
    const prefix = `${callId}_`;
    return Array.from(this.activeStreams.keys()).some((k) => k.startsWith(prefix));
  }

  isCallEnded(callId: string): boolean {
    return this.endedCalls.has(callId) || !this.isCallActive(callId);
  }
}

