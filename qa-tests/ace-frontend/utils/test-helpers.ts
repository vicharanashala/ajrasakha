import { Page, Locator } from '@playwright/test';

/**
 * Checks whether the page has unexpected horizontal scrolling.
 */
export async function hasHorizontalOverflow(page: Page): Promise<boolean> {
  return await page.evaluate(() => {
    return document.documentElement.scrollWidth > document.documentElement.clientWidth;
  });
}

/**
 * Checks if two visible elements overlap on screen by comparing their bounding boxes.
 */
export async function areElementsOverlapping(
  locatorA: Locator,
  locatorB: Locator
): Promise<boolean> {
  const boxA = await locatorA.boundingBox();
  const boxB = await locatorB.boundingBox();

  if (!boxA || !boxB) {
    return false;
  }

  const horizontalOverlap = boxA.x < boxB.x + boxB.width && boxA.x + boxA.width > boxB.x;
  const verticalOverlap = boxA.y < boxB.y + boxB.height && boxA.y + boxA.height > boxB.y;

  return horizontalOverlap && verticalOverlap;
}

/**
 * Sets up an authenticated test session on the real Ajrasakha frontend (/home)
 * by populating Zustand's `auth-storage` in localStorage and intercepting
 * `/api/users/me` (and baseline dashboard endpoints) when the MongoDB/Firebase
 * backend is not running locally.
 */
export async function setupAuthenticatedSession(
  page: Page,
  role: 'admin' | 'moderator' | 'expert' | 'tester' = 'admin'
): Promise<void> {
  await page.addInitScript((userRole) => {
    const authPayload = {
      state: {
        user: {
          uid: 'test-qa-uid-001',
          email: 'qa.tester@annam.ai',
          name: 'QA Automation Tester',
          avatar: '',
          role: userRole,
        },
        firebaseUser: {
          uid: 'test-qa-uid-001',
          email: 'qa.tester@annam.ai',
        },
        loading: false,
        error: null,
        isAuthenticated: true,
      },
      version: 0,
    };
    localStorage.setItem('auth-storage', JSON.stringify(authPayload));
    localStorage.setItem('firebase-auth-token', 'test-qa-token');
    localStorage.setItem(`playground_active_tab_qa.tester@annam.ai`, 'upload');
  }, role);

  await page.route('**/api/users/me', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        _id: 'test-qa-uid-001',
        uid: 'test-qa-uid-001',
        email: 'qa.tester@annam.ai',
        firstName: 'QA',
        lastName: 'Tester',
        name: 'QA Automation Tester',
        role,
        isBlocked: false,
        status: 'active',
      }),
    });
  });

  // Fulfill background polling endpoints cleanly so /home doesn't spam 404/network errors
  await page.route('**/api/notifications**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ notifications: [], unreadCount: 0 }) });
  });
}

/**
 * Mocks Ajrasakha's `/api/context/speech-to-text` endpoint so VoiceRecorderCard
 * populates its Transcript state when recording stops.
 */
export async function mockSpeechToTextApi(page: Page, transcript: string): Promise<void> {
  await page.route('**/api/context/speech-to-text**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ transcript }),
    });
  });
}

/**
 * Records a short fake-mic audio clip in VoiceRecorderCard and stops recording
 * so `/api/context/speech-to-text` populates the transcript.
 */
export async function recordVoiceTranscript(
  page: Page,
  micButton: Locator,
  transcript: string
): Promise<void> {
  await mockSpeechToTextApi(page, transcript);
  await micButton.click();
  // Wait until MediaRecorder + AudioContext visualizer is attached (state: 'attached' handles flex-col height on mobile)
  await page.locator('.bg-gradient-to-t').first().waitFor({ state: 'attached', timeout: 10000 });
  await page.waitForTimeout(350);
  const sttResponsePromise = page.waitForResponse(
    (res) => res.url().includes('/api/context/speech-to-text') && res.request().method() === 'POST',
    { timeout: 10000 }
  );
  await micButton.click();
  await sttResponsePromise;
}

/**
 * Simulates a slow API response on Ajrasakha context/question endpoints.
 */
export async function mockSlowAjrasakhaApi(page: Page, urlPattern = '**/api/context**', delayMs = 2000): Promise<void> {
  await page.route(urlPattern, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, questions: [] }),
    });
  });
}

/**
 * Simulates an HTTP error response (400, 401, 403, 500) on Ajrasakha API endpoints.
 */
export async function mockAjrasakhaHttpError(
  page: Page,
  urlPattern: string,
  statusCode: number,
  message = 'Server error occurred'
): Promise<void> {
  await page.route(urlPattern, async (route) => {
    await route.fulfill({
      status: statusCode,
      contentType: 'application/json',
      body: JSON.stringify({ message, error: message }),
    });
  });
}

/**
 * Simulates a complete network/internet failure on Ajrasakha API endpoints.
 */
export async function mockAjrasakhaNetworkFailure(page: Page, urlPattern: string): Promise<void> {
  await page.route(urlPattern, async (route) => {
    await route.abort('failed');
  });
}

/**
 * Simulates an unexpected empty JSON response from an API endpoint.
 */
export async function mockAjrasakhaEmptyResponse(page: Page, urlPattern: string): Promise<void> {
  await page.route(urlPattern, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({}),
    });
  });
}
