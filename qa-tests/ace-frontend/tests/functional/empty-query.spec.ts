import { test, expect } from '@fixtures/test-fixtures';
import { setupAuthenticatedSession } from '@utils/test-helpers';

/**
 * MODULE E: Empty Query & Input Validation (Ajrasakha /auth & /home)
 */
test.describe('Module E: Empty Query & Input Validation (Ajrasakha)', () => {
  test('VAL-01: Submitting empty /auth login form displays validation errors', async ({
    aceHomePage,
  }) => {
    await aceHomePage.gotoAuth();
    await aceHomePage.signInButton.click();

    await expect(aceHomePage.authValidationErrors.first()).toBeVisible();
  });

  test('VAL-02: Submitting whitespace-only email on /auth triggers validation error', async ({
    aceHomePage,
  }) => {
    await aceHomePage.gotoAuth();
    await aceHomePage.emailInput.fill('     ');
    await aceHomePage.passwordInput.fill('     ');
    await aceHomePage.signInButton.click();

    await expect(aceHomePage.authValidationErrors.first()).toBeVisible();
  });

  test('VAL-03: Submitting invalid email format on /auth triggers HTML5 email validation', async ({
    aceHomePage,
  }) => {
    await aceHomePage.gotoAuth();
    await aceHomePage.emailInput.fill('not-an-email');
    await aceHomePage.passwordInput.fill('ValidPass123!');
    await aceHomePage.signInButton.click();

    const isTypeMismatch = await aceHomePage.emailInput.evaluate(
      (el: HTMLInputElement) => el.validity.typeMismatch
    );
    expect(isTypeMismatch).toBe(true);
  });

  test('VAL-04: Signup mode shows Full Name and Confirm Password fields', async ({
    aceHomePage,
  }) => {
    await aceHomePage.gotoAuth();
    await aceHomePage.switchToSignupButton.click();

    await expect(aceHomePage.nameInput).toBeVisible();
    await expect(aceHomePage.confirmPasswordInput).toBeVisible();
  });

  test('VAL-05: VoiceRecorderCard Submit button is disabled when transcript is empty', async ({
    page,
    aceHomePage,
  }) => {
    await setupAuthenticatedSession(page, 'admin');
    await aceHomePage.gotoHome();

    await expect(aceHomePage.voiceSubmitButton).toBeDisabled();
    await expect(aceHomePage.voiceClearButton).toBeDisabled();
  });
});
