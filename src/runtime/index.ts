import type { Moves, PreservePending, ScrollSnapshot } from './core'
import type { RouteLocationNormalized, RouteLocationNormalizedLoaded, Router } from 'vue-router'
import type { ComponentInternalInstance, ComponentPublicInstance, VNode } from 'vue'
import { isVNode, nextTick } from 'vue'
import { START_LOCATION } from 'vue-router'
import { abortOnInput, awaitSection, belongsToPage, captureScroll, CONTAINER_ATTRIBUTE, createScrollStore, findContainers, findPageContainers, followMoves, jump, resolvePagePaths, restoreTracked, WINDOW } from './core'

export type { ScrollPosition, ScrollSnapshot } from './core'

export type NavigationType = 'push' | 'replace' | 'traverse' | 'reload'

export interface ScrollRestorationOptions {
  /**
   * Selectors of the elements that scroll, `'window'` for the document. Elements with
   * `data-scroll-restoration-id` are tracked as well. Without it, the window, the scrollers
   * around the routed page and those inside it are found on the page.
   */
  containers?: string[]
  /**
   * Keep re-applying a restored position while content loads, for at most this many milliseconds.
   * User input or a new navigation stops it. `false` restores once.
   * @default 3000
   */
  settle?: number | false
  /**
   * Resolves when the new page is on screen. Restoring waits for it.
   * @default nextTick
   */
  ready?: (to: RouteLocationNormalized, from: RouteLocationNormalizedLoaded) => Promise<unknown>
}

declare module 'vue-router' {
  interface RouteMeta {
    /**
     * Shares one saved position between every visit to this route, links included, instead of
     * one per history entry. Read from the matched leaf route only, so child routes don't inherit it.
     */
    scrollKey?: string | ((to: RouteLocationNormalized) => string | undefined)
    /**
     * Set to `false` (or a function returning `false`) to leave the scroll position alone when
     * navigating to this route.
     */
    scrollToTop?: boolean | ((to: RouteLocationNormalizedLoaded, from: RouteLocationNormalizedLoaded) => boolean)
  }
}

/**
 * Saves the scroll position of every container when you leave a page and restores it when you
 * come back with Back, Forward or a reload. Other navigations start at the top, or at the hash.
 * Links that change only the query keep the position, and so do routes whose meta has
 * `scrollToTop: false` (or a function returning `false`), as in Nuxt.
 *
 * Replaces the router's `scrollBehavior`. Call it before or after the first navigation.
 * Does nothing on the server.
 */
export function setupScrollRestoration(router: Router, options: ScrollRestorationOptions = {}): void {
  if (typeof window === 'undefined')
    return

  const { containers: named, settle, ready = () => nextTick() } = options
  const containers = named ?? [WINDOW]
  const store = createScrollStore('vue-router-scroll-restoration')
  const routerHistory = router.options.history
  const entry = () => routerHistory.state.position as number

  router.options.scrollBehavior = undefined
  if (containers.includes(WINDOW))
    history.scrollRestoration = 'manual'

  // Prefixed keys keep snapshots readable across application updates.
  let currentKey: string | undefined
  let popped: unknown
  let restoring: AbortController | undefined
  let root: ComponentInternalInstance | undefined
  // a function component has no instance to recognise it by
  let left: { page: Node, component: unknown } | undefined

  function scope() {
    const { matched } = router.currentRoute.value
    const records = matched.filter(record => record.components?.default)
    const leaf = records.at(-1)
    const component = leaf?.components?.default
    let mounted = leaf?.instances.default
    // While Suspense holds a page back, RouterView registers the previous one on its record
    if (mounted instanceof Node) {
      if (mounted === left?.page && component !== left.component)
        return { component, page: undefined, roots: [] }
      return { component, page: mounted, roots: mounted instanceof Element ? [mounted] : [] }
    }
    root = mounted?.$.root ?? root
    // Vue sets `suspense` on every instance but leaves it out of the public type.
    const instance: (ComponentInternalInstance & { suspense?: VNode['suspense'] }) | undefined = mounted?.$
    if (isHolding(instance?.suspense))
      mounted = undefined
    // Nuxt can remount a keyed page on the same record. The outgoing
    // RouterView unmount hook can clear the new instance after it mounted.
    if (!mounted && leaf) {
      const parent = records.slice(0, -1).reverse().find(record => record.instances.default)?.instances.default
      const tree = parent && !(parent instanceof Node) ? parent.$.subTree : root?.subTree
      mounted = tree && findView(tree, component)
    }
    const page: Node | undefined = mounted?.$el
    return page?.isConnected ? { component, page, roots: elementsOf(mounted) } : { component, page: undefined, roots: [] }
  }

  let initialPage = true
  let pendingCapture: { moved: Set<string>, snapshot: ScrollSnapshot | undefined, finish: () => void } | undefined
  let previous: Element[] = []
  let preservePending: PreservePending | undefined
  // Aborts when the reader leaves the page or its time to settle has passed; input doesn't abort it
  let visit: AbortController | undefined
  // Follows the page from its navigation on, for a `#section` that isn't there yet
  let moves: Moves | undefined
  const capture = () => {
    if (currentKey === undefined)
      return
    let found = findContainers(containers)
    if (!named) {
      const { component, page, roots } = scope()
      // Only initial hydration can use the document before the view mounts.
      if (!page && !initialPage && router.currentRoute.value.matched.length)
        return
      if (page) {
        left = { page, component }
        found = found.filter(({ id, element }) => id === WINDOW || belongsToPage(element, page, roots))
      }
      // During hydration the page may not have mounted yet.
      const automatic = findPageContainers(page, page ? roots : [document.body])
      found.push(...automatic)
      previous = found.map(container => container.element)
    }
    if (pendingCapture && !pendingCapture.moved.size)
      return
    const captured = captureScroll(found)
    if (pendingCapture) {
      for (const [id, position] of Object.entries(pendingCapture.snapshot ?? {})) {
        if (!pendingCapture.moved.has(id))
          captured[id] = position
      }
    }
    preservePending?.(captured, found)
    store.set(currentKey, captured)
  }

  const navigated = (to: RouteLocationNormalized, from: RouteLocationNormalizedLoaded, traverse: boolean) => {
    const leaving = previous
    previous = []
    const first = from === START_LOCATION
    // A fresh load after Back takes the index of the entry it pruned, whose snapshot isn't its own
    const reload = first && ['reload', 'back_forward'].includes((performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type ?? '')
    const scrollKey = to.matched.at(-1)?.meta.scrollKey
    const shared = typeof scrollKey === 'function' ? scrollKey(to) : scrollKey
    const previousKey = currentKey
    currentKey = shared ? `key:${shared}` : `entry:${entry()}`
    const stays = samePlace(to, from)
    if (stays && currentKey === previousKey)
      return
    // An interrupted push may never capture a replacement for a pruned entry.
    if (!shared && !traverse && !reload)
      store.delete(currentKey)

    // A link leaves a restore that is still running to finish on the same page
    const keepVisible = stays && !traverse
    if (keepVisible && !restoring?.signal.aborted)
      return
    initialPage = first
    // Not before: a navigation that is refused or overtaken leaves the reader on this page
    restoring?.abort()
    visit?.abort()
    pendingCapture?.finish()
    const scrollToTop = to.meta.scrollToTop
    // SAFETY: Both currentRoute and successful afterEach navigations have resolved lazy route components.
    if ((typeof scrollToTop === 'function' ? scrollToTop(to as RouteLocationNormalizedLoaded, from) : scrollToTop) === false)
      return

    // a new entry has nothing saved; a replaced one holds the page it replaced
    const snapshot = currentKey.startsWith('key:') || traverse || reload ? store.get(currentKey) : undefined
    // the browser already shows a freshly loaded page at the top
    if (!snapshot && (stays || (first && !to.hash)))
      return

    const controller = restoring = new AbortController()
    const hash = (traverse || reload) && snapshot ? '' : to.hash
    // also while waiting for the page, which in Nuxt can take a while
    abortOnInput(controller)
    moves = hash && settle !== false && !keepVisible ? followMoves(controller.signal, settle) : undefined
    function endWait() {
      if (pendingCapture?.finish === endWait) {
        window.removeEventListener('scroll', moved, true)
        pendingCapture = undefined
      }
    }
    function moved(event: Event) {
      if (!controller.signal.aborted || !pendingCapture)
        return
      // A shared layout can still be scrolling around the outgoing Suspense view.
      const { page, roots } = scope()
      if (router.currentRoute.value.matched.some(record => record.components?.default) && !page)
        return
      const target = event.target === document ? document.scrollingElement : event.target
      const tracked = findContainers(containers)
      if (!named) {
        const paths = Object.keys(pendingCapture.snapshot ?? {}).filter(id => id.startsWith(':root>'))
        tracked.push(...findPageContainers(page, roots), ...resolvePagePaths(paths, page, roots))
      }
      for (const { id, element } of tracked) {
        if (element === target)
          pendingCapture.moved.add(id)
      }
    }
    if (named || snapshot) {
      // After input cancels restoration, only a tracked scroll makes the position the reader's own.
      pendingCapture = { moved: new Set(), snapshot, finish: endWait }
      window.addEventListener('scroll', moved, { capture: true, passive: true })
    }
    // A query link keeps the view still, but a shared position stays saved until the reader scrolls.
    if (keepVisible) {
      controller.abort()
      return
    }
    ready(to, from).then(async () => {
      const { signal } = controller
      const cancelled = () => {
        // Input can cancel writes before readiness without moving any container.
        if (signal.aborted && !snapshot)
          endWait()
        return signal.aborted
      }
      if (cancelled())
        return
      // Suspense may still be displaying the previous view after nextTick.
      if (!named && !scope().page && to.matched.length) {
        await new Promise<void>((resolve) => {
          const observer = new MutationObserver(check)
          async function check() {
            // RouterView registers a page after inserting it
            await nextTick()
            if (scope().page)
              finish()
          }
          function finish() {
            observer.disconnect()
            signal.removeEventListener('abort', finish)
            resolve()
          }
          signal.addEventListener('abort', finish)
          observer.observe(document.body, { childList: true, subtree: true })
          check()
        })
        if (cancelled())
          return
      }
      // A scroll undone in the same task is only observable at the next scroll event.
      const missing = !!hash && !document.getElementById(hash.slice(1))
      const observing = missing && !snapshot && settle !== false
      if (missing && moves && settle !== false) {
        // Observe insertions now, before deferring the reset to the next frame.
        if (observing)
          awaitSection(hash.slice(1), settle ?? 3000, moves)
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
        if (cancelled())
          return
      }
      endWait()
      const stay = visit = new AbortController()
      const found = findContainers(containers)
      // A shared snapshot with no present anchor needs normal late-container binding.
      const anchor = missing && snapshot ? '' : hash
      if (hash && !anchor) {
        moves?.check()
        if (moves?.moved)
          return
        moves?.stop()
      }
      const restore = (targets: typeof found) => {
        restoreTracked(targets, snapshot, anchor, { signal, settle, until: stay.signal, observing, moves: anchor ? moves : undefined }, (pending) => {
          preservePending = pending
        })
      }
      if (named) {
        // A loading view can replace even a selector that matched at ready().
        const tracked = Object.keys(snapshot ?? {}).filter(id => id !== WINDOW && (snapshot?.[id]?.top || snapshot?.[id]?.left))
        if (settle === false || !tracked.length || anchor) {
          restore(found)
          return
        }
        const matches = (items: typeof found) => items.filter(({ id }) => tracked.includes(id))
        watchContainers(found.filter(({ id }) => !tracked.includes(id)), tracked, matches(found), settle ?? 3000, () =>
          matches(findContainers(containers)))
        return
      }

      const { page, roots } = scope()
      const ids = Object.keys(snapshot ?? {}).filter(id => id !== WINDOW)
      const paths = ids.filter(id => id.startsWith(':root>'))
      const marked = new Set(ids.filter(id => !id.startsWith(':root>')))
      const saved = resolvePagePaths(paths, page, roots)
      const restored = new Set(saved.map(container => container.element))
      const resets = findPageContainers(page, roots, leaving).filter(container => !restored.has(container.element))
      const scoped = found.filter(({ id, element }) => id === WINDOW || (
        belongsToPage(element, page, roots) && (marked.has(id) || (element !== page && element.contains(page ?? null)) || leaving.includes(element))
      ))
      if (!ids.length || settle === false || anchor) {
        restore([...scoped, ...saved, ...resets])
        return
      }

      const initial = scoped.filter(({ id }) => !marked.has(id))
      const matchesNow = [...saved, ...scoped.filter(({ id }) => marked.has(id))]
      watchContainers([...initial, ...resets], ids, matchesNow, settle ?? 3000, () => {
        const current = scope()
        const matches = resolvePagePaths(paths, current.page, current.roots)
        if (marked.size) {
          matches.push(...findContainers([]).filter(({ id, element }) =>
            marked.has(id) && belongsToPage(element, current.page, current.roots)))
        }
        return matches
      })

      function watchContainers(
        present: typeof found,
        trackedIds: string[],
        firstMatches: typeof found,
        duration: number,
        resolve: () => typeof found,
      ) {
        let preserveInitial: PreservePending | undefined
        restoreTracked(present, snapshot, '', { signal, settle, until: stay.signal }, (pending) => {
          preserveInitial = pending
        })
        // A late sibling can take a placeholder's path while the original
        // element stays connected. Stop the old restore before rebinding it.
        const deadline = performance.now() + duration
        const bound = new Map<string, { element: Element, controller: AbortController, left: number, top: number, ownsPosition: () => boolean }>()
        const released = new Set<string>()
        const stable = (id: string) => named || !id.startsWith(':root>')
        function appPositioned(element: Element) {
          // A selector may already have applied a clamped offset before its alias appeared.
          return (element.scrollLeft !== 0 || element.scrollTop !== 0)
            && !Array.from(bound.values()).some(item => item.element === element && item.ownsPosition())
        }
        function bind(matches: typeof found, remaining: number) {
          const next = new Map(matches.map(({ id, element }) => [id, element]))
          for (const [id, old] of bound) {
            if (next.get(id) === old.element)
              continue
            if (stable(id) && !old.ownsPosition())
              released.add(id)
            old.controller.abort()
            bound.delete(id)
            if (old.element.isConnected && old.ownsPosition())
              jump(old.element, { left: old.left, top: old.top })
          }
          if (signal.aborted)
            return
          for (const [id, element] of next) {
            if (stable(id) && matches !== firstMatches && !bound.has(id) && appPositioned(element))
              released.add(id)
            if (bound.has(id) || released.has(id))
              continue
            const local = new AbortController()
            const { scrollLeft: left, scrollTop: top } = element
            const ownsPosition = restoreTracked([{ id, element }], snapshot, '', { signal, settle: remaining, until: local.signal })
            bound.set(id, { element, controller: local, left, top, ownsPosition })
          }
        }
        bind(firstMatches, duration)
        preservePending = (captured, bindings) => {
          preserveInitial?.(captured, bindings)
          for (const id of trackedIds) {
            if (released.has(id))
              continue
            const item = bound.get(id)
            const position = snapshot?.[id]
            const current = bindings.find(binding => binding.id === id)
            // Capture can run synchronously before the observer sees a replacement.
            if (current && current.element !== item?.element && (!stable(id) || appPositioned(current.element)))
              continue
            if (position && (item ? item.ownsPosition() : stable(id) || !captured[id]))
              captured[id] = position
          }
        }
        const observer = new MutationObserver(() => {
          const remaining = deadline - performance.now()
          if (remaining <= 0)
            return
          bind(resolve(), remaining)
        })
        const timer = setTimeout(() => stay.abort(), duration)
        stay.signal.addEventListener('abort', () => {
          clearTimeout(timer)
          observer.disconnect()
          preservePending = undefined
          for (const item of bound.values())
            item.controller.abort()
        })
        // Without names, a late insertion after input can still reveal a temporary binding that
        // needs to be undone before the deadline.
        if (trackedIds.some(stable)) {
          signal.addEventListener('abort', () => {
            if (named)
              observer.disconnect()
            // Late panels no longer receive writes. Remember their first scroll even if
            // the reader subsequently returns to zero before capture.
            window.addEventListener('scroll', (event) => {
              for (const { id, element } of resolve()) {
                if (element === event.target && stable(id) && bound.get(id)?.element !== element)
                  released.add(id)
              }
            }, { capture: true, passive: true, signal: stay.signal })
          }, { signal: stay.signal })
        }
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: !!named || trackedIds.some(stable),
          attributeFilter: !named && trackedIds.some(stable) ? [CONTAINER_ATTRIBUTE] : undefined,
        })
      }
    })
  }

  // A push or replace writes a new state, so this one stays only while Back or Forward has the last word
  routerHistory.listen(() => popped = routerHistory.state)
  // Any other place ends the wait for a section, also a query link or a link that is refused
  const endMoves = (to: RouteLocationNormalized, from: RouteLocationNormalized) => {
    if (to.fullPath !== from.fullPath)
      moves?.cancelJump()
  }
  // the old page is still on screen
  router.beforeEach((to, from) => {
    capture()
    endMoves(to, from)
    if (named && !samePlace(to, from)) {
      const { page, component } = scope()
      if (page)
        left = { page, component }
    }
  })
  router.afterEach((to, from, failure) => {
    // An app's own guard can refuse a link before the one above runs
    // A superseded guard can finish after a newer visit has started.
    if (!failure || from === router.currentRoute.value)
      endMoves(to, from)
    if (!failure)
      navigated(to, from, popped === routerHistory.state)
  })
  if (router.currentRoute.value !== START_LOCATION)
    navigated(router.currentRoute.value, START_LOCATION, false)

  const persist = () => {
    capture()
    store.persist()
  }
  window.addEventListener('pagehide', persist)
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && persist())
}

/** Follow the rendered branch only, skipping inactive Suspense content. */
function findView(node: VNode, type: unknown): ComponentPublicInstance | undefined {
  if (node.type === type && node.component?.proxy && node.el?.isConnected)
    return node.component.proxy
  if (isHolding(node.suspense))
    return
  const branch = node.component?.subTree ?? node.suspense?.activeBranch
  if (branch)
    return findView(branch, type)
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const view = isVNode(child) && findView(child, type)
      if (view)
        return view
    }
  }
}

/** Whether Suspense still shows a page while the next one loads off screen. Hydration loads it in place. */
function isHolding(suspense: VNode['suspense'] | undefined): boolean {
  return !!suspense?.pendingBranch && !suspense.pendingBranch.el?.isConnected
}

/** The root elements a component renders: a page can have several. */
function elementsOf(component: ComponentPublicInstance | null | undefined): Element[] {
  if (!component)
    return []
  let root = component.$.subTree
  while (root.component)
    root = root.component.subTree
  const end = root.anchor ?? root.el
  const elements: Element[] = []
  for (let node: Node | null = component.$el; node; node = node === end ? null : node.nextSibling) {
    if (node instanceof Element)
      elements.push(node)
  }
  return elements
}

/** Links that change only the query, and the forced replace Nuxt makes after hydration, keep the position. */
function samePlace(to: RouteLocationNormalized, from: RouteLocationNormalized) {
  return from !== START_LOCATION && to.path === from.path && to.hash === from.hash
}
