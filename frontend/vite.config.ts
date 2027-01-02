import { defineConfig } from "vitest/config";
import type { Plugin } from "vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

import { tanstackRouter } from "@tanstack/router-plugin/vite";
import { resolve } from "node:path";
import { brotliCompressSync } from "node:zlib";

/**
 * Writes a .br copy next to each WebAssembly file, which the backend sends to browsers that accept
 * it. The face detector shrinks from 9.6 MB to about 2 MB, and people wait for it before working.
 */
const compressWasm = (): Plugin => ({
  name: "compress-wasm",
  apply: "build",
  generateBundle(_options, bundle) {
    for (const file of Object.values(bundle)) {
      if (file.type !== "asset" || !file.fileName.endsWith(".wasm")) continue;
      this.emitFile({
        type: "asset",
        fileName: `${file.fileName}.br`,
        source: new Uint8Array(brotliCompressSync(file.source)),
      });
    }
  },
});

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    tanstackRouter({ autoCodeSplitting: true }),
    viteReact(),
    tailwindcss(),
    compressWasm(),
  ],
  test: {
    globals: true,
    environment: "jsdom",
    include: [
      "src/**/*.{test,spec}.?(c|m)[jt]s?(x)",
      "../testers-dashboard/frontend/src/**/*.{test,spec}.?(c|m)[jt]s?(x)",
    ],
  },

  resolve: {
    alias: {
      "@": resolve(__dirname, "./src"),
      "@testers-dashboard": resolve(__dirname, "../testers-dashboard/frontend/src"),
    },
  },

  server: {
    fs: {
      // Testers Dashboard code lives outside this project root
      // (../testers-dashboard/frontend/src) but is still part of this same
      // Vite build - allow the dev server to read it.
      allow: [resolve(__dirname, ".."), resolve(__dirname)],
    },
    proxy: {
      "/api/plivo/acc-analytics": {
        target: "http://localhost:4001",
        changeOrigin: true,
      },
      "/api/plivo/acc-queries": {
        target: "http://localhost:4001",
        changeOrigin: true,
      },
      "/api/plivo/download-acc-queries": {
        target: "http://localhost:4001",
        changeOrigin: true,
      },
      "/api": {
        target: "http://localhost:4000",
        changeOrigin: true,
      },
    },
  },
});
