import { test, expect } from '@fixtures/test-fixtures';
import {
  areElementsOverlapping,
  hasHorizontalOverflow,
  setupAuthenticatedSession,
} from '@utils/test-helpers';

/**
 * MODULE G: Mobile Responsiveness Testing (Original Ajrasakha Frontend)
 * Viewports: 320x568 (Small Mobile), 390x844 (Standard Mobile), 768x1024 (Tablet)
 */
const VIEWPORTS = [
  { name: 'Small Mobile (320x568)', width: 320, height: 568 },
  { name: 'Standard Mobile (390x844)', width: 390, height: 844 },
  { name: 'Tablet (768x1024)', width: 768, height: 1024 },
];

test.describe('Module G: Mobile Responsiveness Testing (Ajrasakha)', () => {
  for (const vp of VIEWPORTS) {
    test(`MOB-01 [${vp.name}]: /auth login page renders cleanly without horizontal overflow`, async ({
      page,
      aceHomePage,
    }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await aceHomePage.gotoAuth();

      await aceHomePage.expectAuthElementsVisible();
      const overflow = await hasHorizontalOverflow(page);
      expect(overflow, `Unexpected horizontal scroll on /auth at ${vp.name}`).toBe(false);
    });
  }

  test('MOB-02: /auth Sign In and Forgot password buttons do not overlap on 320px screen', async ({
    page,
    aceHomePage,
  }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await aceHomePage.gotoAuth();

    const overlap = await areElementsOverlapping(
      aceHomePage.signInButton,
      aceHomePage.forgotPasswordButton
    );
    expect(overlap, 'Sign In and Forgot password buttons must not overlap').toBe(false);
  });

  test('MOB-03: Authenticated /home VoiceRecorderCard Clear and Submit buttons do not overlap on mobile', async ({
    page,
    aceHomePage,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupAuthenticatedSession(page, 'admin');
    await aceHomePage.gotoHome();

    await expect(aceHomePage.voiceClearButton).toBeVisible();
    await expect(aceHomePage.voiceSubmitButton).toBeVisible();

    const overlap = await areElementsOverlapping(
      aceHomePage.voiceClearButton,
      aceHomePage.voiceSubmitButton
    );
    expect(overlap).toBe(false);
  });

  test('MOB-04: Authenticated /home VoiceRecorderCard has no horizontal overflow on standard mobile', async ({
    page,
    aceHomePage,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupAuthenticatedSession(page, 'admin');
    await aceHomePage.gotoHome();

    await expect(aceHomePage.voiceMicButton).toBeVisible();
    const overflow = await hasHorizontalOverflow(page);
    expect(overflow, 'Unexpected horizontal scroll on /home mobile view').toBe(false);
  });
});
