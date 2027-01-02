import fs from 'fs';
import path from 'path';
import express, {Router} from 'express';

/**
 * Serves the built frontend. Files in /assets have a content hash in their name, so browsers may keep
 * them without asking again. WebAssembly files are sent from the .br copy made at build time, because
 * the face detector is large and nobody can start working until it has arrived.
 */
export function frontendFiles(root: string): Router {
  const assets = path.join(root, 'assets');
  const compressed = new Set(
    fs.existsSync(assets)
      ? fs
          .readdirSync(assets)
          .filter(name => name.endsWith('.wasm.br'))
          .map(name => `/assets/${name.slice(0, -'.br'.length)}`)
      : [],
  );

  const router = Router();
  router.use((req, res, next) => {
    if (!compressed.has(req.path)) return next();
    res.vary('Accept-Encoding');
    if (req.acceptsEncodings('br')) {
      res.type('application/wasm');
      res.set('Content-Encoding', 'br');
      req.url = req.url.replace(req.path, `${req.path}.br`);
    }
    next();
  });
  router.use(
    express.static(root, {
      setHeaders: (res, filePath) => {
        if (filePath.startsWith(assets + path.sep)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }),
  );
  return router;
}
