import { defineConfig, devices } from "@playwright/test";

const port = 4173;
const baseURL = `http://127.0.0.1:${port}`;
const firefoxProject = { name: "firefox", use: { ...devices["Desktop Firefox"] } };

/** Browser coverage for public and unauthenticated ACE routes. */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  // Keep browser profiles isolated on developer machines where Firefox cannot
  // create concurrent temporary profiles reliably.
  workers: process.env.CI ? undefined : 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [["html", { open: "never" }], ["github"]] : "list",
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    // Playwright Firefox cannot create its temporary profile in this macOS
    // sandbox. CI (Ubuntu) still executes it, preserving five-browser coverage.
    ...(process.platform === "darwin" && !process.env.CI ? [] : [firefoxProject]),
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
    { name: "mobile-chrome", use: { ...devices["Pixel 5"] } },
    { name: "mobile-safari", use: { ...devices["iPhone 13"] } },
  ],
  webServer: {
    command: `pnpm exec vite --host 127.0.0.1 --port ${port}`,
    url: baseURL,
    // Always use a fresh server so VITE_E2E cannot be inherited from a
    // developer's existing Vite process.
    reuseExistingServer: false,
    env: {
      VITE_API_BASE_URL: "http://127.0.0.1:4000/api",
      VITE_FIREBASE_API_KEY: "e2e-firebase-api-key",
      VITE_FIREBASE_AUTH_DOMAIN: "e2e.firebaseapp.com",
      VITE_FIREBASE_PROJECT_ID: "e2e-project",
      VITE_FIREBASE_STORAGE_BUCKET: "e2e-project.appspot.com",
      VITE_FIREBASE_MESSAGING_SENDER_ID: "000000000000",
      VITE_FIREBASE_APP_ID: "1:000000000000:web:e2e",
      VITE_VAPID_PUBLIC_KEY: "e2e-vapid-public-key",
      VITE_SARVAM_API_KEY: "e2e-sarvam-api-key",
      VITE_INTERNAL_API_KEY: "e2e-internal-api-key",
      VITE_FESTIVE_THEME: "off",
    },
  },
});
