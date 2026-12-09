import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [cloudflareTest({
    wrangler: { configPath: resolve(process.cwd(), 'wrangler.jsonc') },
    // Tests never see a real token, whatever .dev.vars holds.
    miniflare: { bindings: { DISCORD_TOKEN: '', DEV_MODE: '1' } },
  })],
  // dir: globbing a UNC root (the resolved W: drive) finds no files; the drive-letter cwd works.
  test: { dir: process.cwd(), include: ['tests/worker/**/*.test.js'] },
});