import { afterEach, describe, expect, it, vi } from 'vitest';

const PROXY = { proxyHost: 'localhost', proxyPort: 1055 };

// Loads a fresh module so aiConfig and dbConfig re-read the stubbed environment.
async function loadProxyOptions(env: Record<string, string> = {}) {
  vi.resetModules();
  const defaults = { USE_TAILNET_PROXY: '', MONGO_FORCE_TAILNET_PROXY: '', AI_PROXY_ADDRESS: '' };
  for (const [key, value] of Object.entries({ ...defaults, ...env })) vi.stubEnv(key, value);
  return (await import('./tailnetProxy.js')).tailnetMongoProxyOptions;
}

afterEach(() => vi.unstubAllEnvs());

describe('tailnetMongoProxyOptions', () => {
  it('proxies a tailnet IP host', async () => {
    const proxyOptions = await loadProxyOptions();
    expect(proxyOptions('mongodb://user:p%40ss@100.90.1.5:27017/app?authSource=admin')).toEqual(PROXY);
  });

  it('proxies a MagicDNS host and multi-host replica sets', async () => {
    const proxyOptions = await loadProxyOptions();
    expect(proxyOptions('mongodb://db.tail8cfd9b.ts.net:27017')).toEqual(PROXY);
    expect(proxyOptions('mongodb://u:p@100.64.0.1:27017,100.64.0.2:27017/?replicaSet=rs0')).toEqual(PROXY);
  });

  it('leaves Atlas and other public hosts on the direct route', async () => {
    const proxyOptions = await loadProxyOptions();
    expect(proxyOptions('mongodb+srv://u:p@prod.abc12.mongodb.net/?appName=prod')).toBeUndefined();
    expect(proxyOptions('mongodb://100.20.0.1:27017')).toBeUndefined();
  });

  it('proxies any host when MONGO_FORCE_TAILNET_PROXY=true', async () => {
    const proxyOptions = await loadProxyOptions({ MONGO_FORCE_TAILNET_PROXY: 'true' });
    expect(proxyOptions('mongodb://mongo-server:27017')).toEqual(PROXY);
  });

  it('never proxies when USE_TAILNET_PROXY=false', async () => {
    const proxyOptions = await loadProxyOptions({ USE_TAILNET_PROXY: 'false', MONGO_FORCE_TAILNET_PROXY: 'true' });
    expect(proxyOptions('mongodb://100.90.1.5:27017')).toBeUndefined();
  });
});
