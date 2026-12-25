import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		include: ['src/capture/**/*.test.ts'],
		environment: 'node',
	},
});
