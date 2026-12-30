export interface ScrollPosition {
  left: number
  top: number
}

/** Saved positions of one history entry, by container id. */
export type ScrollSnapshot = Record<string, ScrollPosition>

export interface ScrollContainer {
  id: string
  element: Element
}

/** The id of the document's own scroller in `containers` and in snapshots. */
export const WINDOW = 'window'

/** Elements with this attribute are tracked without configuration; its value is the container id. */
export const CONTAINER_ATTRIBUTE = 'data-scroll-restoration-id'

const USER_INPUT = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

const warned = new Set<string>()

function warnIfMultiple(selector: string) {
  // Bundlers replace the whole expression. Plain browser ESM has no process global.
  try {
    if (process.env.NODE_ENV === 'production')
      return
  }
  catch {
    return
  }

  if (warned.has(selector))
    return

  // Nuxt UI's sidebar and panels both have [data-slot="body"]: only the sidebar would be kept
  const count = document.querySelectorAll(selector).length
  if (count > 1) {
    warned.add(selector)
    console.warn(`[vue-router-scroll-restoration] "${selector}" matches ${count} elements. Only the first is saved and restored; use a selector that matches the one that scrolls.`)
  }
}

/**
 * Finds the containers on the page now: each selector in `selectors` (`'window'` for the
 * document), then every element with `data-scroll-restoration-id`.
 */
export function findContainers(selectors: readonly string[]): ScrollContainer[] {
  const containers: ScrollContainer[] = []
  for (const selector of selectors) {
    const element = selector === WINDOW ? document.scrollingElement : document.querySelector(selector)
    if (element && selector !== WINDOW)
      warnIfMultiple(selector)
    if (element)
      containers.push({ id: selector, element })
  }
  for (const element of document.querySelectorAll(`[${CONTAINER_ATTRIBUTE}]`))
    containers.push({ id: element.getAttribute(CONTAINER_ATTRIBUTE)!, element })
  return containers
}

// Capture scans the page. On navigation only surviving scrollers need a reset:
// a newly mounted element may already have been positioned by the app.
export function findPageContainers(
  page: Node | undefined,
  roots: readonly Element[],
  previous?: readonly Element[],
): ScrollContainer[] {
  const found = new Map<string, Element>()
  const elements = previous
    ? previous.filter(element => roots.some(root => root.contains(element)))
    : roots.flatMap(element => [element, ...element.querySelectorAll('*')])
  for (let element = page?.parentElement; element; element = element.parentElement)
    elements.push(element)
  for (const element of elements) {
    // the document's scroller is `'window'`, and marked elements are found by their id
    if ((element.scrollTop || element.scrollLeft) && element !== document.scrollingElement && !element.hasAttribute(CONTAINER_ATTRIBUTE))
      found.set(pathTo(element), element)
  }
  return Array.from(found, ([id, element]) => ({ id, element }))
}

export function belongsToPage(element: Element, page: Node | undefined, roots: readonly Element[]) {
  return !!page && (element.contains(page) || roots.some(root => root.contains(element)))
}

// A snapshot taken before hydration can include unrelated layout elements.
export function resolvePagePaths(paths: readonly string[], page: Node | undefined, roots: readonly Element[]) {
  const found: ScrollContainer[] = []
  if (!page)
    return found
  for (const id of paths) {
    const element = document.querySelector(id)
    if (element && !element.hasAttribute(CONTAINER_ATTRIBUTE) && belongsToPage(element, page, roots))
      found.push({ id, element })
  }
  return found
}

// Generated ids differ between visits, so the path counts siblings of the same tag
function pathTo(element: Element) {
  let path = ''
  for (let node = element; node.parentElement; node = node.parentElement) {
    let nth = 1
    for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
      if (sibling.localName === node.localName)
        nth++
    }
    path = `>${CSS.escape(node.localName)}:nth-of-type(${nth})${path}`
  }
  return `:root${path}`
}

export function captureScroll(containers: readonly ScrollContainer[]): ScrollSnapshot {
  const snapshot: ScrollSnapshot = {}
  for (const { id, element } of containers)
    snapshot[id] = { left: element.scrollLeft, top: element.scrollTop }
  return snapshot
}

export interface RestoreScrollOptions {
  /** Aborting it stops a restore that is still settling. */
  signal?: AbortSignal
  /**
   * Keep re-applying positions while content loads, for at most this many milliseconds.
   * It stops earlier on user input, and leaves a container alone once something else scrolls it.
   * `false` applies once.
   */
  settle?: number | false
}

/**
 * Scrolls each container to its position in `snapshot`, or to the top when it has none.
 * With a `hash`, decoded as in a Vue Router route, the target element is scrolled into view instead,
 * and the containers that hold it are left to `scrollIntoView`. A target that is added later is waited
 * for as long as `settle` allows, until something scrolls or takes the focus.
 */
export function restoreScroll(
  containers: readonly ScrollContainer[],
  snapshot: ScrollSnapshot | undefined,
  hash: string,
  options: RestoreScrollOptions = {},
): void {
  restoreTracked(containers, snapshot, hash, options)
}

// A late binding can share a scroller with an already settling selector.
const anchoring = new WeakMap<HTMLElement, { previous: string, count: number }>()

/** Keeps the browser from following content that loads above, until `signal` aborts. */
function stopAnchoring(elements: Iterable<Element>, signal: AbortSignal) {
  for (const element of new Set(elements)) {
    if (!(element instanceof HTMLElement))
      continue
    const state = anchoring.get(element) ?? { previous: element.style.overflowAnchor, count: 0 }
    state.count++
    anchoring.set(element, state)
    element.style.overflowAnchor = 'none'
    signal.addEventListener('abort', () => {
      state.count--
      if (!state.count) {
        anchoring.delete(element)
        element.style.overflowAnchor = state.previous
      }
    })
  }
}

export interface Moves {
  /** Only a scroll supersedes the initial position as well as the late jump. */
  readonly moved: boolean
  readonly cancelled: boolean
  cancelJump: () => void
  signal: AbortSignal
  stop: () => void
  /** Stops when an element isn't where it was, before its scroll event tells. */
  check: () => void
  /** Takes the place these elements have now as where they were. */
  accept: (containers: readonly ScrollContainer[]) => void
}

/** Keep tracking scrolls until the initial write, even if focus has cancelled the late jump. */
export function followMoves(signal?: AbortSignal, settle = 3000): Moves {
  const moves = new AbortController()
  let moved = false
  const stop = () => moves.abort()
  let cancelled = false
  const cancelJump = () => {
    cancelled = true
  }
  signal?.addEventListener('abort', stop, { signal: moves.signal })
  abortOnInput(moves)
  // Where each scroller was. One that isn't here was at its start.
  const places = new Map<Element, ScrollPosition>()
  // Clamps and our own writes can queue a scroll event for the next frame.
  const expected = new WeakSet<Element>()
  const record = (element: Element) => {
    const previous = places.get(element) ?? { left: 0, top: 0 }
    if (!reached(element, previous))
      expected.add(element)
    places.set(element, { left: element.scrollLeft, top: element.scrollTop })
  }
  const scrolled = () => [...document.querySelectorAll('*')].filter(element => element.scrollTop || element.scrollLeft)
  for (const element of scrolled())
    places.set(element, { left: element.scrollLeft, top: element.scrollTop })
  // The browser's own adjustment while the page is replaced would look like a scroll
  stopAnchoring(places.keys(), moves.signal)
  const cancelOnScroll = (element: Element) => {
    moved = true
    // A scroll elsewhere also preserves the page offset when late content loads above it.
    const hold = new AbortController()
    stopAnchoring([...places.keys(), element], hold.signal)
    const release = () => hold.abort()
    const timer = setTimeout(release, settle)
    signal?.addEventListener('abort', release, { signal: hold.signal })
    hold.signal.addEventListener('abort', () => clearTimeout(timer))
    stop()
  }
  const compare = (element: Element) => {
    if (moves.signal.aborted)
      return
    if (unmoved(element, places.get(element) ?? { left: 0, top: 0 }))
      record(element)
    else
      cancelOnScroll(element)
  }
  const compareKnown = () => [...places.keys()].filter(element => element.isConnected).forEach(compare)
  const observer = new MutationObserver(compareKnown)
  observer.observe(document, { childList: true, subtree: true })
  moves.signal.addEventListener('abort', () => {
    observer.disconnect()
    places.clear()
  })
  window.addEventListener('click', cancelJump, { capture: true, signal: moves.signal })
  window.addEventListener('focusout', cancelJump, { capture: true, signal: moves.signal })
  window.addEventListener('focusin', cancelJump, { capture: true, signal: moves.signal })
  window.addEventListener('scroll', ({ target }) => {
    const element = target === document ? document.scrollingElement : target
    if (element instanceof Element) {
      compare(element)
      // A round trip within one frame reports only the final position.
      const queued = pendingJumps.get(element)
      pendingJumps.delete(element)
      if (!moved && !expected.delete(element) && !(queued && reached(element, queued)))
        cancelOnScroll(element)
    }
  }, { capture: true, passive: true, signal: moves.signal })
  return {
    cancelJump,
    get cancelled() { return cancelled },
    get moved() { return moved },
    signal: moves.signal,
    stop,
    check() {
      compareKnown()
      scrolled().forEach(compare)
    },
    accept(containers) {
      if (moves.signal.aborted)
        return
      containers.forEach(({ element }) => record(element))
    },
  }
}

/** Scrolls to a section once it is added to the page, unless something moved before. */
export function awaitSection(id: string, settle: number, moves: Moves) {
  if (moves.signal.aborted)
    return
  let frame: number | undefined
  const observer = new MutationObserver((records) => {
    const target = document.getElementById(id)
    // An element that was there and gets the id later isn't the section arriving
    if (moves.cancelled || !target || !records.some(({ addedNodes }) => [...addedNodes].some(node => node.contains(target))))
      return
    // A callback already queued for this frame can scroll away and back.
    // Give its scroll event a chance to arrive before committing the jump.
    if (frame !== undefined)
      cancelAnimationFrame(frame)
    const commit = () => {
      frame = undefined
      if (moves.cancelled || document.getElementById(id) !== target)
        return
      moves.check()
      if (!moves.signal.aborted)
        jumpToSection(target)
      moves.stop()
    }
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(commit)
    })
  })
  observer.observe(document.body, { childList: true, subtree: true })
  const timer = setTimeout(moves.stop, settle)
  moves.signal.addEventListener('abort', () => {
    observer.disconnect()
    if (frame !== undefined)
      cancelAnimationFrame(frame)
    clearTimeout(timer)
  })
}

export type PreservePending = (captured: ScrollSnapshot, bindings: readonly ScrollContainer[]) => void

/**
 * Whether the most recent write is still ours when a saved path moves.
 * With `until`, input ends the restore but not its claim on a position: that lasts until the reader
 * scrolls, the time to settle has passed or `until` aborts.
 * @internal
 */
export function restoreTracked(
  containers: readonly ScrollContainer[],
  snapshot: ScrollSnapshot | undefined,
  hash: string,
  { signal, settle = 3000, until, moves, observing }: RestoreScrollOptions & { until?: AbortSignal, moves?: Moves, observing?: boolean },
  onPending?: (preserve: PreservePending | undefined) => void,
): () => boolean {
  const target = hash && !observing ? document.getElementById(hash.slice(1)) : null
  moves?.check()
  if (moves?.moved && !target)
    return () => false
  // Record positions before our own reset, including when called without a router.
  const waiting = hash && !target && !snapshot && settle !== false && !signal?.aborted
    ? moves ?? followMoves(signal, settle)
    : undefined
  const targets = containers
    .filter(({ element }) => !target || !element.contains(target))
    .map(({ id, element }) => {
      const position = snapshot?.[id] ?? { left: 0, top: 0 }
      jump(element, position)
      return {
        id,
        element,
        position,
        applied: { left: element.scrollLeft, top: element.scrollTop },
        height: element.scrollHeight,
        width: element.scrollWidth,
        shortened: false,
        released: false,
      }
    })
  // scroll-margin-top on the target sets the offset
  if (target)
    jumpToSection(target)
  // Nothing moves a container off its start, so only the others need to settle
  const settling = targets.filter(({ position }) => position.top !== 0 || position.left !== 0)
  const layoutClamp = ({ element, position, shortened, applied, height, width }: typeof targets[number]) => {
    const resized = element.scrollHeight !== height || element.scrollWidth !== width
    // A clamp on one axis must not overwrite an app scroll on the other.
    const canRetry = (offset: number, desired: number, previous: number, limit: number) =>
      Math.abs(offset - desired) < 1
      || (resized && Math.abs(offset - previous) < 1)
      || (shortened && short(offset, previous))
      || (short(offset, desired) && Math.abs(offset) >= limit - 1)
    const vertical = canRetry(element.scrollTop, position.top, applied.top, element.scrollHeight - element.clientHeight)
    const horizontal = canRetry(element.scrollLeft, position.left, applied.left, element.scrollWidth - element.clientWidth)
    return vertical && horizontal
  }
  let active = false
  // After input, compare with the last write, not the desired position the reader may now scroll to.
  const owns = (item: typeof targets[number]) =>
    !item.released && (reached(item.element, item.applied) || (active ? layoutClamp(item) : until && !until.aborted && unmoved(item.element, item.applied)))
  // A saved position wins over a section that isn't there yet
  if (waiting && settle !== false) {
    waiting.accept(containers)
    if (!observing)
      awaitSection(hash.slice(1), settle, waiting)
  }
  else
    moves?.stop()
  if (settle === false || signal?.aborted || !settling.length)
    return () => targets.every(owns)

  const restore = new AbortController()
  signal?.addEventListener('abort', () => restore.abort(), { signal: restore.signal })
  active = true
  restore.signal.addEventListener('abort', () => active = false)
  abortOnInput(restore)
  const over = new AbortController()
  const end = () => {
    restore.abort()
    over.abort()
  }
  const timer = setTimeout(end, settle)
  over.signal.addEventListener('abort', () => {
    clearTimeout(timer)
    onPending?.(undefined)
  })
  ;(until ?? restore.signal).addEventListener('abort', end, { signal: over.signal })
  const release = (item: typeof targets[number]) => {
    item.released = true
    if (settling.every(({ released }) => released))
      end()
  }
  // Content that loads above a restored position can move it without changing the height. The
  // browser's scroll anchoring would follow that content, so it stays off while the restore settles.
  stopAnchoring(settling.map(({ element }) => element), restore.signal)

  let pending: number | undefined
  const check = () => {
    pending = undefined
    for (const item of settling) {
      const { element, position } = item
      const wasClamped = layoutClamp(item)
      item.height = element.scrollHeight
      item.width = element.scrollWidth
      item.shortened = false
      if (item.released || reached(element, position))
        continue
      // Growth can make a clamped position reachable. Content that is swapped for a shorter loading
      // state and back between two checks leaves the position clamped toward the start without a
      // clamp to see, and only a removal or an attribute or text change can shorten content. The
      // browser doesn't tell that from an app scroll in the same frame; one that follows user input
      // has already ended the restore. Any other move away from the last applied position belongs to
      // the app or the user.
      if (wasClamped) {
        jump(element, position)
        item.applied = { left: element.scrollLeft, top: element.scrollTop }
      }
      else {
        release(item)
      }
    }
  }
  const schedule = () => pending ??= requestAnimationFrame(check)

  // A position that held only moves when the layout changes, so the check waits for one: a DOM
  // change inside a container, a resize of a container or of its children, a scroll, or a viewport
  // resize. Observing only the children keeps the browser's per-frame resize checks small on large
  // pages; content that grows inside them resizes them too.
  const resizes = new ResizeObserver(schedule)
  const processRecords = (records: MutationRecord[]) => {
    for (const { type, target: parent, addedNodes, removedNodes } of records) {
      for (const item of settling) {
        if (!item.element.contains(parent))
          continue
        if (type !== 'childList' || removedNodes.length)
          item.shortened = true
        if (item.element === parent) {
          for (const node of addedNodes) {
            if (node instanceof Element)
              resizes.observe(node)
          }
        }
      }
    }
    schedule()
  }
  const mutations = new MutationObserver(processRecords)
  const flush = () => {
    const records = mutations.takeRecords()
    if (records.length)
      processRecords(records)
  }
  for (const item of settling) {
    const { element } = item
    resizes.observe(element)
    for (const child of element.children)
      resizes.observe(child)
    mutations.observe(element, { attributes: true, characterData: true, childList: true, subtree: true })
    // the document's scroller fires its scroll events on window
    const scroller = element === document.scrollingElement ? window : element
    scroller.addEventListener('scroll', () => {
      if (active)
        schedule()
      else if (!owns(item))
        release(item)
      else
        item.applied = { left: element.scrollLeft, top: element.scrollTop }
    }, { passive: true, signal: over.signal })
  }
  window.addEventListener('resize', schedule, { passive: true, signal: restore.signal })
  restore.signal.addEventListener('abort', () => {
    if (pending !== undefined)
      cancelAnimationFrame(pending)
    resizes.disconnect()
    mutations.disconnect()
  })
  schedule()
  onPending?.((captured, bindings) => {
    flush()
    for (const item of settling) {
      const current = bindings.find(({ id }) => id === item.id)
      if ((!current || current.element === item.element) && owns(item))
        captured[item.id] = item.position
    }
  })
  return () => {
    flush()
    return targets.every(owns)
  }
}

/** Aborts `controller` on the first wheel, touch, pointer or key input. */
export function abortOnInput(controller: AbortController): void {
  for (const type of USER_INPUT)
    window.addEventListener(type, () => controller.abort(), { capture: true, passive: true, signal: controller.signal })
}

export interface ScrollStore {
  get: (key: string | number) => ScrollSnapshot | undefined
  set: (key: string | number, snapshot: ScrollSnapshot) => void
  /** Writes the store to `sessionStorage`, so a reload in the same tab finds it. */
  persist: () => void
}

/** Snapshots by key, in memory, oldest first, keeping at most `limit`. */
export function createScrollStore(storageKey: string, limit = 100): ScrollStore & { delete: (key: string | number) => boolean } {
  let snapshots: Map<string | number, ScrollSnapshot>
  try {
    // anything that isn't a list of [key, snapshot] pairs throws here
    snapshots = new Map(JSON.parse(sessionStorage.getItem(storageKey)!))
  }
  catch {
    snapshots = new Map()
  }
  return {
    get: key => snapshots.get(key),
    delete: key => snapshots.delete(key),
    set(key, snapshot) {
      snapshots.delete(key)
      snapshots.set(key, snapshot)
      if (snapshots.size > limit)
        snapshots.delete(snapshots.keys().next().value!)
    },
    persist() {
      try {
        sessionStorage.setItem(storageKey, JSON.stringify([...snapshots]))
      }
      catch {
        // storage is full or disabled; positions still work until the tab reloads
      }
    },
  }
}

// A navigation can start between our write and its scroll event in the next frame.
const pendingJumps = new WeakMap<Element, ScrollPosition>()

/** Scrolls at once, also where CSS sets `scroll-behavior: smooth`. */
export function jump(element: Element, position: ScrollPosition) {
  const before = { left: element.scrollLeft, top: element.scrollTop }
  element.scrollTo({ ...position, behavior: 'instant' })
  rememberJump(element, before)
}

function jumpToSection(target: Element) {
  const ancestors = new Map<Element, ScrollPosition>()
  for (let el = target.parentElement; el; el = el.parentElement)
    ancestors.set(el, { left: el.scrollLeft, top: el.scrollTop })
  target.scrollIntoView({ block: 'start' })
  for (const [element, before] of ancestors)
    rememberJump(element, before)
}

function rememberJump(element: Element, before: ScrollPosition) {
  if (!reached(element, before)) {
    const applied = { left: element.scrollLeft, top: element.scrollTop }
    pendingJumps.set(element, applied)
    globalThis.requestAnimationFrame?.(() => {
      if (pendingJumps.get(element) === applied)
        pendingJumps.delete(element)
    })
  }
}

function reached(element: Element, { left, top }: ScrollPosition) {
  return Math.abs(element.scrollTop - top) < 1 && Math.abs(element.scrollLeft - left) < 1
}

/** Closer to the start than `position`. Right-to-left and reversed scrollers count down from 0. */
function short(offset: number, position: number) {
  return Math.abs(offset) <= Math.abs(position) - 1
}

/** Still at `position`, or forced toward the start by a smaller scroll range. */
function unmoved(element: Element, { left, top }: ScrollPosition) {
  const kept = (offset: number, previous: number, limit: number) =>
    Math.abs(offset - previous) < 1 || (short(offset, previous) && Math.abs(offset) >= limit - 1)
  return kept(element.scrollTop, top, element.scrollHeight - element.clientHeight)
    && kept(element.scrollLeft, left, element.scrollWidth - element.clientWidth)
}
