import {env} from '#root/utils/env.js';

export const dbConfig = {
  url: env('DB_URL'),
  dbName: env('DB_NAME') || 'agriai',
  // Send every MongoDB connection through the Tailscale SOCKS5 proxy. Needed only when the
  // tailnet host is not a 100.x address or *.ts.net name (for example a MagicDNS short name).
  forceTailnetProxy: env('MONGO_FORCE_TAILNET_PROXY') === 'true',
};
