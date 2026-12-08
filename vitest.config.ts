import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@twse/shared': path.resolve(__dirname, 'shared/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: [
      'shared/tests/**/*.test.ts',
      'server/tests/**/*.test.ts',
      'client/tests/**/*.test.{ts,tsx}',
    ],
  },
});
