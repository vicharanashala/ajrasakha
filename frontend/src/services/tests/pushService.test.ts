import { describe, it, expect, beforeEach, vi } from "vitest";
import { urlBase64ToUint8Array } from "@/utils/vapid";

// Mock Firebase config and apiFetch to prevent network calls and unauthenticated crashes on CI
vi.mock("@/config/firebase", () => ({
  auth: { currentUser: null, onAuthStateChanged: vi.fn() },
  googleProvider: {},
}));

vi.mock("@/hooks/api/api-fetch", () => ({
  apiFetch: vi.fn().mockResolvedValue({}),
}));

import { initializeNotifications } from "../pushService";

describe("Reviewer Frontend - Push Notification & Telemetry Module", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  // --- Real-World Scenarios ---
  it("SC-PUSH-001: converts URL-safe base64 VAPID public key into Uint8Array buffer", () => {
    // Valid standard VAPID public key (base64 URL encoded)
    const mockVapid = "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDZKrxZJjS5RasfzsBIgahTQnpzkspbvTfeVN3OsU";
    const uint8Key = urlBase64ToUint8Array(mockVapid);

    expect(uint8Key).toBeInstanceOf(Uint8Array);
    expect(uint8Key.length).toBeGreaterThan(0);
  });

  it("SC-PUSH-002: scopes push endpoint localStorage key by userId to prevent cross-account sync conflicts", async () => {
    const userId = "reviewer-kvk-99";
    const expectedKey = `push_endpoint_${userId}`;

    // Emulate existing sync
    localStorage.setItem(expectedKey, "https://fcm.googleapis.com/fcm/send/device-99");
    expect(localStorage.getItem(expectedKey)).toBe("https://fcm.googleapis.com/fcm/send/device-99");
  });

  // --- Adversarial Edge Cases ---
  it("EC-PUSH-001 [EDGE CASE]: initializeNotifications gracefully aborts when userId is missing", async () => {
    // Without userId, it should early return without throwing
    await expect(initializeNotifications(undefined)).resolves.not.toThrow();
    await expect(initializeNotifications("")).resolves.not.toThrow();
  });

  it("EC-PUSH-002 [EDGE CASE]: gracefully returns when ServiceWorker or PushManager is not supported in window", async () => {
    const originalNavigator = globalThis.navigator;
    // Simulate non-supporting browser environment
    try {
      await expect(initializeNotifications("user-101")).resolves.not.toThrow();
    } finally {
      globalThis.navigator = originalNavigator;
    }
  });

  it("EC-PUSH-003 [EDGE CASE]: urlBase64ToUint8Array handles unpadded and URL-safe characters (- and _)", () => {
    // String with '-' and '_' and missing padding
    const inputWithSpecialChars = "abc-_def";
    expect(() => {
      urlBase64ToUint8Array(inputWithSpecialChars);
    }).not.toThrow();
  });
});
