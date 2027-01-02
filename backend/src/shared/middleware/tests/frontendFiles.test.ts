import fs from 'fs';
import os from 'os';
import path from 'path';
import {brotliCompressSync} from 'zlib';
import express from 'express';
import request from 'supertest';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {frontendFiles} from '../frontendFiles.js';

describe('frontendFiles', () => {
  const original = Buffer.from('wasm '.repeat(1000));
  let root: string;
  let app: express.Express;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'frontend-files-'));
    fs.mkdirSync(path.join(root, 'assets'));
    fs.writeFileSync(path.join(root, 'index.html'), '<html></html>');
    fs.writeFileSync(path.join(root, 'assets/app-abc.js'), 'run()');
    fs.writeFileSync(path.join(root, 'assets/face-abc.wasm'), original);
    fs.writeFileSync(path.join(root, 'assets/face-abc.wasm.br'), brotliCompressSync(original));
    app = express();
    app.use(frontendFiles(root));
    app.use((_req, res) => void res.status(404).send('not here'));
  });
  afterAll(() => fs.rmSync(root, {recursive: true, force: true}));

  const getWasm = (encoding: string) =>
    request(app)
      .get('/assets/face-abc.wasm')
      .set('Accept-Encoding', encoding)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(Buffer.from(chunk)));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });

  it('sends the compressed WebAssembly file to browsers that accept it', async () => {
    const response = await getWasm('gzip, deflate, br, zstd');
    expect(response.headers).toMatchObject({
      'content-type': 'application/wasm',
      'content-encoding': 'br',
      vary: 'Accept-Encoding',
      'content-length': String(brotliCompressSync(original).length),
    });
  });

  it('sends the original file to anything else', async () => {
    const response = await getWasm('gzip');
    expect(response.headers['content-encoding']).toBeUndefined();
    expect(response.headers.vary).toBe('Accept-Encoding');
    expect(response.body.equals(original)).toBe(true);
  });

  it('lets browsers keep hashed assets but not index.html', async () => {
    const asset = await request(app).get('/assets/app-abc.js');
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    const page = await request(app).get('/index.html');
    expect(page.headers['cache-control']).toBe('public, max-age=0');
  });

  it('passes on requests for files that do not exist, without caching them', async () => {
    const response = await request(app).get('/assets/old-123.js');
    expect(response.status).toBe(404);
    expect(response.headers['cache-control']).toBeUndefined();
  });

  it('works when the frontend was not built', async () => {
    const bare = express().use(frontendFiles(path.join(root, 'missing')));
    expect((await request(bare).get('/anything')).status).toBe(404);
  });
});
