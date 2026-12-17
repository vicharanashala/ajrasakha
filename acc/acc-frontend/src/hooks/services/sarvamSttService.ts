import { env } from "@/config/env";
import { apiFetch } from "@/hooks/api/api-fetch";

export interface BodhanSttResult {
  transcript: string;
  languageCode: string;
}

export type SarvamSttResult = BodhanSttResult;

/**
 * Encodes mono 16kHz Float32 PCM samples into a 16-bit RIFF/WAV Blob.
 */
function encodeWavFromFloat32(samples: Float32Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, "data");
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: "audio/wav" });
}

/**
 * Converts browser-recorded audio (e.g. audio/webm) to 16kHz mono WAV required by Bodhan AI.
 */
async function convertBlobToWav(audioBlob: Blob): Promise<Blob> {
  const baseMime = (audioBlob.type || "").split(";")[0].trim().toLowerCase();
  if (baseMime === "audio/wav" || baseMime === "audio/x-wav") {
    return audioBlob;
  }

  const arrayBuffer = await audioBlob.arrayBuffer();
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtx();

  try {
    const decoded = await audioCtx.decodeAudioData(arrayBuffer);
    const targetSampleRate = 16000;
    const frameCount = Math.max(1, Math.ceil(decoded.duration * targetSampleRate));
    const offlineCtx = new OfflineAudioContext(1, frameCount, targetSampleRate);
    const source = offlineCtx.createBufferSource();
    source.buffer = decoded;
    source.connect(offlineCtx.destination);
    source.start(0);

    const rendered = await offlineCtx.startRendering();
    return encodeWavFromFloat32(rendered.getChannelData(0), targetSampleRate);
  } finally {
    await audioCtx.close().catch(() => {});
  }
}

export async function transcribeAudioWithBodhanDetailed(
  audioBlob: Blob,
  languageCode: string = "unknown"
): Promise<BodhanSttResult> {
  if (!audioBlob || audioBlob.size === 0) {
    throw new Error("Audio recording is empty.");
  }

  const wavBlob = await convertBlobToWav(audioBlob);
  const wavFile = new File([wavBlob], "speech.wav", { type: "audio/wav" });

  const formData = new FormData();
  formData.append("file", wavFile);
  if (languageCode && languageCode !== "unknown") {
    formData.append("languageCode", languageCode);
  }

  const data = await apiFetch<{ transcript?: string; languageCode?: string }>(
    `${env.apiBaseUrl()}/stt/transcribe`,
    {
      method: "POST",
      body: formData,
    }
  );

  const transcript = (data?.transcript || "").trim();
  if (!transcript) {
    throw new Error("No speech detected in audio.");
  }

  const detectedLang =
    data?.languageCode && data.languageCode !== "unknown"
      ? data.languageCode
      : languageCode !== "unknown"
        ? languageCode
        : "unknown";

  return {
    transcript,
    languageCode: detectedLang,
  };
}

export const transcribeAudioWithSarvamDetailed = transcribeAudioWithBodhanDetailed;

export async function transcribeAudioWithBodhan(
  audioBlob: Blob,
  languageCode: string = "unknown"
): Promise<string> {
  const result = await transcribeAudioWithBodhanDetailed(audioBlob, languageCode);
  return result.transcript;
}

export const transcribeAudioWithSarvam = transcribeAudioWithBodhan;
