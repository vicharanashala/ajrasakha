import { env } from '#root/utils/env.js';

// src/constants/AppModule.ts (or a shared constants directory)

export enum AppModule {
  All = 'all',
  Auth = 'auth',
  Users = 'users',
  Courses = 'courses',
  Quizzes = 'quizzes',
  WhatsApp = 'whatsapp',
}

export const appConfig = {
  isProduction: env('NODE_ENV') === 'production',
  isStaging: env('NODE_ENV') === 'staging',
  isDevelopment: env('NODE_ENV') === 'development',
  port: Number(env('PORT')) || Number(env('APP_PORT')) || 8080,
  url: env('APP_URL'),
  origins: env('APP_ORIGINS')?.split(',') || ['http://localhost:5173, http://localhost:5174'],
  module: env('APP_MODULE') || 'all',
  routePrefix: env('APP_ROUTE_PREFIX') || '/api',
  frontendUrl: env('FRONTEND_URL') || 'http://localhost:5173',
  adminPassword: env('ADMIN_PASSWORD') || 'admin123',
  sarvamAPI: env('SARVAM_API_KEY'),
  geminiApiKey: env('GEMINI_API_KEY'),
  // enableFirebaseLogin: env('ENABLE_FIREBASE_LOGIN') !== 'false',
  enableFirebaseLogin: false,
  localAuth: {
    jwtSecret: env('LOCAL_AUTH_JWT_SECRET') || undefined,
    tokenTtlSeconds: Number(env('LOCAL_AUTH_TOKEN_TTL_SECONDS')) || 7 * 24 * 60 * 60,
  },
  // Only for development
  firebase: {
    clientEmail: env('FIREBASE_CLIENT_EMAIL') || undefined,
    privateKey: env('FIREBASE_PRIVATE_KEY')?.replace(/\\n/g, '\n') || undefined,
    projectId: env('FIREBASE_PROJECT_ID') || undefined,
    apiKey: env('FIREBASE_API_KEY') || undefined,
    storageBucket: env('FIREBASE_STORAGE_BUCKET') || 'vibe-aiserver-data',
  },
  sentry: {
    dsn: env('SENTRY_DSN') || undefined,
    environment: env('NODE_ENV') || 'development',
    sendDefaultPii: true,
  },
  GOOGLE_APPLICATION_CREDENTIALS: env('GOOGLE_APPLICATION_CREDENTIALS') || null,
  GCP_BACKUP_BUCKET: env('GCP_BACKUP_BUCKET') || null,
  GCP_MEDIA_BUCKET: env('GCP_MEDIA_BUCKET') || null,
  enableJobs: env('ENABLE_JOBS') !== 'false',
  ENABLE_DB_BACKUP: env('ENABLE_DB_BACKUP') == 'true' || false,
  ENABLE_AI_SERVER: env('ENABLE_AI_SERVER') == 'true' || false,
  WA_WEBHOOK_API_KEY: env('WA_WEBHOOK_API_KEY') || "",
  WA_WEBHOOK_API_URL: env("WA_WEBHOOK_API_URL") || null,
  WA_SEND_MESSAGE_WEBHOOK_API_URL: env("WA_SEND_MESSAGE_WEBHOOK_API_URL") || null,
  WEB_WEBHOOK_API_URL: env("WEB_WEBHOOK_API_URL") || "http://localhost:3080/api/webhooks/notifications",
  WEB_WEBHOOK_API_KEY: env("WEB_WEBHOOK_API_KEY") || "",
  langGraphUrl: `http://${env('LANGRAPH_SERVER_IP')}:${env('LANGRAPH_SERVER_PORT')}`,
  plivo: {
    streamUrl: env('PLIVO_STREAM_URL') || 'wss://dummy-stream-url.example.com',
    authId: env('PLIVO_AUTH_ID') || 'dummy-plivo-auth-id',
    authToken: env('PLIVO_AUTH_TOKEN') || 'dummy-plivo-auth-token',
    plivo_number: env('PLIVO_NUMBER') || '+15551234567',
    getAgentCredentials: (agentNumber: string) => {
      // Convert agent_1 to AGENT_1 to match frontend naming convention
      const formattedAgentNumber = agentNumber.toUpperCase().replace('AGENT_', 'AGENT_');
      const username = env(`PLIVO_${formattedAgentNumber}_USERNAME`);
      const password = env(`PLIVO_${formattedAgentNumber}_PASSWORD`);
      // console.log(`🔍 [APPCONFIG] Getting credentials for ${agentNumber} -> PLIVO_${formattedAgentNumber}_USERNAME`);
      // console.log(`🔍 [APPCONFIG] Username found:`, username ? 'YES' : 'NO - MISSING ENV VAR');
      // console.log(`🔍 [APPCONFIG] Password found:`, password ? 'YES' : 'NO - MISSING ENV VAR');
      return { username, password };
    },
  },
  fast2sms: {
    apiKey: env('FAST2SMS_API_KEY'),
  },
  individualReportEmails: env('INDIVIDUAL_REPORT_EMAILS') || '',
  activityReportCc: env('ACTIVITY_REPORT_CC') || env('INDIVIDUAL_REPORT_CC') || '',
  enableDailyActivityReportCron: env('ENABLE_DAILY_ACTIVITY_REPORT_CRON') === 'true',
  proctoring: {
    // 'shadow' is the older name for 'on'. Anything else hides the feature for everyone.
    enabled: ['on', 'shadow'].includes(env('PROCTORING_MODE')),
    // Accounts that are never monitored, compared in lower case.
    exemptEmails: (env('PROCTORING_EXEMPT_EMAILS') || '')
      .split(',')
      .map((email: string) => email.trim().toLowerCase())
      .filter(Boolean) as string[],
    // Copied on the emails sent when an incident starts and ends.
    incidentCc: (env('PROCTORING_INCIDENT_CC') || '')
      .split(',')
      .map((email: string) => email.trim())
      .filter(Boolean) as string[],
  },
};
