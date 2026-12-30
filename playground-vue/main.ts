import type { Component } from 'vue'
import type { RouteRecordRaw } from 'vue-router'
import type { FixtureRoute } from '../fixtures/routes'
import { createApp, h, nextTick } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import { routes } from '../fixtures/routes'
import { setupScrollRestoration } from '../src/runtime/index'
import App from './App.vue'

const waitForAsync = new URLSearchParams(location.search).has('wait-for-async')
const slowReady = new URLSearchParams(location.search).has('slow-ready')
const pages = import.meta.glob<Component>('../fixtures/pages/*.vue')

function toRecord({ path, page, redirect, meta, children }: FixtureRoute): RouteRecordRaw {
  if (redirect)
    return { path, redirect }
  return { path, meta, component: pages[`../fixtures/pages/${page}.vue`]!, children: children?.map(toRecord) }
}

const functional = Object.assign(
  () => h('h1', { 'data-testid': 'title', 'style': { height: '2000px' } }, 'Functional'),
  { displayName: 'Functional' },
)

const router = createRouter({
  history: createWebHistory(),
  routes: [
    ...routes.map(toRecord),
    { path: '/functional', component: functional },
    ...['Long', 'Other'].map(page => toRecord({ path: `/swap/${page.toLowerCase()}`, page, meta: { swap: true } })),
    toRecord({ path: '/keyed/:id', page: 'Async', meta: { keyed: true } }),
    { path: '/group', children: [toRecord({ path: ':id', page: 'Panel' })] },
  ],
})
router.beforeEach(to => !to.meta.blocked)
// `vite build --mode without-restoration` shows plain Vue Router, for the README's comparisons
if (import.meta.env.MODE !== 'without-restoration')
  // `--mode zero-config` names no container, for the tests of the default
  setupScrollRestoration(router, import.meta.env.MODE === 'zero-config'
    ? { ready: slowReady ? () => new Promise(resolve => setTimeout(resolve, 1000)) : undefined }
    : {
        containers: ['window', '[data-scroll-root]'],
        async ready(to) {
          await nextTick()
          if (slowReady)
            await new Promise(resolve => setTimeout(resolve, 1000))
          while (waitForAsync && to.path === '/async' && router.currentRoute.value.path === to.path && document.querySelector('[data-testid="title"]')?.textContent?.trim() !== 'Async')
            await new Promise(resolve => requestAnimationFrame(resolve))
        },
      })

const app = createApp(App).use(router)
// Some apps mount once the router is ready
if (new URLSearchParams(location.search).has('mount-when-ready'))
  router.isReady().then(() => app.mount('#app'))
else
  app.mount('#app')
