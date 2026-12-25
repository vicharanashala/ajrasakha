import { test, expect } from '@fixtures/test-fixtures';
import englishData from '@test-data/english-queries.json';
import hindiData from '@test-data/hindi-queries.json';
import {
  hasHorizontalOverflow,
  mockAjrasakhaHttpError,
  mockSlowAjrasakhaApi,
  recordVoiceTranscript,
  setupAuthenticatedSession,
} from '@utils/test-helpers';

/**
 * MODULE B & C: English & Hindi Query Testing against Original Ajrasakha VoiceRecorderCard
 */
test.describe('Module B: Farmer Query Testing – English (Ajrasakha)', () => {
  test('ENQ-01: Transcribe and submit a valid English agricultural question', async ({
    page,
    aceHomePage,
  }) => {
    const sample = englishData.validQueries[0];
    let contextSubmitted = false;
    await setupAuthenticatedSession(page, 'admin');
    await page.route('**/api/context', async (route) => {
      contextSubmitted = true;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, id: 'ctx-1' }),
      });
    });

    await aceHomePage.gotoHome();
    await recordVoiceTranscript(page, aceHomePage.voiceMicButton, sample.query);
    await expect(page.getByText(sample.query)).toBeVisible();

    await expect(aceHomePage.voiceSubmitButton).toBeEnabled();
    await aceHomePage.voiceSubmitButton.click();
    expect(contextSubmitted).toBe(true);
  });

  test('ENQ-02: Transcribe multiple realistic English agricultural queries', async ({
    page,
    aceHomePage,
  }) => {
    const query = englishData.validQueries[1].query;
    await setupAuthenticatedSession(page, 'admin');

    await aceHomePage.gotoHome();
    await recordVoiceTranscript(page, aceHomePage.voiceMicButton, query);
    await expect(page.getByText(query)).toBeVisible();
  });

  test('ENQ-03: Submit button disables while context submission is in progress', async ({
    page,
    aceHomePage,
  }) => {
    await setupAuthenticatedSession(page, 'admin');
    await mockSlowAjrasakhaApi(page, '**/api/context', 900);

    await aceHomePage.gotoHome();
    await recordVoiceTranscript(page, aceHomePage.voiceMicButton, englishData.validQueries[0].query);
    await expect(page.getByText(englishData.validQueries[0].query)).toBeVisible();

    await aceHomePage.voiceSubmitButton.click();
    await expect(aceHomePage.voiceSubmitButton).toBeDisabled();
  });

  test('ENQ-04: Handle a long English agricultural question in Transcript card', async ({
    page,
    aceHomePage,
  }) => {
    await setupAuthenticatedSession(page, 'admin');

    await aceHomePage.gotoHome();
    await recordVoiceTranscript(page, aceHomePage.voiceMicButton, englishData.edgeCases.longQuery);
    await expect(page.getByText(englishData.edgeCases.longQuery)).toBeVisible();

    const overflow = await hasHorizontalOverflow(page);
    expect(overflow).toBe(false);
  });

  test('ENQ-05: Handle special characters in English agricultural query', async ({
    page,
    aceHomePage,
  }) => {
    await setupAuthenticatedSession(page, 'admin');

    await aceHomePage.gotoHome();
    await recordVoiceTranscript(page, aceHomePage.voiceMicButton, englishData.edgeCases.specialCharsQuery);
    await expect(page.getByText(englishData.edgeCases.specialCharsQuery)).toBeVisible();
  });

  test('ENQ-06: Display character count for entered transcript', async ({
    page,
    aceHomePage,
  }) => {
    const q = englishData.validQueries[0].query;
    await setupAuthenticatedSession(page, 'admin');

    await aceHomePage.gotoHome();
    await recordVoiceTranscript(page, aceHomePage.voiceMicButton, q);
    await expect(page.getByText(/chars/i)).toBeVisible();
  });

  test('ENQ-07: Display Sending... loading state during slow context API call', async ({
    page,
    aceHomePage,
  }) => {
    await setupAuthenticatedSession(page, 'admin');
    await mockSlowAjrasakhaApi(page, '**/api/context', 1000);

    await aceHomePage.gotoHome();
    await recordVoiceTranscript(page, aceHomePage.voiceMicButton, englishData.validQueries[1].query);
    await expect(page.getByText(englishData.validQueries[1].query)).toBeVisible();

    await aceHomePage.voiceSubmitButton.click();
    await expect(page.getByText(/Sending\.\.\./i)).toBeVisible();
  });

  test('ENQ-08: Clear button resets transcript cleanly', async ({ page, aceHomePage }) => {
    const q = englishData.validQueries[2].query;
    await setupAuthenticatedSession(page, 'admin');

    await aceHomePage.gotoHome();
    await recordVoiceTranscript(page, aceHomePage.voiceMicButton, q);
    await expect(page.getByText(q)).toBeVisible();

    await aceHomePage.voiceClearButton.click();
    await expect(page.getByText('Your speech will appear here...')).toBeVisible();
  });

  test('ENQ-09: Handle HTTP 500 error on context submission without crashing', async ({
    page,
    aceHomePage,
  }) => {
    await setupAuthenticatedSession(page, 'admin');
    await mockAjrasakhaHttpError(page, '**/api/context', 500, 'Internal Server Error');

    await aceHomePage.gotoHome();
    await recordVoiceTranscript(page, aceHomePage.voiceMicButton, englishData.validQueries[3].query);
    await expect(page.getByText(englishData.validQueries[3].query)).toBeVisible();

    await aceHomePage.voiceSubmitButton.click();
    await expect(aceHomePage.voiceSubmitButton).toBeEnabled();
  });
});

test.describe('Module C: Farmer Query Testing – Hindi (Ajrasakha)', () => {
  test('HIQ-01: Select Hindi language and render Devanagari Hindi transcript', async ({
    page,
    aceHomePage,
  }) => {
    const sample = hindiData.validQueries[0];
    await setupAuthenticatedSession(page, 'admin');

    await aceHomePage.gotoHome();
    await aceHomePage.voiceLanguageTrigger.click();
    await page.getByRole('option', { name: /Hindi/i }).click();

    await recordVoiceTranscript(page, aceHomePage.voiceMicButton, sample.query);
    await expect(page.getByText(sample.query)).toBeVisible();
  });

  test('HIQ-02: Submit Hindi agricultural query to /api/context', async ({ page, aceHomePage }) => {
    const sample = hindiData.validQueries[1];
    let submitted = false;
    await setupAuthenticatedSession(page, 'admin');
    await page.route('**/api/context', async (route) => {
      submitted = true;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true }),
      });
    });

    await aceHomePage.gotoHome();
    await recordVoiceTranscript(page, aceHomePage.voiceMicButton, sample.query);
    await expect(page.getByText(sample.query)).toBeVisible();

    await aceHomePage.voiceSubmitButton.click();
    expect(submitted).toBe(true);
  });

  test('HIQ-03: Interface layout does not break or overflow with long Hindi text', async ({
    page,
    aceHomePage,
  }) => {
    await setupAuthenticatedSession(page, 'admin');

    await aceHomePage.gotoHome();
    await recordVoiceTranscript(page, aceHomePage.voiceMicButton, hindiData.edgeCases.longQuery);
    await expect(page.getByText(hindiData.edgeCases.longQuery)).toBeVisible();

    const overflow = await hasHorizontalOverflow(page);
    expect(overflow).toBe(false);
  });

  test('HIQ-04: Selected Hindi language remains visible in selector', async ({
    page,
    aceHomePage,
  }) => {
    await setupAuthenticatedSession(page, 'admin');
    await aceHomePage.gotoHome();

    await aceHomePage.voiceLanguageTrigger.click();
    await page.getByRole('option', { name: /Hindi/i }).click();
    await expect(aceHomePage.voiceLanguageTrigger).toContainText(/Hindi/i);
  });
});
