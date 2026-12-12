import { test, expect } from '@fixtures/test-fixtures';
import {
  mockAjrasakhaNetworkFailure,
  mockSlowAjrasakhaApi,
  recordVoiceTranscript,
  setupAuthenticatedSession,
} from '@utils/test-helpers';

/**
 * MODULE I (Part 1): Network Error & Recovery Testing (Ajrasakha Frontend)
 */
test.describe('Module I: Network Error & Recovery Testing (Ajrasakha)', () => {
  test('NET-01: Handles complete network failure on /api/context without crashing UI', async ({
    page,
    aceHomePage,
  }) => {
    await setupAuthenticatedSession(page, 'admin');
    await mockAjrasakhaNetworkFailure(page, '**/api/context');

    await aceHomePage.gotoHome();
    await recordVoiceTranscript(page, aceHomePage.voiceMicButton, 'Wheat rust query');
    await expect(page.getByText('Wheat rust query')).toBeVisible();

    await aceHomePage.voiceSubmitButton.click();
    await expect(aceHomePage.voiceSubmitButton).toBeEnabled();
  });

  test('NET-02: Handles slow API response gracefully with Sending... loading state', async ({
    page,
    aceHomePage,
  }) => {
    await setupAuthenticatedSession(page, 'admin');
    await mockSlowAjrasakhaApi(page, '**/api/context', 1200);

    await aceHomePage.gotoHome();
    await recordVoiceTranscript(page, aceHomePage.voiceMicButton, 'Rice irrigation query');
    await expect(page.getByText('Rice irrigation query')).toBeVisible();

    await aceHomePage.voiceSubmitButton.click();
    await expect(page.getByText(/Sending\.\.\./i)).toBeVisible();
  });

  test('NET-03: Application recovers and succeeds after network failure is resolved', async ({
    page,
    aceHomePage,
  }) => {
    let shouldFail = true;
    await setupAuthenticatedSession(page, 'admin');
    await page.route('**/api/context', async (route) => {
      if (shouldFail) {
        await route.abort('failed');
      } else {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true }),
        });
      }
    });

    await aceHomePage.gotoHome();
    await recordVoiceTranscript(page, aceHomePage.voiceMicButton, 'Recovery test query');
    await expect(page.getByText('Recovery test query')).toBeVisible();

    // First attempt fails
    await aceHomePage.voiceSubmitButton.click();
    await expect(aceHomePage.voiceSubmitButton).toBeEnabled();

    // Second attempt succeeds
    shouldFail = false;
    await aceHomePage.voiceSubmitButton.click();
    await expect(page.getByText('Your speech will appear here...')).toBeVisible();
  });
});
