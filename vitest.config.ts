import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { globalSetup: 'test/fixtures/scratch.ts' } });
