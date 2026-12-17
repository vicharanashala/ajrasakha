import { MongoClient, MongoClientOptions, MongoServerSelectionError } from 'mongodb';
import { isTailnetMongoUri, tailnetMongoProxyOptions } from '#root/bootstrap/tailnetProxy.js';

/**
 * Every MongoClient the app opens is built here, so all of them share one routing rule
 * and the same connection logging.
 *
 * Containers using Tailscale userspace networking reach the tailnet through the SOCKS5
 * proxy started by scripts/start.sh. Hosts with a tailnet interface can connect directly.
 * Log lines name hosts and the route, never the credentials in the URI.
 */

const FORCED_TLS_OPTIONS = [
  'ssl',
  'tls',
  'tlsAllowInvalidCertificates',
  'tlsAllowInvalidHostnames',
] as const;

// Pool settings for connections that go through the Tailscale SOCKS5 proxy. An idle
// pooled socket can die silently in the tunnel (for example while Cloud Run throttles the
// container's CPU), and a query sent on it then waits for the full operation timeout.
// Closing sockets idle for 30s means queries get a fresh connection instead, and a 5s
// heartbeat notices a broken route sooner. Options passed by the caller still win.
const TAILNET_POOL_OPTIONS: MongoClientOptions = {
  maxIdleTimeMS: 30_000,
  heartbeatFrequencyMS: 5_000,
  retryReads: true,
};

// Drops options that force TLS. WireGuard already encrypts tailnet traffic and a
// self-hosted server may not enable TLS, so a tailnet route takes TLS from the URI.
const withoutForcedTls = (options: MongoClientOptions): MongoClientOptions => {
  const rest = { ...options };
  for (const key of FORCED_TLS_OPTIONS) delete rest[key];
  return rest;
};

// Names the hosts and route a client uses, for log lines.
const describeTarget = (client: MongoClient): string => {
  const { srvHost, hosts, proxyHost, proxyPort, tls } = client.options;
  const target = srvHost ?? hosts.map(host => host.toString()).join(',');
  const route = proxyHost
    ? `Tailscale SOCKS5 proxy ${proxyHost}:${proxyPort ?? 1080}`
    : 'direct connection';
  return `${target} (${route}, TLS ${tls ? 'on' : 'off'})`;
};

// Flattens a connection error. A server-selection timeout also lists each server's own
// error, which is where the real cause (refused, unreachable, auth) shows up.
const describeError = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error);
  const summary = `${error.name}: ${error.message}`;
  if (!(error instanceof MongoServerSelectionError)) return summary;

  const serverErrors = [...(error.reason?.servers.values() ?? [])]
    .filter(server => server.error)
    .map(server => `${server.address}: ${server.error?.message}`);
  return [summary, ...serverErrors].join(' | ');
};

// Suggests the likely cause when a connection through the Tailscale proxy fails.
const proxyFailureHint = (error: unknown, client: MongoClient): string | undefined => {
  const { proxyHost, proxyPort } = client.options;
  if (!proxyHost) return undefined;

  const details = describeError(error);
  if (details.includes('ECONNREFUSED') && details.includes(`:${proxyPort}`)) {
    return (
      `nothing is listening on the Tailscale SOCKS5 proxy ${proxyHost}:${proxyPort}. ` +
      'tailscaled must run in this container (scripts/start.sh starts it; a Cloud Run Job ' +
      'started with "node build/jobs/..." skips it). For local dev over the Tailscale app, ' +
      'set USE_TAILNET_PROXY=false.'
    );
  }
  return (
    'the Tailscale proxy is up but the database did not answer through it. Check that ' +
    '"Tailscale connected" appears earlier in the logs, that mongod bindIp includes the ' +
    "server's Tailscale address, that the tailnet ACL lets this node reach the Mongo port, " +
    'and that tls= in the URI matches the server.'
  );
};

// Logs when a server stops or resumes answering heartbeats. Only changes are logged, so
// a server that stays down does not add a line on every heartbeat.
const logReachabilityChanges = (client: MongoClient, label: string): void => {
  const unreachable = new Set<string>();

  client.on('serverHeartbeatFailed', event => {
    if (unreachable.has(event.connectionId)) return;
    unreachable.add(event.connectionId);
    console.warn(
      `[${label}] MongoDB server ${event.connectionId} is unreachable: ${event.failure.message}`,
    );
  });

  client.on('serverHeartbeatSucceeded', event => {
    if (!unreachable.delete(event.connectionId)) return;
    console.log(`[${label}] MongoDB server ${event.connectionId} is reachable again`);
  });
};

// Creates a MongoClient that reaches tailnet databases through the Tailscale SOCKS5
// proxy, and logs the route it will take.
export function createMongoClient(
  uri: string,
  label: string,
  options: MongoClientOptions = {},
): MongoClient {
  const proxyOptions = tailnetMongoProxyOptions(uri);
  const connectionOptions =
    proxyOptions || isTailnetMongoUri(uri) ? withoutForcedTls(options) : options;
  const client = new MongoClient(
    uri,
    proxyOptions
      ? { ...TAILNET_POOL_OPTIONS, ...connectionOptions, ...proxyOptions }
      : connectionOptions,
  );

  console.log(`[${label}] MongoDB client created for ${describeTarget(client)}`);
  logReachabilityChanges(client, label);
  return client;
}

// Connects a client, logging the target, how long it took, or why it failed.
export async function connectMongoClient(
  client: MongoClient,
  label: string,
): Promise<MongoClient> {
  const target = describeTarget(client);
  const startedAt = Date.now();
  console.log(`[${label}] MongoDB connecting to ${target}...`);

  try {
    await client.connect();
  } catch (error) {
    console.error(
      `[${label}] MongoDB connection to ${target} failed after ${Date.now() - startedAt}ms: ` +
        describeError(error),
    );
    const hint = proxyFailureHint(error, client);
    if (hint) console.error(`[${label}] MongoDB hint: ${hint}`);
    throw error;
  }

  console.log(`[${label}] MongoDB connected to ${target} in ${Date.now() - startedAt}ms`);
  return client;
}
