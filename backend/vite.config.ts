import { defineConfig } from 'vitest/config';
import swc from 'unplugin-swc'
import tsconfigPaths from 'vite-tsconfig-paths';

export default defineConfig({
  plugins: [
    tsconfigPaths(),   // ← picks up your tsconfig.json “paths” mappings
    // This is required to build the test files with SWC
    swc.vite({
      sourceMaps: true,

      jsc: {
        target: "es2022",
        externalHelpers: true,
        keepClassNames: true,
        parser: {
          syntax: "typescript",
          tsx: true,
          decorators: true,
          dynamicImport: true,
        },
        transform: {
          useDefineForClassFields: false,
          legacyDecorator: true,
          decoratorMetadata: true
        }
      },
      module: {
        type: "es6",
        strictMode: true,
        lazy: false,
        noInterop: false
      },
      isModule: true
    })
  ],
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    hookTimeout: 30000,
    env: {
      VAPID_EMAIL: 'test@ajrasakha.org',
      VAPID_PUBLIC_KEY: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDZKrxZJjS5RasfzsBIgahTQnpzkspbvTfeVN3OsU',
      VAPID_PRIVATE_KEY: 'dummy_private_key_dummy_private_key_dummy_priv',
      PLIVO_AUTH_ID: 'MAMAYYYYYYYYYYYYYYYY',
      PLIVO_AUTH_TOKEN: 'dummy_plivo_auth_token_for_tests',
      NODE_ENV: 'test',
    }
  }
});
