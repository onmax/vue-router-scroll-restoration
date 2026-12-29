// @ts-check
import { createConfigForNuxt } from '@nuxt/eslint-config/flat'

export default createConfigForNuxt({
  features: {
    tooling: true,
    stylistic: true,
  },
  dirs: {
    src: ['./playground', './fixtures'],
  },
}).prepend({
  ignores: ['**/.nuxt', '**/.output', '**/.output-zero', '**/dist-zero', 'dist', 'test-results', 'playwright-report'],
})
