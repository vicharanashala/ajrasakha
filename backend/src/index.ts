// import dns from 'node:dns';

// // DNS workaround for MongoDB Atlas SRV resolution.
// dns.setServers(['8.8.8.8', '1.1.1.1']);
//Making stable version
import 'reflect-metadata';
const NODE_ENV = process.env.NODE_ENV || 'development';

console.log(`Loading Sentry for ${NODE_ENV} environment`);
await import('./instrument.js');

import * as Sentry from '@sentry/node';
import express from 'express';
import bodyParser from 'body-parser';
import { useExpressServer, RoutingControllersOptions } from 'routing-controllers';
import { appConfig } from './config/app.js';
import { assertLocalAuthConfigured } from './utils/localAuthToken.js';
import { initAuthSettings } from './config/authSettings.js';
import { stripSensitiveResponseFields } from './utils/sensitiveResponseFields.js';
import { requestValidationOptions } from './config/validation.js';
import { loggingHandler } from './shared/middleware/loggingHandler.js';
import { frontendFiles } from './shared/middleware/frontendFiles.js';
import { HttpErrorHandler, globalErrorHandler } from './shared/index.js';
import { loadAppModules } from './bootstrap/loadModules.js';
import { printStartupSummary } from './utils/logDetails.js';
import type { CorsOptions } from 'cors';
import { authorizationChecker } from './shared/functions/authorizationChecker.js';
import { currentUserChecker } from './shared/functions/currentUserChecker.js';
import { InternalApiAuth } from './shared/index.js';
import path from 'path';
import { fileURLToPath } from 'url';
import { apiReference } from '@scalar/express-api-reference';
import { generateOpenAPISpec } from './shared/functions/generateOpenApiSpec.js';
import http from 'http';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { faqPopConfig } from './config/faqPop.js';
import { aiConfig } from './config/ai.js';
import { installTailnetProxy, tailnetAgentFor } from './bootstrap/tailnetProxy.js';
import { checkDatabaseHealth } from './bootstrap/dbHealth.js';


// Must run before any service issues a request: the AI / agent / GDB / WhatsApp servers
// sit on the tailnet (100.x), which is only reachable through Tailscale's local proxy.
if (aiConfig.useTailnetProxy) installTailnetProxy();

const app = express();
// Password hashes are stored on user documents; never let one be serialised into a response.
app.set('json replacer', stripSensitiveResponseFields);
// Express generates a weak ETag for every JSON response by default and will reply 304 Not
// Modified whenever a client's If-None-Match happens to match it — fine for static/cacheable
// content, wrong here: every route in this API serves live, frequently-changing data (notably
// GET /notifications), and fetch() resolves a 304 by transparently returning the browser's
// stale cached body, with no way for calling code to tell. Disabling it makes every response
// always reflect current state, which is what an API like this actually needs.
app.disable('etag');


app.get(`${appConfig.routePrefix}/health`, (_req, res) => {
  res.status(200).json({
    status: 'healthy',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    environment: NODE_ENV,
  });
});

// Liveness check for Cloud Run: returns 503 when this instance cannot reach MongoDB
// (for example through a broken Tailscale route), so the instance gets restarted
// instead of failing every database request after a timeout.
app.get(`${appConfig.routePrefix}/health/db`, async (_req, res) => {
  const result = await checkDatabaseHealth();
  if (!result.healthy) {
    console.error(`[health] MongoDB ping failed after ${result.latencyMs}ms: ${result.error}`);
  }
  res.status(result.healthy ? 200 : 503).json({
    status: result.healthy ? 'healthy' : 'unhealthy',
    latencyMs: result.latencyMs,
  });
});

app.use(loggingHandler);

app.use((req, res, next) => {
  const origin = req.headers.origin;

  if (!origin || appConfig.origins.includes(origin as string)) {
    res.header('Access-Control-Allow-Origin', (origin as string) || '*');
  }

  res.header(
    'Access-Control-Allow-Methods',
    'GET,POST,PUT,PATCH,DELETE,OPTIONS'
  );

  res.header(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-Requested-With, X-User-Id, X-User-Role'
  );

  res.header('Access-Control-Allow-Credentials', 'true');

  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }

  next();
});

await initAuthSettings();

const { controllers, validators } = await loadAppModules(
  appConfig.module.toLowerCase(),
);

const corsOptions: CorsOptions = {
  origin: appConfig.origins,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'x-internal-api-key', 'X-User-Id', 'X-User-Role'],
  credentials: true,
  optionsSuccessStatus: 204,
};

const moduleOptions: RoutingControllersOptions = {
  controllers: controllers,
  middlewares: [HttpErrorHandler],
  routePrefix: appConfig.routePrefix,
  authorizationChecker: authorizationChecker,
  currentUserChecker,
  // Off so our global HttpErrorHandler sends the response, not routing-controllers' default one.
  defaultErrorHandler: false,
  development: appConfig.isDevelopment,
  validation: requestValidationOptions,
  cors: corsOptions,
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendPath = path.join(__dirname, '../../frontend/dist');
app.use(frontendFiles(frontendPath));

app.use((req, res, next) => {
  if (req.method === 'GET' && !req.path.startsWith('/api') && !req.path.startsWith('/reference')) {
    res.sendFile(path.join(frontendPath, 'index.html'));
  } else {
    next();
  }
});

if (NODE_ENV === 'production' || NODE_ENV === 'staging') {
  console.log(
    'Setting up Sentry error handling - test for production and staging environment',
  );
  Sentry.setupExpressErrorHandler(app);
}

const proxyOnError = (label: string) => (err: Error, _req: any, res: any) => {
  console.error(`[proxy:${label}] ${err.message}`);
  if (!res.headersSent) res.status(502).json({ error: `${label} service unavailable`, detail: err.message });
};

// The FAQ/POP servers sit on the tailnet (100.x). http-proxy-middleware uses node's raw
// http module, so the global patches in installTailnetProxy() don't reach it — it needs
// its own SOCKS agent, or it dials an unroutable address and the request hangs forever.
// The timeouts turn a dead upstream into a prompt 502 instead of an endless spinner.
const PROXY_TIMEOUT_MS = 30_000;
// POP alone gets a longer timeout: large dashboard-document uploads (multipart, several MB) ride
// this same proxy, and the POP server itself answers in well under a second (confirmed directly
// against it) — the 503s on those uploads traced back to this 30s timeout tripping before the
// upload finished crossing the Tailscale link (often DERP-relayed from Cloud Run, so throughput
// can drop to a few hundred KB/s-low MB/s, turning a 6-30MB upload into >30s). Every other POP
// route is cheap JSON, so this only matters for uploads, but there's no reason to special-case
// the route when a single shared, generous timeout costs nothing for the fast calls.
// Kept a little under Cloud Run's own 300s default request timeout for this service, so our
// proxy's clean 502 fires first instead of Cloud Run cutting the connection out from under it.
const POP_PROXY_TIMEOUT_MS = 280_000;

if (faqPopConfig.faqApiUrl) {
  app.use('/api/faq', createProxyMiddleware({
    target: faqPopConfig.faqApiUrl,
    changeOrigin: true,
    pathRewrite: { '^/api/faq': '' },
    agent: tailnetAgentFor(faqPopConfig.faqApiUrl),
    timeout: PROXY_TIMEOUT_MS,
    proxyTimeout: PROXY_TIMEOUT_MS,
    on: { error: proxyOnError('faq') },
  }));
}
if (faqPopConfig.popApiUrl) {
  app.use('/api/pop', createProxyMiddleware({
    target: faqPopConfig.popApiUrl,
    changeOrigin: true,
    pathRewrite: { '^/api/pop': '' },
    agent: tailnetAgentFor(faqPopConfig.popApiUrl),
    timeout: POP_PROXY_TIMEOUT_MS,
    proxyTimeout: POP_PROXY_TIMEOUT_MS,
    on: {
      error: proxyOnError('pop'),
      // POP's shared-secret gate (2026-11) — every request needs this once POP turns its check
      // on; POP ignores it until then. Set server-side here so the secret never has to reach
      // the browser. A browser-supplied X-Service-Key (there shouldn't be one) is overwritten,
      // never trusted.
      proxyReq: (proxyReq) => {
        if (faqPopConfig.popServiceKey) proxyReq.setHeader('X-Service-Key', faqPopConfig.popServiceKey);
      },
    },
  }));
}

// Raise the request body size limit (default ~100kb → HTTP 413 "request entity too large"
// on answer submissions with several source references). IMPORTANT: use the SAME body-parser
// (1.20.3) that routing-controllers loads via require('body-parser') for its per-@Body()
// parser — that parser skips re-parsing only when THIS one sets req._body identically.
// Express 5's built-in express.json() is a DIFFERENT body-parser build, which can leave
// req._body unset for it, so routing-controllers re-reads the already-consumed stream and the
// POST request hangs (e.g. the /detailed question list never loads). Placed after the FAQ/POP
// proxies so proxied requests stream through untouched.
app.use(bodyParser.json({ limit: '10mb' }));
app.use(bodyParser.urlencoded({ extended: true, limit: '10mb' }));

// Start server
useExpressServer(app, moduleOptions);

// Setup Scalar API Documentation
const openApiSpec = generateOpenAPISpec(moduleOptions, validators);
app.use(
  `${appConfig.routePrefix}/reference`,
  apiReference({
    content: openApiSpec,
    theme: 'elysiajs',
  }),
);

// Global error handler: must be registered after every route and middleware.
app.use(globalErrorHandler);

process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason);
  Sentry.captureException(reason);
});

assertLocalAuthConfigured();
const server = http.createServer(app);

// Importing the jobs schedules them. Turn them off when running locally against a shared database,
// where the deployed server already runs them.
if (appConfig.enableJobs) {
  const { initJobs } = await import('./bootstrap/jobs/index.js');
  initJobs();
} else {
  console.log('[CRON] Jobs are off (ENABLE_JOBS=false).');
}

server.listen(appConfig.port, () => {
  printStartupSummary();
});

