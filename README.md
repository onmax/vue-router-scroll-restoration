<p align="center">
  <img src="./.github/assets/banner.svg" alt="vue-router-scroll-restoration: Back lands where you left off, in any scroll container" width="100%">
</p>

<h1 align="center">Vue Router Scroll Restoration</h1>

<p align="center">Scroll restoration for Vue Router and Nuxt on any scroll container, not only <code>window</code>.</p>

<p align="center">
  <a href="https://npmx.dev/package/vue-router-scroll-restoration"><img src="https://comark-ui.onmax.me/badge.svg?source=npm-version&amp;package=vue-router-scroll-restoration&amp;icon=npm" alt="vue-router-scroll-restoration version"></a>
  <a href="https://npmx.dev/package/vue-router-scroll-restoration"><img src="https://comark-ui.onmax.me/badge.svg?source=npm-downloads&amp;package=vue-router-scroll-restoration&amp;period=month&amp;icon=npm" alt="vue-router-scroll-restoration downloads"></a>
  <a href="https://npmx.dev/package/vue-router-scroll-restoration"><img src="https://comark-ui.onmax.me/badge.svg?label=license&amp;value=MIT" alt="License"></a>
</p>

Vue Router saves and restores the window's scroll position, and nothing else ([vuejs/vue-router#1187](https://github.com/vuejs/vue-router/issues/1187), open since 2017). Most dashboards don't scroll the window. They scroll a `<div>` next to the sidebar. So in a Vue or Nuxt dashboard:

- you scroll a list down to row 30 and open a row, and the next page opens halfway down
- you press Back, and the list is at the top again
- the list loads its rows after the page shows, so even a hand-written fix lands at the top, because the page wasn't tall enough yet

![Plain Vue Router opens the next page halfway down and loses your place on Back; with the package the page opens at the top and Back returns to row 30](./.github/assets/back.gif)

This package saves the position of the window and of the elements that scroll, per history entry, and puts it back on Back, Forward and reload. It waits for the page to render, and keeps re-applying the position while late content loads, until the position holds or you scroll yourself.

![When the table loads after the page shows, plain Vue Router lands at the top; the package waits for the rows and lands on row 60](./.github/assets/late.gif)

## Quick start (Nuxt)

```sh
npx nuxt module add vue-router-scroll-restoration
```

That is all. A layout that scrolls an element instead of the window just works:

```vue
<!-- app/layouts/default.vue -->
<template>
  <div class="flex h-dvh">
    <AppSidebar />
    <main class="flex-1 overflow-y-auto">
      <slot />
    </main>
  </div>
</template>
```

It needs `vue` 3.5 or newer and `vue-router` 4.2 or newer, including 5. The Nuxt module needs Nuxt 4.

The module replaces Nuxt's `scrollBehavior`. It restores after `page:loading:end` and the page transition, the same moment Nuxt's own behaviour waits for. If your app has an `app/router.options.ts` that sets `scrollBehavior`, yours wins and the module does nothing.

Render nested pages with `<NuxtPage>`. It fires `page:loading:end`; a plain `<RouterView>` doesn't, so the restore would run too early.

## Vue without Nuxt

```sh
pnpm add vue-router-scroll-restoration
```

```ts
import { createRouter, createWebHistory } from 'vue-router'
import { setupScrollRestoration } from 'vue-router-scroll-restoration'

const router = createRouter({ history: createWebHistory(), routes })

setupScrollRestoration(router)
```

`setupScrollRestoration` replaces the router's `scrollBehavior`. You can call it before or after the first navigation.

## Features

- A new page starts at the top, or at the `#hash` target, also when that loads a moment later. A sidebar outside the page keeps its position.
- Back and Forward restore the position each visit had, also after a reload.
- A link that only changes the query, like a filter, keeps the position. Back and Forward restore the one each entry had.
- The position is re-applied while content loads, for up to 3 seconds.
- Scrolling, touching, clicking or typing stops a pending restore, and so does a new navigation.
- The window and any number of elements are tracked side by side.

## Options

| Option | Default | |
| --- | --- | --- |
| `containers` | found on the page | Selectors of the elements that scroll, to track those and no others. `'window'` is the document; the Nuxt module always adds it. Each selector saves the first element it matches, and warns in development when it matches more. |
| `settle` | `3000` | Keep re-applying a restored position while content loads, for at most this many milliseconds. `false` restores once. |
| `ready` | `nextTick` | Vue Router only. Resolves when the new page is on screen; the restore waits for it. |

### Page transitions

With Vue Router alone, the default `ready` resolves on the next tick, while an out-in `<Transition>` still shows the old page. Wait for the new page instead, with a fallback for navigations that reuse the component and run no transition:

```ts
let entered = () => {}
setupScrollRestoration(router, {
  ready: () => new Promise<void>((resolve) => {
    entered = resolve
    setTimeout(resolve, 1000)
  }),
})
export const onPageEnter = () => entered()
```

```vue
<RouterView v-slot="{ Component }">
  <Transition mode="out-in" @enter="onPageEnter">
    <component :is="Component" />
  </Transition>
</RouterView>
```

Nuxt needs none of this: the module waits for the page transition itself.

### Which elements are tracked

Without `containers`, the package takes every element that is scrolled when you leave a page and either wraps the page, like a layout's `<main>`, or is inside it, like a panel or a list. Elements outside the page, like a sidebar, are never moved. This includes Nuxt UI dashboards, where each page's `UDashboardPanel` scrolls its body.

An element is found again by its place in the DOM. If that place changes between visits, for example when a banner appears above it, give it a `data-scroll-restoration-id`:

```vue
<div data-scroll-restoration-id="results" class="overflow-y-auto">…</div>
```

Set `containers` to choose them yourself. Then only the listed selectors and elements with `data-scroll-restoration-id` are tracked:

```ts
scrollRestoration: {
  containers: ['main'],
},
```

## Per route

```ts
definePageMeta({
  // leave the scroll alone when navigating to this page, as in Nuxt
  scrollToTop: false,
  // one saved position for every visit, links included, instead of one per history entry
  scrollKey: 'products',
})
```

With plain Vue Router, put both in the route's `meta`. `scrollToTop` can also be a function that returns `false`.

`scrollKey` is for overview pages. Without it, a position belongs to one history entry, so clicking an in-page "Back to products" link (a push, not a Back) opens the overview at the top. With a `scrollKey`, every visit to the overview shares one position. It is read from the matched leaf route only, so child routes don't inherit their parent's key.

## How it works

The package has three entries:

| Entry | What it does |
| --- | --- |
| `vue-router-scroll-restoration/core` | DOM only, no Vue. Finds containers, captures and restores positions, keeps them per key in memory and writes them to `sessionStorage` on `pagehide`. |
| `vue-router-scroll-restoration` | `setupScrollRestoration(router, options)` for Vue Router. |
| `vue-router-scroll-restoration/nuxt` | The Nuxt module. Sets up the plugin and waits for Nuxt's page and transition hooks. |

On every navigation the plugin captures all containers in `beforeEach`, while the old page is still on screen, under the key of the history entry you're leaving. Keys come from Vue Router's `history.state.position`, and the history listener tells a Back or Forward from a push. A push or replace starts at the top, a Back, Forward or reload restores.

To restore, the core sets each position and checks it again whenever the layout changes, until the `settle` time runs out or you take over with the wheel, a touch, a pointer or a key. Between layout changes it does no work. When late content changes the page's height, or a shorter loading state leaves the container unable to scroll that far, it applies the position again. Any other change of position came from the app, so it leaves that container alone from then on.

## Size and timings

Minified and gzipped with esbuild, `vue` and `vue-router` external:

| Entry | min | min+gzip |
| --- | --- | --- |
| `vue-router-scroll-restoration` | 13.4 kB | 5.4 kB |
| `vue-router-scroll-restoration/core` | 6.9 kB | 2.8 kB |
| `vue-router-scroll-restoration/nuxt` (client plugin) | 13.9 kB | 5.6 kB |

Medians of 15 runs in Chromium against the production playgrounds:

| | Vue Router | Nuxt |
| --- | --- | --- |
| Back restores the position, after `popstate` | 0.7 ms | 28 ms, after `page:loading:end` and a frame, as Nuxt's own `scrollBehavior` |
| Back to a table that renders 1.5 s later | 1505 ms | 1534 ms |
| Script time per navigation, with / without the package | 0.29 / 0.22 ms | |

Without `containers`, leaving a page also reads every element inside it: about 0.6 ms for 1,000 elements, 6 ms for 10,000 and 64 ms for 100,000. Name `containers` to skip that.

## Why another package

People have asked Vue Router to restore a scroll container since 2017 ([vuejs/vue-router#1187](https://github.com/vuejs/vue-router/issues/1187), [vuejs/router#2249](https://github.com/vuejs/router/discussions/2249)). posva's answer is a more flexible API later, and [`vue-router-better-scroller`](https://github.com/antfu/vue-router-better-scroller) until then. With Nuxt UI's `UDashboardPanel`, which scrolls its body and never the window, it loses your place in two cases. It saves a position only when you leave by a link, so Forward lands at the top. And it restores once after `nextTick`, before a Nuxt page or a table that fetches its rows is tall enough, so Back lands at the top too. It has sat at v0.0.0 since 2023 and has no Nuxt module.

Nuxt's own `scrollBehavior` waits for the right moment, but only scrolls `window`. The experimental scroll restoration in Vue Router 5.4 handles several containers, but keys positions by path, so a link to a page you saw before opens at its old position. It also restores once, and Nuxt doesn't use it yet.

None of them does what this package does together: any number of containers, one position per history entry, re-applying while content loads, and a Nuxt module.

## Compared with

Vue Router's and Nuxt's default `scrollBehavior` handle `window` only.

| | Inner containers | Back and Forward per history entry | Waits for late content | Nuxt | min+gzip |
| --- | --- | --- | --- | --- | --- |
| this package | yes | yes | yes, until it holds or `settle` ms | module | 5.4 kB |
| [`vue-router/experimental`](https://github.com/vuejs/router/blob/main/packages/docs/experimental/scroll-restoration.md) (5.4) | per component, with `capture` and `restore` | keyed by path and hash, so a push to a page you saw before restores its old position | no, restores once | no | +0.95 kB in `vue-router` |
| [`vue-router-better-scroller`](https://github.com/antfu/vue-router-better-scroller) | yes | saves only when leaving by link, so Forward lands at the top | no, restores once after `nextTick` | no | 0.9 kB |
| [`nuxt-scroll-restoration`](https://github.com/shimizukawa/nuxt-scroll-restoration) | window only | yes, by patching `history.pushState` | retries for 3 s | Nuxt 3 module | 2.2 kB |

[SPEC.md](./SPEC.md) has the full research, the 18 scenarios the tests cover, and what isn't built yet.

## Inspiration

- [TanStack Router's scroll restoration](https://github.com/TanStack/router/blob/main/packages/router-core/src/scroll-restoration.ts) gave me `data-scroll-restoration-id` and one saved position per history entry. It's tied to TanStack's router, so I took the ideas and not the code.
- [Nuxt's default `scrollBehavior`](https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/pages/runtime/router.options.ts) set the timing. The restore waits for `page:loading:end` and the page transition, and honours `scrollToTop`.
- [`vue-router-better-scroller`](https://github.com/antfu/vue-router-better-scroller) by [antfu](https://github.com/antfu) and [posva](https://github.com/posva) showed that a list of selectors is enough to name the containers.
- [`vue-router/experimental`](https://github.com/vuejs/router/blob/main/packages/docs/experimental/scroll-restoration.md) shaped the API. I kept it close, with capture and restore per container and `scrollToTop`, so this package can move onto it if upstream adds per-entry keys and re-applying.

## Not supported

- Horizontal scrolling inside grids
- Virtual lists that need an item index instead of a pixel offset
- Restoring before hydration on reload. The position comes back once the app has mounted.
- Telling some app scrolls from a loading state. A section that swaps in a shorter state and back between two frames moves the position toward the top, and the restore puts it back. If your app scrolls by itself during `settle`, with no user input first, in the same task as a class or text change, the restore takes that move for the same thing and puts the saved position back. A scroll that follows a click, touch, wheel or key isn't affected: the input ends the restore. To avoid it, scroll after `settle` or set `settle: false`.

## Develop

```sh
pnpm install
pnpm dev:prepare   # stub the module and generate types
pnpm dev           # Nuxt playground on :4310
pnpm dev:vue       # Vue Router playground on :4311
pnpm lint
pnpm typecheck
pnpm build:playgrounds # each playground with named containers and without
pnpm test:e2e      # the 18 scenarios, Chromium and WebKit
```

## Release

Releases are cut by [uppt](https://github.com/danielroe/uppt) from [conventional commits](https://www.conventionalcommits.org). Every push to `main` opens or updates a draft release PR with the next version and changelog. Merging it tags the release and publishes to npm with provenance.

## License

[MIT](./LICENSE)
