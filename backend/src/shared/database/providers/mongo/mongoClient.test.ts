import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const STRICT_TLS = { tls: true, tlsAllowInvalidCertificates: false, tlsAllowInvalidHostnames: false };

// Loads a fresh module so the tailnet proxy settings re-read the stubbed environment.
async function loadCreateMongoClient(useTailnetProxy = '') {
  vi.resetModules();
  vi.stubEnv('USE_TAILNET_PROXY', useTailnetProxy);
  vi.stubEnv('MONGO_FORCE_TAILNET_PROXY', '');
  vi.stubEnv('AI_PROXY_ADDRESS', '');
  return (await import('./mongoClient.js')).createMongoClient;
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('createMongoClient', () => {
  it('routes a tailnet host through the SOCKS5 proxy and takes TLS from the URI', async () => {
    const createMongoClient = await loadCreateMongoClient();
    const client = createMongoClient('mongodb://u:p@100.90.1.5:27017/app', 'test', STRICT_TLS);

    expect(client.options.proxyHost).toBe('localhost');
    expect(client.options.proxyPort).toBe(1055);
    expect(client.options.tls).not.toBe(true);
  });

  it('keeps an Atlas URI on a direct connection with TLS enforced', async () => {
    const createMongoClient = await loadCreateMongoClient();
    const client = createMongoClient('mongodb+srv://u:p@prod.abc12.mongodb.net/', 'test', STRICT_TLS);

    expect(client.options.proxyHost).toBeUndefined();
    expect(client.options.tls).toBe(true);
  });

  it('honors the URI TLS setting on a direct tailnet connection', async () => {
    const createMongoClient = await loadCreateMongoClient('false');
    const uri = 'mongodb://u:p@100.90.1.5:27017/app';
    const client = createMongoClient(uri, 'test', STRICT_TLS);
    const tlsClient = createMongoClient(`${uri}?tls=true`, 'test', STRICT_TLS);

    expect(client.options.proxyHost).toBeUndefined();
    expect(client.options.tls).not.toBe(true);
    expect(tlsClient.options.tls).toBe(true);
  });

  it('logs the host and route but never the URI credentials', async () => {
    const createMongoClient = await loadCreateMongoClient();
    createMongoClient('mongodb://admin:s3cret@100.90.1.5:27017/app', 'test');

    const logged = vi.mocked(console.log).mock.calls.flat().join(' ');
    expect(logged).toContain('100.90.1.5:27017');
    expect(logged).toContain('Tailscale SOCKS5 proxy localhost:1055');
    expect(logged).not.toContain('s3cret');
  });
});
