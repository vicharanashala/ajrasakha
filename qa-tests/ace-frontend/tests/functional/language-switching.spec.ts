import { test, expect } from '@fixtures/test-fixtures';
import { setupAuthenticatedSession } from '@utils/test-helpers';

/**
 * MODULE D: Language Switching (Ajrasakha VoiceRecorderCard)
 */
test.describe('Module D: Language Switching (Ajrasakha)', () => {
  test('LNG-01: Switch language from Auto/English to Hindi', async ({ page, aceHomePage }) => {
    await setupAuthenticatedSession(page, 'admin');
    await aceHomePage.gotoHome();

    await aceHomePage.voiceLanguageTrigger.click();
    await page.getByRole('option', { name: /Hindi/i }).click();
    await expect(aceHomePage.voiceLanguageTrigger).toContainText(/Hindi/i);
  });

  test('LNG-02: Switch language from Hindi back to English (India)', async ({
    page,
    aceHomePage,
  }) => {
    await setupAuthenticatedSession(page, 'admin');
    await aceHomePage.gotoHome();

    await aceHomePage.voiceLanguageTrigger.click();
    await page.getByRole('option', { name: /Hindi/i }).click();

    await aceHomePage.voiceLanguageTrigger.click();
    await page.getByRole('option', { name: /English \(India\)/i }).click();
    await expect(aceHomePage.voiceLanguageTrigger).toContainText(/English \(India\)/i);
  });

  test('LNG-03: Switch language multiple times without UI errors', async ({
    page,
    aceHomePage,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await setupAuthenticatedSession(page, 'admin');
    await aceHomePage.gotoHome();

    for (const lang of [/Hindi/i, /English \(India\)/i, /Bengali/i, /Hindi/i]) {
      await aceHomePage.voiceLanguageTrigger.click();
      await page.getByRole('option', { name: lang }).click();
    }

    await expect(aceHomePage.voiceLanguageTrigger).toContainText(/Hindi/i);
    expect(pageErrors).toEqual([]);
  });

  test('LNG-04: Language dropdown offers Indian regional languages (Hindi, Bengali, Telugu, Marathi)', async ({
    page,
    aceHomePage,
  }) => {
    await setupAuthenticatedSession(page, 'admin');
    await aceHomePage.gotoHome();

    await aceHomePage.voiceLanguageTrigger.click();
    await expect(page.getByRole('option', { name: /Hindi/i })).toBeVisible();
    await expect(page.getByRole('option', { name: /Bengali/i })).toBeVisible();
    await expect(page.getByRole('option', { name: /Telugu/i })).toBeVisible();
    await expect(page.getByRole('option', { name: /Marathi/i })).toBeVisible();
  });
});
