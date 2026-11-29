# ACE browser tests

This directory contains Playwright tests for the existing ACE frontend. It is intentionally separate from the backend's stateful Atlas E2E suite.

## Run locally

From `frontend/`:

```bash
pnpm test:e2e
```

The command starts Vite on `127.0.0.1:4173`, injects non-secret test-only frontend configuration, runs the supported desktop/mobile browser projects, and stops the server when finished. CI runs Chromium, Firefox, WebKit, Mobile Chrome, and Mobile Safari. Firefox is skipped only for non-CI macOS runs because the host sandbox prevents it from creating a temporary profile. No production account, API key, or database is used by these tests.

For interactive debugging, run `pnpm test:e2e:ui`. To open the latest HTML report, run `pnpm test:e2e:report`.

## Coverage and safety boundary

The initial suite verifies the login experience, client-side validation, and unauthenticated protection of ACE chatbot analytics. Authenticated dashboard and QA-review actions require a dedicated QA Firebase account plus isolated backend data, or an approved mocked-auth API harness. Do not point Playwright at a developer or production browser profile.

On failure, Playwright retains screenshots, video, and a retry trace. These artifacts are ignored locally and uploaded by CI.
