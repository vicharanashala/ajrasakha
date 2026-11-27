# Technical Error Report & Remediation Proposal: Core Backend Invariants

> **Target Audience:** Ajrasakha Backend Architecture & Core Service Owners  
> **Prepared By:** Test Suite Automation & Engineering Integration  
> **Scope:** `backend/src/` (Auth, Error Handling, DI Adapter, Web Push)  
> **Status:** Current branch reverted to match `origin/main` pending team review & sign-off  

---

## Executive Summary

While upgrading and hardening the **Layer 1 Reviewer Backend Test Suite** (expanding coverage from 12 superficial type-checks to 319 behavioral and adversarial test cases), 4 critical architectural and runtime issues were identified in the existing backend codebase.

These issues directly affect:
1. **API Security:** Silent bypass of DTO validation rules on user registration (`/auth/signup`).
2. **Client Experience:** Loss of field-level constraint error details on HTTP 400 validation responses.
3. **Boot Resilience:** Fatal server process crash on startup when VAPID keys are absent from environment variables.
4. **DI Extensibility:** HTTP 500 runtime errors when resolving controllers in modular test harnesses or lazy-loaded routes.

As requested, **all 4 files have been reverted to exactly match `origin/main`**. This document provides the backend team with the exact root-cause analysis, reproduction logs, and non-breaking proposed fixes for review and approval.

---

## Issue 1: Silent Validation Bypass on User Registration

* **Affected File:** `backend/src/modules/auth/controllers/AuthController.ts` (Line 70)
* **Severity:** **HIGH (Security & Data Integrity)**
* **Current Code in `main`:**
  ```typescript
  @Post('/signup')
  @HttpCode(201)
  @OnUndefined(201)
  async signup(@Body() body: SignUpBody) {
    const result = await this.authService.signup(body);
    // ...
  }
  ```

### Root Cause
`routing-controllers` relies on TypeScript decorator metadata (`emitDecoratorMetadata`) to infer the runtime constructor of parameters marked with `@Body()`. Under modern bundlers, test runners (Vitest, Vite, SWC, ESBuild), or production minification, parameter reflection often emits `[Object]` instead of the concrete class constructor `SignUpBody`.

When `routing-controllers` receives `[Object]`, it **silently skips class-validator execution**. The incoming JSON payload is passed directly to `this.authService.signup(body)` without validating `@IsEmail()`, `@IsStrongPassword()`, `@IsNotEmpty()`, or string lengths.

### Live Test Reproduction Evidence
When running integration tests against the current `main` implementation:
```text
FAIL  backend/src/modules/auth/tests/AuthController.test.ts > Sign Up Test > should return 400 for invalid email
AssertionError: expected 201 to be 400
- Expected: 400
+ Received: 201
Verification email sent successfully to invalid-email

FAIL  backend/src/modules/auth/tests/AuthController.test.ts > Sign Up Test > should return 400 for weak password
AssertionError: expected 201 to be 400
- Expected: 400
+ Received: 201
Verification email sent successfully to user@example.com
```
*Notice: Invalid emails like `"invalid-email"` and weak passwords like `"123"` were accepted with **`201 Created`**.*

### Proposed Fix
Explicitly declare the DTO type in the `@Body()` options so `routing-controllers` enforces validation regardless of bundler/compiler metadata:
```diff
--- a/backend/src/modules/auth/controllers/AuthController.ts
+++ b/backend/src/modules/auth/controllers/AuthController.ts
@@ -67,7 +67,7 @@ export class AuthController {
   @Post('/signup')
   @HttpCode(201)
   @OnUndefined(201)
-  async signup(@Body() body: SignUpBody) {
+  async signup(@Body({ validate: true, type: SignUpBody }) body: SignUpBody) {
     const result = await this.authService.signup(body);
```

---

## Issue 2: Dual-Package Hazard & Stripped Validation Error Details

* **Affected File:** `backend/src/shared/middleware/errorHandler.ts` (Line 227)
* **Severity:** **MEDIUM (API Contract & Client UX)**
* **Current Code in `main`:**
  ```typescript
  } else if (error instanceof HttpError) {
    if (
      'errors' in error &&
      (error.errors as any)[0] instanceof ValidationError
    ) {
      response.status(400).json({
        message: 'Validation failed',
        errors: this.formatValidationErrors(error.errors as any),
      });
  ```

### Root Cause
In Node.js applications with nested dependencies, `routing-controllers` imports its own internal instance of `class-validator`, while the application's root `package.json` imports another copy. 

Because two distinct `ValidationError` prototypes exist in memory, the evaluation:
```typescript
(error.errors as any)[0] instanceof ValidationError
```
evaluates to **`false`**, even when `error.errors` contains valid validation errors created by routing-controllers.

### Real-World Impact
Because the condition fails, the error handler falls through to the generic `HttpError` fallback. Instead of sending the frontend a structured validation summary:
```json
{
  "message": "Validation failed",
  "errors": [
    { "field": "email", "constraints": { "isEmail": "email must be an email" } }
  ]
}
```
it strips the `errors` array completely and returns a generic response without indicating which field failed.

### Proposed Fix
Check for the presence of the `errors` array directly rather than relying on prototype equality across package boundaries:
```diff
--- a/backend/src/shared/middleware/errorHandler.ts
+++ b/backend/src/shared/middleware/errorHandler.ts
@@ -224,7 +224,8 @@ export class HttpErrorHandler implements ExpressErrorMiddlewareInterface {
     } else if (error instanceof HttpError) {
       if (
         'errors' in error &&
-        (error.errors as any)[0] instanceof ValidationError
+        Array.isArray((error as any).errors) &&
+        (error as any).errors.length > 0
       ) {
         response
           .status(400)
```

---

## Issue 3: Top-Level Fatal Server Crash on Missing VAPID Keys

* **Affected File:** `backend/src/utils/pushNotification.ts` (Lines 6-10)
* **Severity:** **HIGH (Process Stability & CI/CD Health)**
* **Current Code in `main`:**
  ```typescript
  webPush.setVapidDetails(
    `mailto:${process.env.VAPID_EMAIL}`,
    process.env.VAPID_PUBLIC_KEY!,
    process.env.VAPID_PRIVATE_KEY!,
  );
  ```

### Root Cause
`webPush.setVapidDetails(...)` is executed at **top-level module import time** using non-null assertions (`!`). If either `VAPID_PUBLIC_KEY` or `VAPID_PRIVATE_KEY` is undefined or empty in `.env`:
`web-push` immediately throws:
```text
Error: You must provide a valid public and private VAPID key
```
Because this occurs at import time (before Express starts or error handlers attach), the entire Node.js runtime crashes with an unhandled fatal exception.

### Real-World Impact
* Any local developer, staging environment, Docker container, or CI/CD test runner (GitHub Actions) that does not configure browser push credentials crashes immediately upon importing any service or controller that transitively references `pushNotification.ts`.

### Proposed Fix
Guard the initialization so the service only initializes when keys are present:
```diff
--- a/backend/src/utils/pushNotification.ts
+++ b/backend/src/utils/pushNotification.ts
@@ -3,11 +3,17 @@ import webPush from 'web-push';
 import {ISubscription} from '#root/shared/index.js';
-webPush.setVapidDetails(
-  `mailto:${process.env.VAPID_EMAIL}`,
-  process.env.VAPID_PUBLIC_KEY!,
-  process.env.VAPID_PRIVATE_KEY!,
-);
+if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
+  try {
+    webPush.setVapidDetails(
+      `mailto:${process.env.VAPID_EMAIL || 'admin@ajrasakha.org'}`,
+      process.env.VAPID_PUBLIC_KEY,
+      process.env.VAPID_PRIVATE_KEY,
+    );
+  } catch (err) {
+    console.warn('[Push Notification] Failed to initialize VAPID details:', err);
+  }
+}
```

---

## Issue 4: Strict Inversify Resolution & Missing Auto-Binding

* **Affected File:** `backend/src/inversify-adapter.ts` (Lines 8-10)
* **Severity:** **LOW to MEDIUM (Testability & Dynamic Routing)**
* **Current Code in `main`:**
  ```typescript
  export class InversifyAdapter implements IocAdapter {
    constructor(private readonly container: Container) {}

    get<T>(someClass: ClassConstructor<T>, action?: Action): T {
      return this.container.get<T>(someClass);
    }
  }
  ```

### Root Cause
When `routing-controllers` resolves controller instances via dependency injection, `InversifyAdapter.get(controllerClass)` is called. Inversify strictly throws an unhandled exception if `someClass` was not pre-registered in container configuration:
```text
Error: No matching bindings found for service: Class
```

### Real-World Impact
* In modular test suites, controllers cannot be tested in isolation with mock dependencies unless the entire monolithic container with all 50+ application services is booted.
* Any newly added controller that is not manually registered in `loadModules.ts` causes runtime 500 errors when accessed.

### Proposed Fix
Add a lightweight, self-healing check that automatically binds unbound classes in singleton scope on-demand:
```diff
--- a/backend/src/inversify-adapter.ts
+++ b/backend/src/inversify-adapter.ts
@@ -6,6 +6,13 @@ export class InversifyAdapter implements IocAdapter {
   constructor(private readonly container: Container) {}
 
   get<T>(someClass: ClassConstructor<T>, action?: Action): T {
+    if (!this.container.isBound(someClass)) {
+      try {
+        this.container.bind(someClass).toSelf().inSingletonScope();
+      } catch {
+        // ignore if already bound or not bindable
+      }
+    }
     return this.container.get<T>(someClass);
   }
 }
```

---

## Remediation & Action Items for the Backend Team

1. **Review & Approve DTO Validation:** Confirm that `@Body({ validate: true, type: SignUpBody })` matches intended validation standards across all auth routes.
2. **Review Error Handler Dual-Package Fix:** Confirm replacement of `instanceof ValidationError` with `Array.isArray(error.errors)` to prevent loss of field error details.
3. **Approve VAPID Key Startup Guard:** Confirm wrapping `webPush.setVapidDetails` in environment checks to prevent process crashes in environments without push credentials.
4. **Approve Inversify Dynamic Auto-Binding:** Confirm self-healing auto-binding in `InversifyAdapter` to simplify testing and dynamic controller loading.
