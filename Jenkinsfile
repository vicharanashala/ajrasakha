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
      description: 'auto: PR/branch path-filtered Layer 1 + contract-gated Layer 2, scheduled-only Layer 3; all: run every layer'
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
          def isPR = (env.CHANGE_ID != null && env.CHANGE_ID.trim() != '')
          def targetBranch = (env.CHANGE_TARGET ?: 'main').trim()

          env.CHANGED_FILES = sh(
            script: """
              TARGET_BRANCH='${targetBranch}'
              git fetch --no-tags origin "+refs/heads/\${TARGET_BRANCH}:refs/remotes/origin/\${TARGET_BRANCH}" >/dev/null 2>&1 || true
              if [ -f "\$(git rev-parse --git-dir)/shallow" ]; then
                git fetch --unshallow >/dev/null 2>&1 || git fetch --deepen=100 >/dev/null 2>&1 || true
              fi
              if git rev-parse --verify "origin/\${TARGET_BRANCH}" >/dev/null 2>&1; then
                git diff --name-only "origin/\${TARGET_BRANCH}...HEAD" 2>/dev/null || git diff --name-only "origin/\${TARGET_BRANCH}..HEAD" 2>/dev/null || echo "__ALL__"
              else
                git diff --name-only HEAD~1..HEAD 2>/dev/null || echo "__ALL__"
              fi
            """,
            returnStdout: true
          ).trim()

          def isNightly = currentBuild.getBuildCauses('hudson.triggers.TimerTrigger$TimerTriggerCause').size() > 0
          def isLayer3Job = (env.JOB_NAME?.contains('layer3') ?: false)
          def isScheduledE2E = (isNightly || isLayer3Job)
          def isMain = (env.BRANCH_NAME == 'main' || env.GIT_BRANCH == 'main' || env.GIT_BRANCH?.endsWith('/main'))
          def forceAll = (params.RUN_SCOPE == 'all' || (!isPR && isMain) || env.CHANGED_FILES == '__ALL__' || env.CHANGED_FILES == '')

          def changedLines = env.CHANGED_FILES.split(/\r?\n/).collect { it.trim() }.findAll { it }
          def hasChangedPrefix = { List<String> prefixes ->
            changedLines.any { file -> prefixes.any { prefix -> file == prefix || file.startsWith(prefix) } }
          }

          env.RUN_L1_BACKEND = (forceAll || hasChangedPrefix(['backend/', 'testing/runners/backend-runner.js', 'testing/reporters/format-backend-report.js'])).toString()
          env.RUN_L1_FRONTEND = (forceAll || hasChangedPrefix(['frontend/', 'testing/runners/frontend-runner.js', 'testing/reporters/format-frontend-report.js'])).toString()
          env.RUN_L1_TESTERS = (forceAll || hasChangedPrefix(['testers-dashboard/'])).toString()
          env.RUN_L1_AI = (forceAll || hasChangedPrefix(['ai/', 'testing/runners/ai-runner.js', 'testing/reporters/format-ai-report.py'])).toString()
          env.RUN_L1_MCP = (forceAll || hasChangedPrefix(['mcp/', 'testing/runners/mcp-runner.js', 'testing/reporters/format-mcp-report.js'])).toString()
          env.RUN_L1_GDB_DRAFT = (forceAll || hasChangedPrefix(['gdb-draft/', 'testing/runners/gdb-draft-runner.js', 'testing/reporters/format-gdb-draft-report.py'])).toString()
          env.RUN_L1_APIS = (params.INCLUDE_APIS_PLAYWRIGHT && (forceAll || hasChangedPrefix(['apis/']))).toString()

          def anyLayer1App = (
            env.RUN_L1_BACKEND == 'true' ||
            env.RUN_L1_FRONTEND == 'true' ||
            env.RUN_L1_TESTERS == 'true' ||
            env.RUN_L1_AI == 'true' ||
            env.RUN_L1_MCP == 'true' ||
            env.RUN_L1_GDB_DRAFT == 'true' ||
            env.RUN_L1_APIS == 'true'
          )

          def interconnectedChanged = (
            forceAll ||
            hasChangedPrefix([
              'backend/',
              'frontend/',
              'testers-dashboard/',
              'ai/',
              'mcp/',
              'gdb-draft/',
              'apis/',
              'testing/contracts/',
              'package.json',
              'Jenkinsfile'
            ])
          )

          if (params.RUN_SCOPE == 'all') {
            env.RUN_LAYER1 = 'true'
            env.RUN_LAYER2 = 'true'
            env.RUN_LAYER3 = 'true'
          } else if (params.RUN_SCOPE == 'layer1-only') {
            env.RUN_LAYER1 = 'true'
            env.RUN_LAYER2 = 'false'
            env.RUN_LAYER3 = 'false'
          } else if (params.RUN_SCOPE == 'layer2-only') {
            env.RUN_LAYER1 = 'false'
            env.RUN_LAYER2 = 'true'
            env.RUN_LAYER3 = 'false'
          } else if (params.RUN_SCOPE == 'layer3-only') {
            env.RUN_LAYER1 = 'false'
            env.RUN_LAYER2 = 'false'
            env.RUN_LAYER3 = 'true'
          } else if (isScheduledE2E) {
            // Scheduled nightly / dedicated Layer 3 job runs full E2E without being blocked by Layer 1
            env.RUN_LAYER1 = 'false'
            env.RUN_LAYER2 = 'false'
            env.RUN_LAYER3 = 'true'
          } else {
            // auto mode on PRs & branch pushes: app-isolated Layer 1 + contract-triggered Layer 2
            env.RUN_LAYER1 = anyLayer1App.toString()
            env.RUN_LAYER2 = interconnectedChanged.toString()
            env.RUN_LAYER3 = 'false'
          }

          def nodeVer = sh(script: 'node -v', returnStdout: true).trim()
          def pnpmVer = sh(script: 'pnpm -v', returnStdout: true).trim()
          def pyVer = sh(script: '"$PYTHON_BIN" --version', returnStdout: true).trim()
          echo "Trigger -> PR=${isPR} (ID=${env.CHANGE_ID ?: 'none'}, target=${targetBranch}), Main=${isMain}, ScheduledE2E=${isScheduledE2E}"
          echo "Runtime check -> Node: ${nodeVer}, pnpm: ${pnpmVer}, Python: ${pyVer}"
          echo "Changed files (${changedLines.size()}): ${changedLines.take(25).join(', ')}${changedLines.size() > 25 ? ' ...' : ''}"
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
            catchError(buildResult: 'FAILURE', stageResult: 'FAILURE') {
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
        }

        stage('L1: Reviewer Frontend') {
          when { expression { return env.RUN_L1_FRONTEND == 'true' } }
          steps {
            catchError(buildResult: 'FAILURE', stageResult: 'FAILURE') {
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
        }


        stage('L1: AI & LangGraph') {
          when { expression { return env.RUN_L1_AI == 'true' } }
          steps {
            catchError(buildResult: 'FAILURE', stageResult: 'FAILURE') {
              sh '''
                uv pip install --python "$PYTHON_BIN" --no-deps -e ./ai
                npm run test:layer1:ai
              '''
            }
          }
        }

        stage('L1: MCP Servers') {
          when { expression { return env.RUN_L1_MCP == 'true' } }
          steps {
            catchError(buildResult: 'FAILURE', stageResult: 'FAILURE') {
              sh 'npm run test:layer1:mcp'
            }
          }
        }

        stage('L1: GDB Draft Service') {
          when { expression { return env.RUN_L1_GDB_DRAFT == 'true' } }
          steps {
            catchError(buildResult: 'FAILURE', stageResult: 'FAILURE') {
              sh 'npm run test:layer1:gdb-draft'
            }
          }
        }

        stage('L1: APIs (Playwright, FastAPI & Promptfoo)') {
          when { expression { return env.RUN_L1_APIS == 'true' } }
          steps {
            catchError(buildResult: 'FAILURE', stageResult: 'FAILURE') {
              sh '''
                npm install --no-audit --no-fund
                if ! ls "${PLAYWRIGHT_BROWSERS_PATH}/chromium"* >/dev/null 2>&1; then
                  npx playwright install chromium
                fi
                npm run test:layer1:apis
              '''
            }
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

      publishHTML(target: [
        allowMissing: true,
        alwaysLinkToLastBuild: true,
        keepAll: true,
        reportDir: 'apis/testing/reports',
        reportFiles: 'qa-verification-report.html',
        reportName: 'L1 APIs QA Report'
      ])

      publishHTML(target: [
        allowMissing: true,
        alwaysLinkToLastBuild: true,
        keepAll: true,
        reportDir: 'testing/contracts/reports',
        reportFiles: 'contracts-verification-report.html',
        reportName: 'L2 Cross-Boundary Contracts Report'
      ])

      publishHTML(target: [
        allowMissing: true,
        alwaysLinkToLastBuild: true,
        keepAll: true,
        reportDir: 'testing/e2e-synthetic/reports',
        reportFiles: 'synthetic-journey-report.html',
        reportName: 'L3 E2E Synthetic Journey Report'
      ])

      archiveArtifacts allowEmptyArchive: true, artifacts: 'backend/reports/*.md,backend/reports/*.json,frontend/reports/*.md,frontend/reports/*.json,frontend/reports/*.log,ai/reports/*.md,ai/reports/*.json,mcp/reports/*.md,mcp/reports/*.json,gdb-draft/reports/*.md,gdb-draft/reports/*.json,apis/testing/reports/*.md,apis/testing/reports/*.html,apis/testing/reports/*.json,testing/contracts/reports/*.md,testing/contracts/reports/*.html,testing/e2e-synthetic/reports/*.md,testing/e2e-synthetic/reports/*.html'
    }
  }
}
