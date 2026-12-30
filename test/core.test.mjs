import assert from 'node:assert/strict'
import { test } from 'node:test'
import { captureScroll, CONTAINER_ATTRIBUTE, createScrollStore, findContainers, followMoves, jump, restoreScroll, WINDOW } from '../src/runtime/core.ts'

test('restoreScroll keeps settling when a horizontal container grows in scrollWidth while scrollHeight stays constant', () => {
  const frames = new Map()
  let nextFrameId = 1
  const resizeCallbacks = []

  class FakeHTMLElement {
    scrollLeft = 0
    scrollTop = 0
    scrollWidth = 600
    clientWidth = 400
    scrollHeight = 500
    clientHeight = 500
    style = { overflowAnchor: '' }
    children = []

    contains() {
      return false
    }

    scrollTo({ left = this.scrollLeft, top = this.scrollTop }) {
      const maxLeft = Math.max(0, this.scrollWidth - this.clientWidth)
      const maxTop = Math.max(0, this.scrollHeight - this.clientHeight)
      this.scrollLeft = Math.min(Math.max(0, left), maxLeft)
      this.scrollTop = Math.min(Math.max(0, top), maxTop)
    }

    addEventListener() {}
    removeEventListener() {}
  }

  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    HTMLElement: globalThis.HTMLElement,
    Element: globalThis.Element,
    ResizeObserver: globalThis.ResizeObserver,
    MutationObserver: globalThis.MutationObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  }

  try {
    globalThis.HTMLElement = FakeHTMLElement
    globalThis.Element = FakeHTMLElement
    globalThis.document = {
      scrollingElement: null,
      getElementById: () => null,
    }
    globalThis.window = {
      addEventListener() {},
      removeEventListener() {},
    }
    globalThis.ResizeObserver = class {
      constructor(cb) {
        resizeCallbacks.push(cb)
      }

      observe() {}
      disconnect() {}
    }
    globalThis.MutationObserver = class {
      observe() {}
      disconnect() {}
    }
    globalThis.requestAnimationFrame = (cb) => {
      const id = nextFrameId++
      frames.set(id, cb)
      return id
    }
    globalThis.cancelAnimationFrame = (id) => {
      frames.delete(id)
    }

    const flushFrame = () => {
      const batch = [...frames.entries()]
      frames.clear()
      for (const [, cb] of batch)
        cb(0)
    }

    const controller = new AbortController()
    const el = new FakeHTMLElement()
    restoreScroll([{ id: 'board', element: el }], { board: { left: 800, top: 0 } }, '', {
      signal: controller.signal,
      settle: 3000,
    })

    // Initial scrollTo is clamped to 200 while scrollWidth is 600 (clientWidth 400).
    assert.equal(el.scrollLeft, 200)
    flushFrame()
    assert.equal(el.scrollLeft, 200)

    // Async columns arrive: scrollWidth grows to 1500 while scrollHeight stays 500.
    el.scrollWidth = 1500
    for (const cb of resizeCallbacks)
      cb()
    flushFrame()

    assert.equal(el.scrollLeft, 800)
    controller.abort()
    assert.equal(el.style.overflowAnchor, '')
  }
  finally {
    Object.assign(globalThis, prev)
  }
})

test('aborting restoreScroll leaves no timer, listener or observer behind', () => {
  const timers = new Set()
  const listeners = []
  let observers = 0
  class FakeObserver {
    observe() { observers++ }
    disconnect() { observers = 0 }
  }
  class FakeElement {
    scrollLeft = 0
    scrollTop = 0
    scrollWidth = 400
    clientWidth = 400
    scrollHeight = 900
    clientHeight = 500
    style = { overflowAnchor: '' }
    children = []

    scrollTo({ top }) {
      this.scrollTop = Math.min(top, this.scrollHeight - this.clientHeight)
    }

    addEventListener(_type, _listener, { signal }) {
      listeners.push(signal)
    }
  }
  const fakes = {
    document: { scrollingElement: null, getElementById: () => null },
    window: { addEventListener: (_type, _listener, { signal }) => listeners.push(signal) },
    HTMLElement: FakeElement,
    ResizeObserver: FakeObserver,
    MutationObserver: FakeObserver,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setTimeout: () => {
      const timer = {}
      timers.add(timer)
      return timer
    },
    clearTimeout: timer => timers.delete(timer),
  }
  const previous = Object.fromEntries(Object.keys(fakes).map(name => [name, globalThis[name]]))

  try {
    Object.assign(globalThis, fakes)
    const controller = new AbortController()
    restoreScroll([{ id: 'list', element: new FakeElement() }], { list: { left: 0, top: 800 } }, '', { signal: controller.signal })
    assert.equal(timers.size, 1)
    assert.ok(listeners.some(signal => !signal.aborted))
    assert.ok(observers > 0)

    controller.abort()
    assert.equal(timers.size, 0)
    assert.ok(listeners.every(signal => signal.aborted))
    assert.equal(observers, 0)
  }
  finally {
    Object.assign(globalThis, previous)
  }
})

test('findContainers works without a global process and still warns in dev when a selector matches multiple elements', () => {
  const first = { id: 'first' }
  const second = { id: 'second' }
  const prevDocument = globalThis.document
  const prevProcessDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'process')
  const prevWarn = console.warn
  const warnings = []

  try {
    globalThis.document = {
      scrollingElement: null,
      querySelector: selector => selector === '[data-slot="body"]' ? first : null,
      querySelectorAll: selector => selector === '[data-slot="body"]' ? [first, second] : [],
    }
    console.warn = message => warnings.push(message)

    // Browser ESM without Node's process global must not throw ReferenceError.
    delete globalThis.process
    assert.deepEqual(findContainers(['[data-slot="body"]']), [{ id: '[data-slot="body"]', element: first }])
    assert.equal(warnings.length, 0)

    globalThis.process = {}
    findContainers(['[data-slot="body"]'])
    assert.equal(warnings.length, 0)

    globalThis.process.env = { NODE_ENV: 'development' }
    assert.deepEqual(findContainers(['[data-slot="body"]']), [{ id: '[data-slot="body"]', element: first }])
    findContainers(['[data-slot="body"]'])
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /matches 2 elements/)
  }
  finally {
    globalThis.document = prevDocument
    console.warn = prevWarn
    delete globalThis.process
    if (prevProcessDescriptor)
      Object.defineProperty(globalThis, 'process', prevProcessDescriptor)
  }
})

function withGlobals(globals, run) {
  const previous = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  Object.assign(globalThis, globals)
  try {
    return run()
  }
  finally {
    for (const [key, descriptor] of Object.entries(previous)) {
      delete globalThis[key]
      if (descriptor)
        Object.defineProperty(globalThis, key, descriptor)
    }
  }
}

function fakeStorage(initial = {}) {
  const items = new Map(Object.entries(initial))
  return {
    items,
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, String(value)),
  }
}

function fakeContainer(target) {
  return {
    scrollLeft: 0,
    scrollTop: 0,
    scrollHeight: 2000,
    scrollWidth: 2000,
    contains: node => node === target,
    scrollTo({ left, top }) {
      this.scrollLeft = left
      this.scrollTop = top
    },
  }
}

test('createScrollStore keeps the newest entries and counts a rewrite as new', () => {
  withGlobals({ sessionStorage: fakeStorage() }, () => {
    const store = createScrollStore('positions', 2)
    const at = top => ({ window: { left: 0, top } })
    store.set('entry:0', at(10))
    store.set('entry:1', at(20))
    store.set('entry:0', at(30))
    store.set('entry:2', at(40))

    assert.equal(store.get('entry:1'), undefined)
    assert.deepEqual(store.get('entry:0'), at(30))
    assert.deepEqual(store.get('entry:2'), at(40))
  })
})

test('createScrollStore reads back what persist wrote, under its own storage key', () => {
  const sessionStorage = fakeStorage()
  withGlobals({ sessionStorage }, () => {
    const snapshot = { 'window': { left: 0, top: 640 }, '#list': { left: 12, top: 0 } }
    const store = createScrollStore('positions')
    store.set('key:overview', snapshot)
    store.set(3, { window: { left: 0, top: 5 } })
    assert.equal(sessionStorage.items.size, 0)
    store.persist()

    assert.deepEqual([...sessionStorage.items.keys()], ['positions'])
    const reloaded = createScrollStore('positions')
    assert.deepEqual(reloaded.get('key:overview'), snapshot)
    assert.deepEqual(reloaded.get(3), { window: { left: 0, top: 5 } })
    assert.equal(createScrollStore('other').get('key:overview'), undefined)
  })
})

test('createScrollStore starts empty and keeps working when storage is unreadable or full', () => {
  for (const stored of ['not json', '{"entry:0":{}}', '42']) {
    withGlobals({ sessionStorage: fakeStorage({ positions: stored }) }, () => {
      const store = createScrollStore('positions')
      assert.equal(store.get('entry:0'), undefined)
      store.set('entry:0', { window: { left: 0, top: 1 } })
      assert.deepEqual(store.get('entry:0'), { window: { left: 0, top: 1 } })
    })
  }

  const blocked = {
    getItem() {
      throw new Error('SecurityError')
    },
    setItem() {
      throw new Error('QuotaExceededError')
    },
  }
  withGlobals({ sessionStorage: blocked }, () => {
    const store = createScrollStore('positions')
    store.set('entry:0', { window: { left: 0, top: 1 } })
    assert.doesNotThrow(() => store.persist())
    assert.deepEqual(store.get('entry:0'), { window: { left: 0, top: 1 } })
  })
})

test('findContainers lists configured selectors first, then elements with the attribute, and captureScroll reads each', () => {
  const page = { scrollLeft: 0, scrollTop: 300 }
  const sidebar = { scrollLeft: 4, scrollTop: 120 }
  const tagged = { scrollLeft: 0, scrollTop: 55, getAttribute: name => name === CONTAINER_ATTRIBUTE ? 'results' : null }
  const document = {
    scrollingElement: page,
    querySelector: selector => selector === '#sidebar' ? sidebar : null,
    querySelectorAll: selector => selector === `[${CONTAINER_ATTRIBUTE}]` ? [tagged] : [],
  }
  withGlobals({ document }, () => {
    const containers = findContainers(['#sidebar', '#missing', WINDOW])
    assert.deepEqual(containers, [
      { id: '#sidebar', element: sidebar },
      { id: WINDOW, element: page },
      { id: 'results', element: tagged },
    ])
    assert.deepEqual(captureScroll(containers), {
      '#sidebar': { left: 4, top: 120 },
      'window': { left: 0, top: 300 },
      'results': { left: 0, top: 55 },
    })
  })
})

test('restoreScroll applies saved positions once, sends the rest to the top and leaves a hash target to scrollIntoView', () => {
  const scrolledIntoView = []
  const target = { scrollIntoView: options => scrolledIntoView.push(options) }
  const holder = Object.assign(fakeContainer(target), { scrollTop: 900 })
  const saved = fakeContainer()
  const unsaved = Object.assign(fakeContainer(), { scrollLeft: 30, scrollTop: 700 })
  const containers = [
    { id: 'window', element: holder },
    { id: '#saved', element: saved },
    { id: '#unsaved', element: unsaved },
  ]
  const snapshot = { 'window': { left: 0, top: 50 }, '#saved': { left: 8, top: 400 } }
  const document = { getElementById: id => id === 'section-2' ? target : null }

  // No timer, observer or listener exists here: a restore that only applies once must not need one.
  withGlobals({ document }, () => {
    restoreScroll(containers, snapshot, '#section-2', { settle: false })
    assert.deepEqual(scrolledIntoView, [{ block: 'start' }])
    assert.equal(holder.scrollTop, 900)
    assert.deepEqual([saved.scrollLeft, saved.scrollTop], [8, 400])
    assert.deepEqual([unsaved.scrollLeft, unsaved.scrollTop], [0, 0])

    restoreScroll(containers, snapshot, '', { signal: AbortSignal.abort() })
    assert.equal(holder.scrollTop, 50)

    restoreScroll(containers, undefined, '')
    assert.deepEqual([holder.scrollTop, saved.scrollLeft, saved.scrollTop], [0, 0, 0])
  })
})

test('a queued reset from the previous page does not cancel a shared position', () => {
  class Scroller extends EventTarget {
    style = { overflowAnchor: '' }
    scrollTop = 900
    scrollLeft = 0

    scrollTo({ top }) {
      this.scrollTop = top
    }
  }
  const root = new Scroller()
  const fakes = {
    Element: Scroller,
    HTMLElement: Scroller,
    window: root,
    document: { querySelectorAll: () => [root] },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: () => 1,
  }
  withGlobals(fakes, () => {
    jump(root, { top: 0, left: 0 })
    const visit = new AbortController()
    const moves = followMoves(visit.signal)
    moves.accept([{ id: 'list', element: root }])
    root.dispatchEvent(new Event('focusout'))
    assert.equal(moves.cancelled, true)
    assert.equal(moves.signal.aborted, false)
    root.dispatchEvent(new Event('scroll'))
    assert.equal(moves.moved, false)
    // An additional round trip to zero still cancels the jump.
    root.dispatchEvent(new Event('scroll'))
    assert.equal(moves.moved, true)

    visit.abort()
    const section = { parentElement: root, scrollIntoView: () => root.scrollTop = 500 }
    globalThis.document.getElementById = () => section
    restoreScroll([], undefined, '#section')
    const next = followMoves()
    root.dispatchEvent(new Event('scroll'))
    assert.equal(next.moved, false)
    next.stop()
  })
})

test('a same-frame nav scroll keeps the page anchored at its offset until navigation', () => {
  class Scroller extends EventTarget {
    style = { overflowAnchor: 'auto' }
    scrollTop = 0
    scrollLeft = 0
  }
  const nav = new Scroller()
  const page = new Scroller()
  page.scrollTop = 300
  withGlobals({
    Element: Scroller,
    HTMLElement: Scroller,
    window: nav,
    document: { querySelectorAll: () => [nav, page] },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
  }, () => {
    const visit = new AbortController()
    const moves = followMoves(visit.signal)
    nav.scrollTop = 40
    nav.scrollTop = 0
    nav.dispatchEvent(new Event('scroll'))
    assert.equal(moves.moved, true)
    assert.equal(page.style.overflowAnchor, 'none')
    visit.abort()
    assert.equal(page.style.overflowAnchor, 'auto')
  })
})
