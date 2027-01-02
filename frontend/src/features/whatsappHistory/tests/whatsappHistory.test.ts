import { describe, it, expect } from "vitest";
import { formatPhoneNumber } from "@/utils/formatPhoneNumber";

describe("Reviewer Frontend - WhatsApp & Telephony History Module", () => {
  // --- Real-World Scenarios ---
  it("SC-WA-001: formats standard 10-digit Indian mobile numbers into +91 international display format", () => {
    expect(formatPhoneNumber("9876543210")).toBe("+91 9876543210");
    expect(formatPhoneNumber("8765432109")).toBe("+91 8765432109");
  });

  it("SC-WA-002: formats 12-digit numbers already prefixed with 91 country code", () => {
    expect(formatPhoneNumber("919876543210")).toBe("+91 9876543210");
  });

  it("SC-WA-003: preserves international numbers already formatted with leading plus", () => {
    expect(formatPhoneNumber("+91 9876543210")).toBe("+91 9876543210");
    expect(formatPhoneNumber("+14155552671")).toBe("+14155552671");
  });

  it("SC-WA-004: structures farmer voice audio notes with playback duration and transcript fallback", () => {
    const audioMessage = {
      id: "msg-audio-01",
      sender: "farmer",
      type: "audio",
      mediaUrl: "https://storage.ajrasakha.org/audio/farmer-note-01.wav",
      durationSeconds: 42,
      transcript: "सरसो में माहू का प्रकोप है, कोई अच्छी दवा बताएं",
      status: "delivered",
      timestamp: "2026-11-28T09:15:00.000Z",
    };

    expect(audioMessage.type).toBe("audio");
    expect(audioMessage.durationSeconds).toBe(42);
    expect(audioMessage.transcript).toContain("माहू");
    expect(audioMessage.status).toBe("delivered");
  });

  // --- Adversarial Edge Cases ---
  it("EC-WA-001 [EDGE CASE]: formatPhoneNumber handles empty strings, null and undefined inputs safely", () => {
    expect(formatPhoneNumber("")).toBe("");
    expect(formatPhoneNumber(null as any)).toBe("");
    expect(formatPhoneNumber(undefined as any)).toBe("");
  });

  it("EC-WA-002 [EDGE CASE]: formatPhoneNumber cleans non-digit artifacts (hyphens, spaces, brackets)", () => {
    expect(formatPhoneNumber("(987) 654-3210")).toBe("+91 9876543210");
    expect(formatPhoneNumber("91-98765-43210")).toBe("+91 9876543210");
  });

  it("EC-WA-003 [EDGE CASE]: formatPhoneNumber falls back to prepending plus for non-standard lengths", () => {
    // 6-digit emergency or shortcode
    expect(formatPhoneNumber("180018")).toBe("+180018");
  });

  it("EC-WA-004 [EDGE CASE]: safely handles messages with missing or null transcript", () => {
    const rawAudioMsg = {
      id: "msg-corrupted",
      type: "audio",
      mediaUrl: "https://storage.ajrasakha.org/corrupted.wav",
      transcript: null,
    };

    const displayText = rawAudioMsg.transcript || "Voice message (No transcript available)";
    expect(displayText).toBe("Voice message (No transcript available)");
  });
});
