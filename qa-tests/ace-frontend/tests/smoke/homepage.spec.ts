import { test, expect } from '@fixtures/test-fixtures';
import { setupAuthenticatedSession } from '@utils/test-helpers';

/**
 * MODULE A: Application Accessibility and Smoke Testing (Original Ajrasakha Frontend)
 * Target: http://localhost:5173 (https://github.com/vicharanashala/ajrasakha)
 */
test.describe('Module A: Smoke & Accessibility Tests (Ajrasakha)', () => {
  test('SMK-01: Application opens successfully and redirects unauthenticated users to /auth', async ({
    page,
    aceHomePage,
  }) => {
    const response = await page.goto('/');
    expect(response).not.toBeNull();
    expect(response!.status()).toBeLessThan(400);
    await expect(page).toHaveURL(/\/auth/);
    await expect(aceHomePage.authCardTitle).toBeVisible();
  });

  test('SMK-02: Homepage (/auth) loads without critical frontend console or page errors', async ({
    page,
    aceHomePage,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    await aceHomePage.goto();
    await aceHomePage.expectAuthElementsVisible();

    // Note: With placeholder VITE_FIREBASE_API_KEY in .env.example, Firebase Analytics
    // logs 400 errors. Keeping strict assertion to honestly report environment/config defects.
    expect(consoleErrors, 'No console errors should occur on homepage load').toEqual([]);
    expect(pageErrors, 'No uncaught page exceptions should occur on homepage load').toEqual([]);
  });

  test('SMK-03: Main page title and card heading are visible', async ({ page, aceHomePage }) => {
    await aceHomePage.gotoAuth();
    await expect(page).toHaveTitle(/Ajrasakha/i);
    await expect(aceHomePage.authCardTitle).toContainText(/Welcome Back/i);
  });

  test('SMK-04: Email and Password input fields are visible and editable', async ({
    aceHomePage,
  }) => {
    await aceHomePage.gotoAuth();
    await expect(aceHomePage.emailInput).toBeVisible();
    await expect(aceHomePage.emailInput).toBeEditable();
    await expect(aceHomePage.passwordInput).toBeVisible();
    await expect(aceHomePage.passwordInput).toBeEditable();
  });

  test('SMK-05: Sign In submit button is visible and enabled', async ({ aceHomePage }) => {
    await aceHomePage.gotoAuth();
    await expect(aceHomePage.signInButton).toBeVisible();
    await expect(aceHomePage.signInButton).toBeEnabled();
  });

  test('SMK-06: Auth navigation controls (Sign up and Forgot password) are visible', async ({
    aceHomePage,
  }) => {
    await aceHomePage.gotoAuth();
    await expect(aceHomePage.switchToSignupButton).toBeVisible();
    await expect(aceHomePage.forgotPasswordButton).toBeVisible();
  });

  test('SMK-07: Authenticated /home Playground renders VoiceRecorderCard controls', async ({
    page,
    aceHomePage,
  }) => {
    await setupAuthenticatedSession(page, 'admin');
    await aceHomePage.gotoHome();

    await expect(aceHomePage.voiceMicButton).toBeVisible();
    await expect(aceHomePage.questionsCardHeading).toBeVisible();
    await expect(aceHomePage.voiceSubmitButton).toBeVisible();
  });

  test('SMK-08: Application does not render an unexpected blank page', async ({
    page,
    aceHomePage,
  }) => {
    await aceHomePage.gotoAuth();
    const bodyText = await page.locator('body').innerText();
    expect(bodyText.trim().length).toBeGreaterThan(20);
  });
});
