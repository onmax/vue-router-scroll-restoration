import type { NuxtPage } from 'nuxt/schema'
import type { FixtureRoute } from '../fixtures/routes'
import { fileURLToPath } from 'node:url'
import { routes } from '../fixtures/routes'

function toPage({ page, children, ...route }: FixtureRoute): NuxtPage {
  return {
    ...route,
    file: page && fileURLToPath(new URL(`../fixtures/pages/${page}.vue`, import.meta.url)),
    children: children?.map(toPage),
  }
}

export default defineNuxtConfig({
  modules: ['../src/module'],
  pages: true,
  devtools: { enabled: false },
  compatibilityDate: '2026-10-01',
  // SCROLL_ZERO_CONFIG=1 names no container, for the tests of the default
  nitro: { output: { dir: process.env.SCROLL_ZERO_CONFIG ? '.output-zero' : '.output' } },
  hooks: {
    'pages:extend': pages => void pages.push(...routes.map(toPage)),
  },
  scrollRestoration: process.env.SCROLL_ZERO_CONFIG
    ? {}
    : { containers: ['window', '[data-scroll-root]'] },
})
