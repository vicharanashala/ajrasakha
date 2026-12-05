import { Page, Locator, expect } from '@playwright/test';

/**
 * Page Object Model (POM) for the Original Ajrasakha (ACE) Web Application.
 *
 * Integrated with: https://github.com/vicharanashala/ajrasakha
 * Frontend URL: http://localhost:5173
 *
 * Contains verified DOM locators for:
 *  1. Auth Gate (/auth) — Firebase login, signup, and forgot-password form.
 *  2. Authenticated Workspace (/home) — Playground, VoiceRecorderCard, and API feedback.
 */
export class AceHomePage {
  readonly page: Page;

  // --- Auth Page (/auth) Locators (Verified against live Ajrasakha DOM) ---
  readonly authCardTitle: Locator;
  readonly authLogo: Locator;
  readonly emailInput: Locator;
  readonly passwordInput: Locator;
  readonly nameInput: Locator;
  readonly confirmPasswordInput: Locator;
  readonly signInButton: Locator;
  readonly signUpSubmitButton: Locator;
  readonly switchToSignupButton: Locator;
  readonly switchToLoginButton: Locator;
  readonly forgotPasswordButton: Locator;
  readonly authValidationErrors: Locator;

  // --- Authenticated Workspace (/home) & VoiceRecorderCard Locators ---
  readonly voiceTabTrigger: Locator;
  readonly voiceLanguageTrigger: Locator;
  readonly voiceMicButton: Locator;
  readonly voiceClearButton: Locator;
  readonly voiceSubmitButton: Locator;
  readonly voiceTranscriptArea: Locator;
  readonly questionsCardHeading: Locator;
  readonly toastRegion: Locator;

  constructor(page: Page) {
    this.page = page;

    // /auth locators (from frontend/src/features/auth/components/AuthForm.tsx & AuthFields.tsx)
    this.authCardTitle = page.locator('[data-slot="card-title"]');
    this.authLogo = page.getByRole('img', { name: /Annam Logo/i });
    this.emailInput = page.getByLabel('Email Address');
    this.passwordInput = page.getByLabel('Password', { exact: true });
    this.nameInput = page.getByLabel('Full Name');
    this.confirmPasswordInput = page.getByLabel('Confirm Password');
    this.signInButton = page.getByRole('button', { name: /^Sign In$/i });
    this.signUpSubmitButton = page.getByRole('button', { name: /^Create Account$/i });
    this.switchToSignupButton = page.getByRole('button', { name: /Switch to signup/i });
    this.switchToLoginButton = page.getByRole('button', { name: /Back to sign in|Sign in/i });
    this.forgotPasswordButton = page.getByRole('button', { name: /Forgot password\?/i });
    this.authValidationErrors = page.locator('p.text-red-500');

    // /home Playground & VoiceRecorderCard locators (from frontend/src/components/voice-recorder-card.tsx)
    this.voiceTabTrigger = page.getByRole('tab', { name: /voice|record|playground/i });
    this.voiceLanguageTrigger = page.getByRole('combobox').first();
    this.voiceMicButton = page.getByTitle('Toggle recording');
    this.voiceClearButton = page.getByRole('button', { name: /Clear/i });
    this.voiceSubmitButton = page.getByRole('button', { name: /Submit|Sending/i });
    this.voiceTranscriptArea = page.locator('text=Transcript').locator('..').locator('..');
    this.questionsCardHeading = page.getByText('Questions', { exact: true });
    this.toastRegion = page.locator('[data-sonner-toaster], [role="region"][aria-label*="Notifications"]');
  }

  /**
   * Navigates to the Ajrasakha application root (which redirects to /auth when unauthenticated).
   */
  async goto(): Promise<void> {
    await this.page.goto('/');
  }

  /**
   * Navigates directly to /auth.
   */
  async gotoAuth(): Promise<void> {
    await this.page.goto('/auth');
  }

  /**
   * Navigates directly to /home (requires authenticated session via setupAuthenticatedSession).
   */
  async gotoHome(): Promise<void> {
    await this.page.goto('/home');
  }

  /**
   * Verifies that the core /auth login elements are visible.
   */
  async expectAuthElementsVisible(): Promise<void> {
    await expect(this.authCardTitle).toBeVisible();
    await expect(this.emailInput).toBeVisible();
    await expect(this.passwordInput).toBeVisible();
    await expect(this.signInButton).toBeVisible();
  }
}
