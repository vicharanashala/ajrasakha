import { test, expect } from '@fixtures/test-fixtures';
import {
  mockAjrasakhaEmptyResponse,
  mockAjrasakhaHttpError,
  recordVoiceTranscript,
  setupAuthenticatedSession,
} from '@utils/test-helpers';

/**
 * MODULE I (Part 2): Server Error & Security Hygiene Testing (Ajrasakha Frontend)
 */
test.describe('Module I: Server Error & Security Hygiene Testing (Ajrasakha)', () => {
  test('SRV-01: Handles HTTP 400 Bad Request cleanly without crashing', async ({
    page,
    aceHomePage,
  }) => {
    await setupAuthenticatedSession(page, 'admin');
    await mockAjrasakhaHttpError(page, '**/api/context', 400, 'Bad Request');

    await aceHomePage.gotoHome();
    await recordVoiceTranscript(page, aceHomePage.voiceMicButton, 'HTTP 400 test');
    await expect(page.getByText('HTTP 400 test')).toBeVisible();
    await aceHomePage.voiceSubmitButton.click();

    await expect(aceHomePage.voiceSubmitButton).toBeEnabled();
  });

  test('SRV-02: Redirects to /auth and clears session on HTTP 401 Unauthorized', async ({
    page,
    aceHomePage,
  }) => {
    await setupAuthenticatedSession(page, 'admin');
    await mockAjrasakhaHttpError(page, '**/api/context', 401, 'Unauthorized');

    await aceHomePage.gotoHome();
    await recordVoiceTranscript(page, aceHomePage.voiceMicButton, 'HTTP 401 test');
    await expect(page.getByText('HTTP 401 test')).toBeVisible();
    await aceHomePage.voiceSubmitButton.click();

    await expect(page).toHaveURL(/\/auth/);
  });

  test('SRV-03: Handles HTTP 403 Forbidden cleanly', async ({ page, aceHomePage }) => {
    await setupAuthenticatedSession(page, 'admin');
    await mockAjrasakhaHttpError(page, '**/api/context', 403, 'Forbidden');

    await aceHomePage.gotoHome();
    await recordVoiceTranscript(page, aceHomePage.voiceMicButton, 'HTTP 403 test');
    await expect(page.getByText('HTTP 403 test')).toBeVisible();
    await aceHomePage.voiceSubmitButton.click();

    await expect(aceHomePage.voiceSubmitButton).toBeEnabled();
  });

  test('SRV-04: Handles HTTP 500 Internal Server Error gracefully', async ({
    page,
    aceHomePage,
  }) => {
    await setupAuthenticatedSession(page, 'admin');
    await mockAjrasakhaHttpError(page, '**/api/context', 500, 'Internal Server Error');

    await aceHomePage.gotoHome();
    await recordVoiceTranscript(page, aceHomePage.voiceMicButton, 'HTTP 500 test');
    await expect(page.getByText('HTTP 500 test')).toBeVisible();
    await aceHomePage.voiceSubmitButton.click();

    await expect(aceHomePage.voiceSubmitButton).toBeEnabled();
  });

  test('SRV-05: Handles unexpected empty response body without crashing', async ({
    page,
    aceHomePage,
  }) => {
    await setupAuthenticatedSession(page, 'admin');
    await mockAjrasakhaEmptyResponse(page, '**/api/context');

    await aceHomePage.gotoHome();
    await recordVoiceTranscript(page, aceHomePage.voiceMicButton, 'Empty response test');
    await expect(page.getByText('Empty response test')).toBeVisible();
    await aceHomePage.voiceSubmitButton.click();

    await expect(aceHomePage.voiceSubmitButton).toBeVisible();
  });

  test('SRV-06: Sensitive backend details are not rendered in visible DOM on 500 error', async ({
    page,
    aceHomePage,
  }) => {
    await setupAuthenticatedSession(page, 'admin');
    await mockAjrasakhaHttpError(
      page,
      '**/api/context',
      500,
      'SQLSTATE[HY000] at /var/www/ace/db.ts:42 secret_token'
    );

    await aceHomePage.gotoHome();
    await recordVoiceTranscript(page, aceHomePage.voiceMicButton, 'Security hygiene test');
    await expect(page.getByText('Security hygiene test')).toBeVisible();
    await aceHomePage.voiceSubmitButton.click();

    const bodyText = await page.locator('body').innerText();
    expect(bodyText).not.toMatch(/SQLSTATE|\/var\/www\/ace|secret_token/i);
  });
});
