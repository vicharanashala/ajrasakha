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
      VAPID_PUBLIC_KEY: 'BBZ0qLvxnC0V0fodCybCJtA4eDPkZk_iwv2PpS6ATk3N0Ns1mP0aaB4r1Ec8Yp_-w6NB5tU1Uub3SFZ6DGHG4go',
      VAPID_PRIVATE_KEY: 'RMR0gHgeP_P67LM04Er6M2neHOSkM_28zKamqtVQYGI',
      PLIVO_AUTH_ID: 'MAMAYYYYYYYYYYYYYYYY',
      PLIVO_AUTH_TOKEN: 'dummy_plivo_auth_token_for_tests',
      NODE_ENV: 'test',
    }
  }
});
