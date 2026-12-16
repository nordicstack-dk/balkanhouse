import { defineConfig } from 'vitest/config'
import tsconfigPaths from 'vite-tsconfig-paths'

// Database-backed specs: refuse to start without a dedicated TEST_DATABASE_URL.
export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    environment: 'node',
    setupFiles: ['./vitest.db.setup.ts'],
    include: ['tests/db/**/*.db.spec.ts'],
    // One database: run the files one after another.
    fileParallelism: false,
  },
})
