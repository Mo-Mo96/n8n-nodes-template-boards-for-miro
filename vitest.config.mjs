import { defineConfig } from 'vitest/config';

export default defineConfig({
	resolve: {
		// Use n8n-workflow's CommonJS build, as n8n itself does. Vitest then loads it untouched and does
		// not warn about the package's missing source maps.
		alias: { 'n8n-workflow': new URL('./node_modules/n8n-workflow/dist/cjs/index.js', import.meta.url).pathname },
	},
	test: {
		server: { deps: { external: [/n8n-workflow/] } },
		include: ['test/unit/**/*.test.mts'],
		testTimeout: 20000,
	},
});
