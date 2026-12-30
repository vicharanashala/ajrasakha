# Ajrasakha Jenkins CI/CD Setup (Production PR Gate + Scheduled Layer 3 E2E)

This directory packages a self-hosted Jenkins controller and build agent with Node.js 22, pnpm 10.4.1, Python 3.12, `uv`, Playwright Chromium, and all Ajrasakha test dependencies pre-cached.

## Automated 3-Layer Execution Model

`casc.yaml` automatically provisions three production jobs (plus optional local-only helpers when host repos are mounted):

1. **`Ajrasakha PR & Branch CI (Layers 1 & 2)`** (`ajrasakha-pr-pipeline`, Multibranch Pipeline)
   - Automatically discovers GitHub Pull Requests (`originPullRequests` + trusted fork PRs) and branches for `vicharanashala/ajrasakha`.
   - **Layer 1:** Detects changed files against `origin/<target-branch>` and runs **only** the affected app test suites in parallel (`backend/`, `frontend/`, `testers-dashboard/`, `ai/`, `mcp/`, `gdb-draft/`, `apis/`).
   - **Layer 2:** Runs `npm run test:layer2:contracts` whenever any interconnected app, contract suite, `package.json`, or `Jenkinsfile` changes — and still executes even if a Layer 1 suite fails so PRs get complete feedback.
   - **Layer 3:** Skipped on PRs in `auto` mode so developer PR checks stay fast.

2. **`Ajrasakha Layer 3 Scheduled E2E`** (`ajrasakha-layer3-nightly`, Pipeline)
   - Runs on a cron schedule (`LAYER3_CRON`, default `H 2 * * *` / `02:00 UTC` nightly) against `main`.
   - Executes **Layer 3 (`npm run test:layer3:synthetic`)** independently so full E2E synthetic verification is never blocked by Layer 1.

3. **`ACC Ajrasakha PR & Branch CI (Layers 1 & 2)`** (`acc-ajrasakha-pr-pipeline`, Multibranch Pipeline)
   - Automatically discovers GitHub Pull Requests and branches for the standalone `vicharanashala/acc-ajrasakha` repository (configurable via `ACC_GITHUB_REPO_OWNER` / `ACC_GITHUB_REPO_NAME`).
   - Runs `acc-ajrasakha`'s root `Jenkinsfile` with path-filtered **Layer 1** (`acc-backend/` & `acc-frontend/` build + Vitest + HTML/MD reports) and **Layer 2** cross-boundary contract gate.
   - Changes in `ajrasakha` trigger only `ajrasakha-pr-pipeline`; changes in `acc-ajrasakha` trigger only `acc-ajrasakha-pr-pipeline`.

4. **`ACC Ajrasakha Layer 3 Scheduled E2E`** (`acc-ajrasakha-layer3-nightly`, Pipeline)
   - Runs on the same cron schedule (`LAYER3_CRON`, default `H 2 * * *` / `02:00 UTC` nightly) against `acc-ajrasakha` `main`.
   - Executes **Layer 3** (`node testing/e2e-synthetic/synthetic-acc-journey.js`) independently so E2E verification is never blocked by Layer 1.

5. **`Ajrasakha Local Dev Suite (/repo-origin)` & `ACC Ajrasakha Local Dev Suite (/acc-repo-origin)`** (optional)
   - Provisioned automatically when `/repo-origin/.git` or `/acc-repo-origin/.git` is mounted (local Docker Compose demo).
   - Defaults to `LOCAL_DEV_BRANCH=*/feat/jenkins-testing-integration` and `ACC_LOCAL_DEV_BRANCH=*/feat/jenkins-testing-pipeline`; in local mode, `ajrasakha-layer3-nightly` also reads `/repo-origin` so pipelines can be demonstrated immediately without GitHub credentials.

---

## Local Demo Quick Start (No GitHub Webhook Needed)

1. Start Docker Desktop, then boot Jenkins:
   ```bash
   docker compose -f testing/jenkins/docker-compose.yml up -d --build
   ```
2. Open `http://localhost:8080` and log in (`admin` / `ajrasakha-admin`).
3. Demonstrate each layer directly from the Jenkins UI:
   - **`ajrasakha-local-dev`** -> Click **Build Now** (runs `auto`: changed-path Layer 1 + Layer 2) or **Build with Parameters** (`RUN_SCOPE`: `layer1-only`, `layer2-only`, `all`).
   - **`ajrasakha-layer3-nightly`** -> Click **Build Now** (runs `layer3-only` E2E synthetic suite independently).
4. Or demonstrate directly from your terminal:
   - `npm run test:layer1:backend` / `test:layer1:frontend` / `test:layer1:apis` / `test:layer1:ai` / `test:layer1:mcp` / `test:layer1:gdb-draft`
   - `npm run test:layer2:contracts`
   - `npm run test:layer3:synthetic`

---

## Production Deployment & GitHub PR Webhook Setup

1. **Set required environment variables** (e.g., in `.env` next to `docker-compose.yml` or in your server environment):
   ```bash
   JENKINS_ADMIN_USER=admin
   JENKINS_ADMIN_PASSWORD=<strong-unique-password>
   JENKINS_URL=https://ci.your-domain.example/
   JENKINS_NUM_EXECUTORS=1   # concurrent builds; 4 exceeded a 4 GB container limit
   GITHUB_REPO_OWNER=vicharanashala
   GITHUB_REPO_NAME=ajrasakha
   ACC_GITHUB_REPO_OWNER=vicharanashala
   ACC_GITHUB_REPO_NAME=acc-ajrasakha
   GITHUB_USERNAME=x-access-token
   GITHUB_TOKEN=<github-pat-with-repo-and-commit-status-scopes>
   ```
   > **Why `GITHUB_TOKEN` is needed in production:** Without a PAT, GitHub API rate limits apply during multibranch scans and Jenkins cannot post Pass/Fail commit statuses back onto developer Pull Requests.

2. **Start Jenkins**:
   ```bash
   docker compose -f testing/jenkins/docker-compose.yml up -d --build
   ```

3. **Connect GitHub Webhooks for instant PR triggers (on BOTH repositories)**:
   - Ensure Jenkins is reachable over HTTPS (`JENKINS_URL`).
   - Configure the same webhook in **both** `vicharanashala/ajrasakha` **and** `vicharanashala/acc-ajrasakha` under **Settings -> Webhooks -> Add webhook**:
     - **Payload URL:** `https://ci.your-domain.example/github-webhook/`
     - **Content type:** `application/json`
     - **Events:** Select **Let me select individual events** -> check **Pull requests** and **Pushes**.
   - As a safety net, both `ajrasakha-pr-pipeline` and `acc-ajrasakha-pr-pipeline` also perform a periodic folder scan every `GITHUB_SCAN_INTERVAL` / `ACC_GITHUB_SCAN_INTERVAL` (default `15m`).

4. **Require the Jenkins check in GitHub Branch Protection**:
   - In GitHub **Settings -> Branches -> Branch protection rules (`main`)**, enable **Require status checks to pass before merging** and select the Jenkins PR check (`continuous-integration/jenkins/pr-merge`).

---

## Viewing Reports in Jenkins

After each build:
- **Test Result (JUnit):** `ai/reports/pytest-report.xml`, `mcp/reports/pytest-report.xml`, `gdb-draft/reports/pytest-report.xml`.
- **HTML Verification Dashboards (Left Sidebar):**
  - *L1 Backend Report*
  - *L1 Frontend Report*
  - *L1 AI Agents Report*
  - *L1 MCP Validation Report*
  - *L1 GDB Draft Report*
  - *L2 Cross-Boundary Contracts Report*
  - *L3 E2E Synthetic Journey Report*
- **Build Artifacts:** All Markdown, HTML, JSON, and build log outputs across Layers 1, 2, and 3.
