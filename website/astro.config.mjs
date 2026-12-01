import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import { resolveRelease } from './scripts/release.mjs';

// Default builds are "preview": noindex, robots Disallow, no sitemap, localhost canonical allowed.
// Production requires FINDFIX_RELEASE=production and a valid public https SITE_URL (see scripts/release.mjs).
const { production, site } = resolveRelease(process.env);

export default defineConfig({
  site,
  output: 'static',
  outDir: process.env.FINDFIX_OUT_DIR || 'dist',
  trailingSlash: 'never',
  build: { format: 'file', inlineStylesheets: 'auto' },
  // Sitemap lists approved public informational pages only (no data-subject tool, no 404).
  integrations: production ? [sitemap({ filter: (page) => !/\/(register\/manage|404)(\.html)?$/.test(new URL(page).pathname) })] : [],
  devToolbar: { enabled: false },
});
