# Ajrasakha Jenkins CI/CD Setup (Free Self-Hosted Controller + Agent)

This directory packages a **100% free, zero-config Jenkins controller and build agent** with Node.js 22, pnpm 10.4.1, Python 3.12, `uv`, Playwright Chromium, and all Ajrasakha test dependencies pre-cached.

## Quick Start

1. **Boot Jenkins** (builds the image on first run):
   ```bash
   docker compose -f testing/jenkins/docker-compose.yml up -d --build
   ```
2. **Open Jenkins UI**:
   - URL: `http://localhost:8080`
   - Username: `admin`
   - Password: `ajrasakha-admin` (override via `JENKINS_ADMIN_PASSWORD` env var before starting)
3. **Run the Test Suite**:
   - The job **`Ajrasakha 3-Layer Testing Suite`** (`ajrasakha-3layer-suite`) is auto-provisioned via `casc.yaml`.
   - Click **Build with Parameters** (after the first run registers parameters) or **Build Now** to execute Layer 1 (parallel), Layer 2, and Layer 3.

## Viewing Reports in Jenkins

After each build:
- **Test Result (JUnit):** Native pass/fail history & stack traces from `ai/reports/pytest-report.xml`, `mcp/reports/pytest-report.xml`, and `gdb-draft/reports/pytest-report.xml`.
- **HTML Verification Dashboards (Left Sidebar):**
  - *Layer 1 - Backend Verification Report*
  - *Layer 1 - Frontend Verification Report*
  - *Layer 1 - AI Agents Verification Report*
  - *Layer 1 - MCP Validation Report*
  - *Layer 1 - GDB Draft Verification Report*
- **Build Artifacts:** Markdown summaries and JSON outputs for Layer 1 (`apis/testing/reports/`), Layer 2 (`testing/contracts/reports/contracts-verification-report.md`), and Layer 3 (`testing/e2e-synthetic/reports/synthetic-journey-report.md`).

## Connecting GitHub PR Webhooks (Optional)

- By default, `docker-compose.yml` mounts your repository read-only at `/repo-origin` so Jenkins clones cleanly into its Linux workspace without touching host `node_modules`.
- To trigger automatically from GitHub PRs/pushes:
  1. Point the Jenkins Multibranch Pipeline remote URL to `https://github.com/vicharanashala/ajrasakha.git`.
  2. Expose port `8080` (e.g., via Cloudflare Tunnel / Tailscale Funnel on a local machine, or an Oracle Cloud Always Free VM) and add `<jenkins-url>/github-webhook/` in GitHub repository Settings -> Webhooks.
  3. Or enable `pollSCM('H/5 * * * *')` in the root `Jenkinsfile` if you prefer polling without opening an inbound port.
