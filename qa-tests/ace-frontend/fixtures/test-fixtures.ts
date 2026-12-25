import { test as base } from '@playwright/test';
import { AceHomePage } from '@pages/ace-home.page';

/**
 * Custom Playwright Test Fixtures for the Original Ajrasakha Application.
 * Hits the real Vite frontend at ACE_BASE_URL (http://localhost:5173) directly.
 */
type AceFixtures = {
  aceHomePage: AceHomePage;
};

export const test = base.extend<AceFixtures>({
  aceHomePage: async ({ page }, use) => {
    const aceHomePage = new AceHomePage(page);
    await use(aceHomePage);
  },
});

export { expect } from '@playwright/test';
