import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findContainers, restoreScroll } from '../src/runtime/core.ts'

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
