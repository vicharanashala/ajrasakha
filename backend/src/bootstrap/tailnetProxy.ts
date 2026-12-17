import axios from 'axios';
import { fetch as undiciFetch, ProxyAgent } from 'undici';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { aiConfig } from '#root/config/ai.js';
import { dbConfig } from '#root/config/db.js';

/**
 * Routes tailnet-bound HTTP traffic through the local Tailscale proxy.
 *
 * `tailscaled` runs with `--tun=userspace-networking`, which creates NO network
 * interface — so nothing in the container can dial a 100.x CGNAT address directly. The
 * ONLY way onto the tailnet is the proxy tailscaled exposes on localhost:1055 (SOCKS5 for
 * node's http/https agents, HTTP CONNECT for undici).
 *
 * The AI, agent, GDB and WhatsApp servers all live on the tailnet (AI_SERVER_IP =
 * 100.100.108.44), and the app reaches them two different ways — axios (chatbot,
 * WhatsApp) and global fetch (AiService). Both are patched here.
 *
 * Only tailnet hosts are diverted. Everything else (Firebase, LGD, Plivo, Mongo Atlas)
 * keeps its direct route, so a Tailscale problem can't take down unrelated traffic.
 * MongoDB clients get their proxy settings from `tailnetMongoProxyOptions`, applied by
 * shared/database/providers/mongo/mongoClient.ts.
 */

/** Tailscale's CGNAT range is 100.64.0.0/10 → the second octet runs 64–127. */
export const isTailnetHost = (hostname: string): boolean => {
  if (hostname.endsWith('.ts.net')) return true;

  const m = /^100\.(\d+)\./.exec(hostname);
  if (!m) return false;

  const second = Number(m[1]);
  return second >= 64 && second <= 127;
};

const hostnameOf = (url: string): string => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

/**
 * A SOCKS agent for `targetUrl` when it lives on the tailnet, else undefined.
 *
 * For clients that use node's raw http module and therefore can't be patched globally —
 * notably http-proxy-middleware, which fronts the FAQ/POP servers (both 100.x). Without
 * an agent it dials an unroutable address and hangs indefinitely; the request just spins.
 */
export function tailnetAgentFor(targetUrl: string): SocksProxyAgent | undefined {
  if (!aiConfig.useTailnetProxy) return undefined;
  if (!isTailnetHost(hostnameOf(targetUrl))) return undefined;
  return new SocksProxyAgent(aiConfig.proxyAddress);
}

/** Every host in a mongodb:// URI, which may list several (`h1:27017,h2:27017`). */
const mongoHostsOf = (uri: string): string[] => {
  const afterScheme = uri.replace(/^mongodb(\+srv)?:\/\//, '');
  const authority = afterScheme.split(/[/?]/)[0];
  const hostList = authority.slice(authority.lastIndexOf('@') + 1);
  return hostList
    .split(',')
    .map(host => host.replace(/^\[|\](:\d+)?$|:\d+$/g, ''))
    .filter(Boolean);
};

export const isTailnetMongoUri = (uri: string): boolean => {
  const hosts = uri ? mongoHostsOf(uri) : [];
  return hosts.length > 0 && hosts.every(isTailnetHost);
};

// Returns MongoClient SOCKS5 proxy options when the database is on the tailnet: a host in
// the URI is a tailnet address, or MONGO_FORCE_TAILNET_PROXY=true says it is.
// The Mongo driver opens raw TCP sockets, so the axios/fetch patching below does not
// cover it; with userspace networking a direct dial to 100.x just times out.
export function tailnetMongoProxyOptions(
  uri: string,
): { proxyHost: string; proxyPort: number } | undefined {
  if (!uri || !aiConfig.useTailnetProxy) return undefined;
  const onTailnet = dbConfig.forceTailnetProxy || mongoHostsOf(uri).some(isTailnetHost);
  if (!onTailnet) return undefined;

  const proxy = new URL(aiConfig.proxyAddress);
  return { proxyHost: proxy.hostname, proxyPort: Number(proxy.port) || 1080 };
}

export function installTailnetProxy(): void {
  // socks5h:// — resolve DNS at the proxy, so MagicDNS names work too.
  const socksProxy = aiConfig.proxyAddress; // socks5h://localhost:1055
  const httpProxy = aiConfig.httpProxyAddress; // http://localhost:1055

  // ── axios (ChatbotService, WhatsAppService) ────────────────────────────────
  // An interceptor rather than a global default: attaching the agent per-request keeps
  // every non-tailnet call on its normal path.
  const socksAgent = new SocksProxyAgent(socksProxy);

  axios.interceptors.request.use(config => {
    const url = config.baseURL
      ? new URL(config.url ?? '', config.baseURL).toString()
      : (config.url ?? '');

    if (isTailnetHost(hostnameOf(url))) {
      config.httpAgent = socksAgent;
      config.httpsAgent = socksAgent;
      config.proxy = false; // don't let axios also apply HTTP_PROXY on top
    }
    return config;
  });

  // ── global fetch (AiService) ───────────────────────────────────────────────
  // Node's built-in fetch takes no agent, and undici's `setGlobalDispatcher` does not
  // affect it (the runtime bundles its own private undici). So global fetch is replaced
  // with undici's, which does accept a per-request dispatcher.
  const proxyAgent = new ProxyAgent(httpProxy);
  const nativeFetch = globalThis.fetch;

  globalThis.fetch = ((input: any, init?: any) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : (input?.url ?? '');

    if (!isTailnetHost(hostnameOf(url))) return nativeFetch(input, init);

    return undiciFetch(url, { ...init, dispatcher: proxyAgent });
  }) as typeof globalThis.fetch;

  console.log(`🔌 Tailnet proxy installed (socks: ${socksProxy}, http: ${httpProxy})`);
}
