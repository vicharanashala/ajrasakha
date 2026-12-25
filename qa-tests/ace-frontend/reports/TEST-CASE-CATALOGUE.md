# Test Case Catalogue — Ajrasakha Frontend E2E Suite (64 Unique Cases)

| Module | Test IDs | Count | Scope |
| :--- | :--- | :---: | :--- |
| **A. Smoke & Accessibility** | `SMK-01` – `SMK-08` | 8 | Root `/auth` redirect, console/page errors, title/heading, inputs, buttons, `/home` Playground |
| **B. English Queries** | `ENQ-01` – `ENQ-09` | 9 | Transcription, submission, disable-on-submit, long query, special chars, char count, loading state, Clear, HTTP 500 |
| **C. Hindi Queries** | `HIQ-01` – `HIQ-04` | 4 | Hindi language selection, Devanagari rendering, `/api/context` submit, zero horizontal overflow |
| **D. Language Switching** | `LNG-01` – `LNG-04` | 4 | Auto→Hindi, Hindi→English, rapid switching, regional language options |
| **E. Input Validation** | `VAL-01` – `VAL-05` | 5 | Empty `/auth`, whitespace-only, HTML5 invalid email, signup fields, disabled Submit on empty transcript |
| **F. Two-Hour Disclaimer** | `DSC-01` – `DSC-06` | 6 | Marked Blocked/Skipped (server-side Python `ai/ajrasakha/agents/answer_footers.py`) |
| **G. Mobile Responsiveness** | `MOB-01` (×3), `MOB-02` – `MOB-04` | 6 | `320×568`, `390×844`, `768×1024` viewports, button overlap checks, zero horizontal scroll |
| **H. Voice Input** | `VOC-01` – `VOC-07` | 7 | Mic visibility, recording state, `NotAllowedError` handling, mocked STT 500/empty/success/submit |
| **I. Network & Server Errors** | `NET-01` – `NET-03`, `SRV-01` – `SRV-06` | 9 | Offline failure, slow API, recovery, HTTP 400/401/403/500, empty body, security toast hygiene |
| **J. Regression Suite** | `REG-01` – `REG-06` | 6 | Critical-path end-to-end regression across `/auth`, `/home`, Hindi, mobile, and 500 handling |
| **Total** | | **64** | **128 executions across Desktop Chrome & Mobile Chrome** |
