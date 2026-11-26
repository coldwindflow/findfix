import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// SITE_URL must be the confirmed public domain at launch (not yet confirmed by the founder).
const site = process.env.SITE_URL || 'http://127.0.0.1:3001';

export default defineConfig({
  site,
  output: 'static',
  trailingSlash: 'never',
  build: { format: 'file', inlineStylesheets: 'auto' },
  integrations: [sitemap()],
  devToolbar: { enabled: false },
});
