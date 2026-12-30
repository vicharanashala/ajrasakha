import { test, expect, devices } from '@playwright/test';
declare const require: any;
declare const process: any;
// Forces Playwright to emulate a standard mobile phone screen layout
test.use({
  ...devices['iPhone 14'],
});

test.describe('Tester Dashboard Frontend - Mobile Responsive Layout Verification', () => {
  test('should gracefully toggle and render the navigation mobile drawer menu on compact screens', async ({ page }) => {
    // 1. Load the local Tester Dashboard UI directly
    const path = require('path');
const dashboardPath = `file:///${path.resolve(process.cwd(), 'frontend/dashboard.html').replace(/\\/g, '/')}`;
await page.goto(dashboardPath, { waitUntil: 'domcontentloaded' });

    // 2. Locate and assert the mobile hamburger menu button is visible
    const mobileMenuButton = page.locator('button[aria-label*="menu"], button:has-text("Menu"), .mobile-menu-btn').first();
    await expect(mobileMenuButton).toBeVisible();

    // Execute click event to toggle open the hidden navigation drawer panel
    await mobileMenuButton.click();

    // 3. Assert that the hidden navigation drawer panel becomes visible
    const mobileNavOverlay = page.locator('[role="dialog"], [role="menu"], .drawer-content, nav.mobile-nav').first();
    await expect(mobileNavOverlay).toBeVisible();

    // 4. Confirm that core admin dashboard links are visible inside the drawer
    await expect(page.getByText('Analytics')).toBeVisible();
    await expect(page.getByText('Logs')).toBeVisible();
    await expect(page.getByText('Queue')).toBeVisible();
  });
});