import { test, expect } from '@fixtures/test-fixtures';
import {
  hasHorizontalOverflow,
  mockAjrasakhaHttpError,
  setupAuthenticatedSession,
} from '@utils/test-helpers';

/**
 * MODULE J: End-to-End Regression Suite (Original Ajrasakha Frontend)
 */
test.describe('Module J: Critical Path Regression Suite (Ajrasakha)', () => {
  test('REG-01: Unauthenticated root redirects cleanly to /auth login page', async ({
    page,
    aceHomePage,
  }) => {
    await aceHomePage.goto();
    await expect(page).toHaveURL(/\/auth/);
    await aceHomePage.expectAuthElementsVisible();
  });

  test('REG-02: /auth empty submission displays validation feedback', async ({ aceHomePage }) => {
    await aceHomePage.gotoAuth();
    await aceHomePage.signInButton.click();
    await expect(aceHomePage.authValidationErrors.first()).toBeVisible();
  });

  test('REG-03: Authenticated /home Playground renders VoiceRecorderCard', async ({
    page,
    aceHomePage,
  }) => {
    await setupAuthenticatedSession(page, 'admin');
    await aceHomePage.gotoHome();
    await expect(aceHomePage.voiceMicButton).toBeVisible();
    await expect(aceHomePage.questionsCardHeading).toBeVisible();
  });

  test('REG-04: Language switching to Hindi works in VoiceRecorderCard', async ({
    page,
    aceHomePage,
  }) => {
    await setupAuthenticatedSession(page, 'admin');
    await aceHomePage.gotoHome();

    await aceHomePage.voiceLanguageTrigger.click();
    await page.getByRole('option', { name: /Hindi/i }).click();
    await expect(aceHomePage.voiceLanguageTrigger).toContainText(/Hindi/i);
  });

  test('REG-05: Mobile viewport layout on /auth remains usable without horizontal scroll', async ({
    page,
    aceHomePage,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await aceHomePage.gotoAuth();
    await aceHomePage.expectAuthElementsVisible();

    const overflow = await hasHorizontalOverflow(page);
    expect(overflow).toBe(false);
  });

  test('REG-06: /home handles API 500 error gracefully without crashing', async ({
    page,
    aceHomePage,
  }) => {
    await setupAuthenticatedSession(page, 'admin');
    await mockAjrasakhaHttpError(page, '**/api/context**', 500);
    await aceHomePage.gotoHome();

    await expect(aceHomePage.voiceMicButton).toBeVisible();
  });
});
