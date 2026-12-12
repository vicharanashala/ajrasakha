# Bug Report — Original Ajrasakha (ACE) Web Application

**Repository:** `https://github.com/vicharanashala/ajrasakha` (`main`, commit `3868236f48e71af76e94cb77bd72d772478c7e8e`)  
**Tested Target:** `http://localhost:5173` (`ajrasakha/frontend`)

All defects below were **genuinely observed** during automated Playwright execution against the original `ajrasakha` frontend.

---

## AJR-BUG-001: VoiceRecorderCard Language Selector Is Hardcoded as Disabled

| Field | Details |
| :--- | :--- |
| **Bug ID** | `AJR-BUG-001` |
| **Bug Title** | Language selection dropdown in `VoiceRecorderCard` is permanently disabled |
| **Module** | Module C (Hindi Queries), Module D (Language Switching), Module J (Regression) |
| **Severity** | High |
| **Priority** | P1 |
| **Environment** | `http://localhost:5173/home` (Desktop Chrome 1280×720 & Mobile Chrome Pixel 5) |
| **Steps to Reproduce** | 1. Log into Ajrasakha `/home` and open the `Agents Interface` (`upload`) tab.<br>2. Locate the Language combobox next to `Voice Recorder` (`Auto Detection`).<br>3. Attempt to click or change the language to `Hindi` (`hi-IN`). |
| **Expected Result** | Users should be able to open the dropdown and switch between `Auto Detection`, `English (India)`, `Hindi`, and other supported Indian languages. |
| **Actual Result** | The `<Select>` component in `frontend/src/components/voice-recorder-card.tsx` (line 312) has the `disabled` attribute hardcoded (`<Select value={language} disabled ...>`). Playwright tests `LNG-01`–`LNG-04`, `HIQ-01`, `HIQ-04`, and `REG-04` timed out waiting for the combobox to become enabled. |
| **Screenshot / Trace** | `submission-evidence/02-original-ace-home-playground.png` & `test-results/functional-language-switching-*/trace.zip` |
| **Recommended Solution** | Remove the hardcoded `disabled` prop (or bind it only to `disabled={isRecording \|\| isPending}`) in `frontend/src/components/voice-recorder-card.tsx:312`. |
| **Current Status** | Open (Confirmed in source code & E2E run) |

---

## AJR-BUG-002: Raw Backend Error Messages Exposed in Visible Toast on HTTP 500

| Field | Details |
| :--- | :--- |
| **Bug ID** | `AJR-BUG-002` |
| **Bug Title** | Raw backend error strings (e.g., SQL/stack/path details) are rendered directly in visible UI toast notifications |
| **Module** | Module I — Server Error & Security Hygiene Testing (`SRV-06`) |
| **Severity** | High |
| **Priority** | P1 |
| **Environment** | `http://localhost:5173/home` (Desktop Chrome & Mobile Chrome) |
| **Steps to Reproduce** | 1. Record or populate a transcript in `VoiceRecorderCard`.<br>2. Intercept `POST /api/context` to return HTTP `500` with body `{"message": "SQLSTATE[HY000] at /var/www/ace/db.ts:42 secret_token"}`.<br>3. Click `Submit`. |
| **Expected Result** | The frontend should display a sanitized, user-friendly error message (e.g., *"Unable to submit transcript. Please try again later."*) without exposing raw backend diagnostics. |
| **Actual Result** | The Sonner toast displayed both the generic fallback and the raw backend message verbatim in the DOM (`"Failed to submit transcript. Try again! SQLSTATE[HY000] at /var/www/ace/db.ts:42 secret_token"`). |
| **Screenshot / Trace** | `submission-evidence/10-server-error-toast-leak-bug.png` |
| **Recommended Solution** | Sanitize HTTP 5xx error messages in `apiFetch` (`frontend/src/hooks/api/api-fetch.ts`) and `useSubmitTranscript` before passing them to `toast.error()`. |
| **Current Status** | Open (Confirmed in `SRV-06` on both Desktop & Mobile Chrome) |

---

## AJR-BUG-003: Uncaught Firebase Analytics / Installations 400 Console Errors on `/auth`

| Field | Details |
| :--- | :--- |
| **Bug ID** | `AJR-BUG-003` |
| **Bug Title** | Application logs unhandled `FirebaseError` 400 errors on `/auth` startup when Firebase API key is unconfigured |
| **Module** | Module A — Smoke & Accessibility Testing (`SMK-02`) |
| **Severity** | Medium |
| **Priority** | P2 |
| **Environment** | `http://localhost:5173/auth` (Desktop Chrome & Mobile Chrome) |
| **Steps to Reproduce** | 1. Configure `ajrasakha/frontend/.env` from `.env.example`.<br>2. Open `http://localhost:5173/auth` with browser DevTools Console open. |
| **Expected Result** | Firebase Analytics initialization should fail gracefully (or be skipped in local/dev environments) without uncaught promise rejections or console errors. |
| **Actual Result** | Browser console logs 3 errors including `Uncaught (in promise) FirebaseError: Analytics: Dynamic config fetch failed: [400] API key not valid` and `Installations: Create Installation request failed`. |
| **Screenshot / Trace** | `submission-evidence/03-original-ace-homepage-auth.png` |
| **Recommended Solution** | Guard `getAnalytics(app)` in `frontend/src/config/firebase.ts` behind a valid `measurementId` / non-placeholder API key check and wrap initialization in `try/catch`. |
| **Current Status** | Open (Confirmed in `SMK-02` on Desktop & Mobile Chrome) |
