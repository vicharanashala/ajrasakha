import { test, expect } from '@fixtures/test-fixtures';
import {
  mockAjrasakhaHttpError,
  recordVoiceTranscript,
  setupAuthenticatedSession,
} from '@utils/test-helpers';

/**
 * MODULE H: Voice Input Testing (Original Ajrasakha VoiceRecorderCard)
 * Clearly separates Real Browser MediaRecorder/UI Checks from Mocked STT API Scenarios.
 */
test.describe('Module H: Voice Input Testing (Ajrasakha)', () => {
  test.describe('1. Real Browser Control & Capability Checks', () => {
    test('VOC-01: Microphone button is visible and enabled in VoiceRecorderCard', async ({
      page,
      aceHomePage,
    }) => {
      await setupAuthenticatedSession(page, 'admin');
      await aceHomePage.gotoHome();

      await expect(aceHomePage.voiceMicButton).toBeVisible();
      await expect(aceHomePage.voiceMicButton).toBeEnabled();
    });

    test('VOC-02: Clicking microphone button starts recording and disables language selector', async ({
      page,
      aceHomePage,
    }) => {
      await setupAuthenticatedSession(page, 'admin');
      await aceHomePage.gotoHome();

      await aceHomePage.voiceMicButton.click();
      await expect(aceHomePage.voiceLanguageTrigger).toBeDisabled();
    });

    test('VOC-03: Handles microphone permission denied without crashing VoiceRecorderCard', async ({
      page,
      aceHomePage,
    }) => {
      const voicePageErrors: string[] = [];
      page.on('pageerror', (err) => {
        // Ignore Firebase Analytics config-fetch error already tracked in SMK-02 (AJR-BUG-003)
        if (!err.message.includes('analytics/config-fetch-failed')) {
          voicePageErrors.push(err.message);
        }
      });

      await setupAuthenticatedSession(page, 'admin');
      await page.addInitScript(() => {
        if (navigator.mediaDevices) {
          navigator.mediaDevices.getUserMedia = async () => {
            throw new DOMException('Permission denied', 'NotAllowedError');
          };
        }
      });

      await aceHomePage.gotoHome();
      await aceHomePage.voiceMicButton.click();

      expect(voicePageErrors).toEqual([]);
      await expect(aceHomePage.voiceSubmitButton).toBeDisabled();
    });
  });

  test.describe('2. Mocked Speech-to-Text API Scenarios', () => {
    test('VOC-04 [Mocked STT]: Handles /api/context/speech-to-text HTTP 500 gracefully', async ({
      page,
      aceHomePage,
    }) => {
      await setupAuthenticatedSession(page, 'admin');
      await mockAjrasakhaHttpError(page, '**/api/context/speech-to-text**', 500, 'STT Error');

      await aceHomePage.gotoHome();
      await aceHomePage.voiceMicButton.click();
      await page.locator('.bg-gradient-to-t').first().waitFor({ state: 'attached', timeout: 10000 });
      await page.waitForTimeout(350);
      const sttPromise = page.waitForResponse(
        (res) => res.url().includes('/api/context/speech-to-text') && res.status() === 500,
        { timeout: 10000 }
      );
      await aceHomePage.voiceMicButton.click();
      await sttPromise;

      await expect(aceHomePage.voiceSubmitButton).toBeDisabled();
    });

    test('VOC-05 [Mocked STT]: Handles empty voice transcription without enabling Submit', async ({
      page,
      aceHomePage,
    }) => {
      await setupAuthenticatedSession(page, 'admin');

      await aceHomePage.gotoHome();
      await recordVoiceTranscript(page, aceHomePage.voiceMicButton, '   ');

      await expect(aceHomePage.voiceSubmitButton).toBeDisabled();
    });

    test('VOC-06 [Mocked STT]: Successful transcription populates Transcript and enables Submit', async ({
      page,
      aceHomePage,
    }) => {
      const spokenText = 'How can I protect wheat crops from rust disease?';
      await setupAuthenticatedSession(page, 'admin');

      await aceHomePage.gotoHome();
      await recordVoiceTranscript(page, aceHomePage.voiceMicButton, spokenText);

      await expect(page.getByText(spokenText)).toBeVisible();
      await expect(aceHomePage.voiceSubmitButton).toBeEnabled();
    });

    test('VOC-07 [Mocked STT]: Submitting transcribed voice text triggers /api/context POST', async ({
      page,
      aceHomePage,
    }) => {
      const spokenText = 'What is the best time to irrigate rice?';
      let contextPosted = false;
      await setupAuthenticatedSession(page, 'admin');
      await page.route('**/api/context', async (route) => {
        contextPosted = true;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true }),
        });
      });

      await aceHomePage.gotoHome();
      await recordVoiceTranscript(page, aceHomePage.voiceMicButton, spokenText);
      await expect(page.getByText(spokenText)).toBeVisible();

      await aceHomePage.voiceSubmitButton.click();
      expect(contextPosted).toBe(true);
    });
  });
});
