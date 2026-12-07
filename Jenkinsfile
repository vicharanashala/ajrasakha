pipeline {
  agent any

  options {
    ansiColor('xterm')
    timestamps()
    disableConcurrentBuilds()
    timeout(time: 45, unit: 'MINUTES')
    buildDiscarder(logRotator(numToKeepStr: '20', artifactNumToKeepStr: '10'))
  }

  parameters {
    choice(
      name: 'RUN_SCOPE',
      choices: ['auto', 'all', 'layer1-only', 'layer2-only', 'layer3-only'],
      description: 'auto: path-filtered Layer 1 + Layer 2 on feature branches, full 3 layers on main/nightly; all: run every layer'
    )
    booleanParam(
      name: 'INCLUDE_APIS_PLAYWRIGHT',
      defaultValue: true,
      description: 'Include Layer 1 APIs Playwright + FastAPI + Promptfoo suite'
    )
    booleanParam(
      name: 'STRICT_LAYER2_GATE',
      defaultValue: true,
      description: 'Fail the pipeline if Layer 2 cross-boundary contract checks report any failure'
    )
  }

  triggers {
    // Automated nightly Layer 3 + full regression verification at 02:00 UTC
    cron('H 2 * * *')
  }

  environment {
    CI = 'true'
    NODE_ENV = 'test'
    PYTHON_BIN = '/opt/ajrasakha-venv/bin/python'
    PLAYWRIGHT_BROWSERS_PATH = '/ms-playwright'
  }

  stages {
    stage('Prepare & Scope Detection') {
      steps {
        script {
          env.CHANGED_FILES = sh(
            script: '''
              git fetch --depth=1 origin main >/dev/null 2>&1 || true
              if git rev-parse --verify origin/main >/dev/null 2>&1; then
                git diff --name-only origin/main...HEAD || true
              else
                git diff --name-only HEAD~1..HEAD 2>/dev/null || echo "__ALL__"
              fi
            ''',
            returnStdout: true
          ).trim()

          def isNightly = currentBuild.getBuildCauses('hudson.triggers.TimerTrigger$TimerTriggerCause').size() > 0
          def isMain = (env.BRANCH_NAME == 'main' || env.GIT_BRANCH?.endsWith('/main'))
          def forceAll = (params.RUN_SCOPE == 'all' || isMain || isNightly || env.CHANGED_FILES == '__ALL__' || env.CHANGED_FILES == '')

          env.RUN_LAYER1 = (params.RUN_SCOPE in ['auto', 'all', 'layer1-only']).toString()
          env.RUN_LAYER2 = (params.RUN_SCOPE in ['auto', 'all', 'layer2-only']).toString()
          env.RUN_LAYER3 = (params.RUN_SCOPE == 'all' || params.RUN_SCOPE == 'layer3-only' || isMain || isNightly || (params.RUN_SCOPE == 'auto' && env.GIT_BRANCH?.contains('jenkins'))).toString()

          def changed = env.CHANGED_FILES
          env.RUN_L1_BACKEND = (forceAll || changed.contains('backend/') || changed.contains('testing/runners/backend-runner.js')).toString()
          env.RUN_L1_FRONTEND = (forceAll || changed.contains('frontend/') || changed.contains('testing/runners/frontend-runner.js')).toString()
          env.RUN_L1_TESTERS = (forceAll || changed.contains('testers-dashboard/')).toString()
          env.RUN_L1_AI = (forceAll || changed.contains('ai/') || changed.contains('testing/runners/ai-runner.js')).toString()
          env.RUN_L1_MCP = (forceAll || changed.contains('mcp/') || changed.contains('testing/runners/mcp-runner.js')).toString()
          env.RUN_L1_GDB_DRAFT = (forceAll || changed.contains('gdb-draft/') || changed.contains('testing/runners/gdb-draft-runner.js')).toString()
          env.RUN_L1_APIS = (params.INCLUDE_APIS_PLAYWRIGHT && (forceAll || changed.contains('apis/'))).toString()

          def nodeVer = sh(script: 'node -v', returnStdout: true).trim()
          def pnpmVer = sh(script: 'pnpm -v', returnStdout: true).trim()
          def pyVer = sh(script: '"$PYTHON_BIN" --version', returnStdout: true).trim()
          echo "Runtime check -> Node: ${nodeVer}, pnpm: ${pnpmVer}, Python: ${pyVer}"
          echo "Scope -> Layer1=${env.RUN_LAYER1} (BE=${env.RUN_L1_BACKEND}, FE=${env.RUN_L1_FRONTEND}, TD=${env.RUN_L1_TESTERS}, AI=${env.RUN_L1_AI}, MCP=${env.RUN_L1_MCP}, GDB=${env.RUN_L1_GDB_DRAFT}, APIs=${env.RUN_L1_APIS}) | Layer2=${env.RUN_LAYER2} | Layer3=${env.RUN_LAYER3}"
        }
      }
    }

    stage('Layer 1: App-Isolated Suites') {
      when {
        expression { return env.RUN_LAYER1 == 'true' }
      }
      parallel {
        stage('L1: Reviewer Backend & Testers Dashboard') {
          when { expression { return env.RUN_L1_BACKEND == 'true' || env.RUN_L1_TESTERS == 'true' } }
          steps {
            script {
              if (env.RUN_L1_BACKEND == 'true') {
                sh '''
                  cd backend
                  pnpm install --no-frozen-lockfile
                  pnpm run build
                '''
                sh 'npm run test:layer1:backend'
              }
              if (env.RUN_L1_TESTERS == 'true') {
                sh '''
                  if [ ! -d backend/node_modules ]; then
                    cd backend && pnpm install --no-frozen-lockfile && cd ..
                  fi
                  cd testers-dashboard/backend && pnpm install --no-frozen-lockfile && npx vitest run
                '''
              }
            }
          }
        }

        stage('L1: Reviewer Frontend') {
          when { expression { return env.RUN_L1_FRONTEND == 'true' } }
          steps {
            sh '''
              cd frontend
              pnpm install --no-frozen-lockfile
              mkdir -p reports
              pnpm run build > reports/frontend-build.log 2>&1 || true
              cat reports/frontend-build.log
            '''
            sh 'npm run test:layer1:frontend'
          }
        }


        stage('L1: AI & LangGraph') {
          when { expression { return env.RUN_L1_AI == 'true' } }
          steps {
            sh '''
              uv pip install --python "$PYTHON_BIN" --no-deps -e ./ai
              npm run test:layer1:ai
            '''
          }
        }

        stage('L1: MCP Servers') {
          when { expression { return env.RUN_L1_MCP == 'true' } }
          steps {
            sh 'npm run test:layer1:mcp'
          }
        }

        stage('L1: GDB Draft Service') {
          when { expression { return env.RUN_L1_GDB_DRAFT == 'true' } }
          steps {
            sh 'npm run test:layer1:gdb-draft'
          }
        }

        stage('L1: APIs (Playwright, FastAPI & Promptfoo)') {
          when { expression { return env.RUN_L1_APIS == 'true' } }
          steps {
            sh '''
              npm install --no-audit --no-fund
              npx playwright install chromium
              npm run test:layer1:apis
            '''
          }
        }
      }
    }

    stage('Layer 2: Cross-Boundary Contract Gate') {
      when {
        expression { return env.RUN_LAYER2 == 'true' }
      }
      steps {
        script {
          def exitCode = sh(script: 'npm run test:layer2:contracts', returnStatus: true)
          if (exitCode != 0) {
            if (params.STRICT_LAYER2_GATE) {
              error("Layer 2 Cross-Boundary Contract Gate failed (exit=${exitCode}). Review testing/contracts/reports/contracts-verification-report.md.")
            } else {
              unstable("Layer 2 reported contract failures (exit=${exitCode}) with STRICT_LAYER2_GATE=false.")
            }
          }
        }
      }
    }

    stage('Layer 3: E2E Synthetic Farmer Journey') {
      when {
        expression { return env.RUN_LAYER3 == 'true' }
      }
      steps {
        sh 'npm run test:layer3:synthetic'
      }
    }
  }

  post {
    always {
      junit allowEmptyResults: true,
            testResults: 'ai/reports/pytest-report.xml,mcp/reports/pytest-report.xml,gdb-draft/reports/pytest-report.xml'

      publishHTML(target: [
        allowMissing: true,
        alwaysLinkToLastBuild: true,
        keepAll: true,
        reportDir: 'backend/reports',
        reportFiles: 'backend-verification-report.html',
        reportName: 'L1 Backend Report'
      ])

      publishHTML(target: [
        allowMissing: true,
        alwaysLinkToLastBuild: true,
        keepAll: true,
        reportDir: 'frontend/reports',
        reportFiles: 'frontend-verification-report.html',
        reportName: 'L1 Frontend Report'
      ])

      publishHTML(target: [
        allowMissing: true,
        alwaysLinkToLastBuild: true,
        keepAll: true,
        reportDir: 'ai/reports',
        reportFiles: 'ai-agents-verification-report.html',
        reportName: 'L1 AI Agents Report'
      ])

      publishHTML(target: [
        allowMissing: true,
        alwaysLinkToLastBuild: true,
        keepAll: true,
        reportDir: 'mcp/reports',
        reportFiles: 'mcp-validation-report.html',
        reportName: 'L1 MCP Validation Report'
      ])

      publishHTML(target: [
        allowMissing: true,
        alwaysLinkToLastBuild: true,
        keepAll: true,
        reportDir: 'gdb-draft/reports',
        reportFiles: 'gdb-draft-verification-report.html',
        reportName: 'L1 GDB Draft Report'
      ])

      archiveArtifacts allowEmptyArchive: true, artifacts: 'backend/reports/*.md,backend/reports/*.json,frontend/reports/*.md,frontend/reports/*.json,frontend/reports/*.log,ai/reports/*.md,ai/reports/*.json,mcp/reports/*.md,mcp/reports/*.json,gdb-draft/reports/*.md,gdb-draft/reports/*.json,apis/testing/reports/*.md,apis/testing/reports/*.json,testing/contracts/reports/*.md,testing/e2e-synthetic/reports/*.md'
    }
  }
}
