import type { Page } from '@playwright/test'
import type { App } from 'vue'
import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

const root = '[data-scroll-root]'
const title = '[data-testid="title"]:visible'

interface ScrollSample {
  ms: number
  event: string
  path: string
  title: string | null
  top: number | undefined
  height: number | undefined
  inner: number | undefined
  window: number
  rows: string | null | undefined
}

declare global {
  interface Window {
    scenarioScrollTrace: ScrollSample[]
    scenarioTraceFrame: FrameRequestCallback
    scenarioFrames: number
    /** Timers, scroll listeners and observers that a restore still holds. */
    scenarioHeld: () => number[]
    scenarioSameDocument?: boolean
  }
}

async function expectTop(page: Page, expected: number, soft = false) {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await expect.configure({ soft }).poll(async () => Math.abs(await page.locator(root).evaluate(el => el.scrollTop) - expected), {
    message: `container should settle within 1 px of ${expected}`,
  }).toBeLessThanOrEqual(1)
}

async function scrollTo(page: Page, top: number) {
  await page.locator(root).evaluate((el, value) => el.scrollTop = value, top)
  await expectTop(page, top)
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
}

async function open(page: Page, path: string, text: string) {
  await page.goto(path)
  await expect(page.locator(title)).toHaveText(text)
  // The Nuxt playground renders on the server: a click before it hydrates loads a new document
  await page.waitForFunction(() => !document.querySelector('#__nuxt') || window.useNuxtApp?.().isHydrating === false)
}

async function navigate(page: Page, name: string, text: string) {
  await page.getByTestId(`nav-${name}`).click()
  await expect(page.locator(title)).toHaveText(text)
}

async function push(page: Page, path: string) {
  await page.evaluate(async (path) => {
    const root: Element & { __vue_app__?: App } = document.querySelector('#app, #__nuxt')!
    await root.__vue_app__!.config.globalProperties.$router.push(path)
  }, path)
}

async function goBackTo(page: Page, text: string) {
  await page.goBack()
  await expect(page.locator(title)).toHaveText(text)
}

async function goForwardTo(page: Page, text: string) {
  await page.goForward()
  await expect(page.locator(title)).toHaveText(text)
}

async function lateContentArrived(page: Page) {
  await expect(page.getByTestId('late-count')).toHaveText('120')
  await page.waitForTimeout(200)
}

// Counts the page's animation frame requests, leaving out the scroll timeline's own
async function countFrames(page: Page) {
  await page.addInitScript(() => {
    window.scenarioFrames = 0
    const request = window.requestAnimationFrame.bind(window)
    window.requestAnimationFrame = (callback) => {
      if (callback !== window.scenarioTraceFrame)
        window.scenarioFrames++
      return request(callback)
    }
  })
}

async function leaveLong(page: Page) {
  await open(page, '/long', 'Long')
  await scrollTo(page, 1200)
  await navigate(page, 'other', 'Other')
}

async function restoreLong(page: Page) {
  await leaveLong(page)
  await goBackTo(page, 'Long')
  await expectTop(page, 1200)
}

// The rows are a descendant of the page, not a child of the container
async function setRowsShown(page: Page, shown: boolean) {
  await page.locator('[data-scroll-root] .rows').evaluate((el, value) => (el as HTMLElement).style.display = value ? '' : 'none', shown)
}

async function beginLateRestore(page: Page) {
  await open(page, '/late', 'Late')
  await lateContentArrived(page)
  await scrollTo(page, 3500)
  await navigate(page, 'other', 'Other')
  // Nuxt can show the title a frame before it resets the shared scroller.
  await expectTop(page, 0)
  await goBackTo(page, 'Late')
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.scenarioScrollTrace = []
    let last = ''
    function sample(event: string) {
      const scroller = document.querySelector('[data-scroll-root]')
      const heading = [...document.querySelectorAll('[data-testid="title"]')].find(el => el.getClientRects().length)
      const snapshot = {
        event,
        path: location.pathname + location.search + location.hash,
        title: heading?.textContent?.trim() ?? null,
        top: scroller?.scrollTop,
        height: scroller?.scrollHeight,
        inner: document.querySelector('[data-testid="inner"]')?.scrollTop,
        window: window.scrollY,
        rows: document.querySelector('[data-testid="late-count"]')?.textContent?.trim(),
      }
      const key = JSON.stringify(snapshot)
      if (key !== last) {
        window.scenarioScrollTrace.push({ ms: Math.round(performance.now()), ...snapshot })
        last = key
      }
    }
    for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown', 'popstate', 'pagehide', 'pageshow'])
      window.addEventListener(event, () => sample(event), { capture: true })
    function tick() {
      sample('frame')
      requestAnimationFrame(tick)
    }
    window.scenarioTraceFrame = tick
    requestAnimationFrame(tick)
  })
})

// A failing test gets the scroll timeline of its page attached
test.afterEach(async ({ page }, info) => {
  if (info.status !== info.expectedStatus && !page.isClosed()) {
    await info.attach('scroll-timeline', {
      body: JSON.stringify(await page.evaluate(() => ({ trace: window.scenarioScrollTrace, history: history.state })), null, 2),
      contentType: 'application/json',
    })
  }
})

test('1. push starts at the top', async ({ page }) => {
  await leaveLong(page)
  await expectTop(page, 0)
})

test('1. a link to a page visited before starts at the top', async ({ page }) => {
  await leaveLong(page)
  await navigate(page, 'long', 'Long')
  await expectTop(page, 0)
})

test('2. back restores', async ({ page }) => {
  await restoreLong(page)
})

test('2. back restores at once with smooth scrolling in the CSS', async ({ page }) => {
  await open(page, '/long', 'Long')
  await page.addStyleTag({ content: '[data-scroll-root] { scroll-behavior: smooth; }' })
  await page.locator(root).evaluate(el => el.scrollTo({ top: 3000, behavior: 'instant' }))
  await expectTop(page, 3000)
  await navigate(page, 'other', 'Other')
  await expectTop(page, 0)
  await page.evaluate(() => window.scenarioScrollTrace = [])
  await goBackTo(page, 'Long')
  await expectTop(page, 3000)
  const between = await page.evaluate(() => window.scenarioScrollTrace.filter(({ title, top }) => title === 'Long' && top && top < 2999))
  expect(between).toEqual([])
})

test('3. forward restores', async ({ page }) => {
  await leaveLong(page)
  await expectTop(page, 0)
  await scrollTo(page, 700)
  await goBackTo(page, 'Long')
  await expectTop(page, 1200)
  await goForwardTo(page, 'Other')
  await expectTop(page, 700)
})

test('4. late content restores after both growth stages', async ({ page }) => {
  await beginLateRestore(page)
  await lateContentArrived(page)
  await expectTop(page, 3500)
})

test('4. late content restores in a reversed scroller', async ({ page }) => {
  await open(page, '/late', 'Late')
  await page.addStyleTag({ content: `
    [data-scroll-root] { display: flex; flex-direction: column-reverse; }
    .rows:has(.row:nth-child(120)) { width: 200%; }
  ` })
  await lateContentArrived(page)
  await scrollTo(page, -3500)
  await page.locator(root).evaluate(el => el.scrollLeft = 1)
  expect(await page.locator(root).evaluate(el => el.scrollLeft)).toBe(1)
  await navigate(page, 'other', 'Other')
  await goBackTo(page, 'Late')
  await lateContentArrived(page)
  await expectTop(page, -3500)
  expect(await page.locator(root).evaluate(el => el.scrollLeft)).toBe(1)

  // A same-frame loading state clamps both axes, including the one-pixel offset.
  await page.locator(root).evaluate((el) => {
    const rows = el.querySelector<HTMLElement>('.rows')!
    rows.style.display = 'none'
    void el.scrollTop
    rows.style.display = ''
  })
  await expectTop(page, -3500)
  expect(await page.locator(root).evaluate(el => el.scrollLeft)).toBe(1)
})

test('4. content that moves the saved position without changing the height restores', async ({ page }) => {
  await open(page, '/shift', 'Shift')
  await expect(page.getByTestId('shift-shown')).toBeAttached()
  await scrollTo(page, 1500)
  await navigate(page, 'other', 'Other')
  await goBackTo(page, 'Shift')
  await expect(page.getByTestId('shift-shown')).toBeAttached()
  await page.waitForTimeout(300)
  await expectTop(page, 1500)
})

test('4. a page that shrinks while it reloads restores once it grows back', async ({ page }) => {
  await open(page, '/shrink', 'Shrink')
  await expect(page.getByTestId('shrink-done')).toBeAttached()
  const bottom = await page.locator(root).evaluate(el => el.scrollHeight - el.clientHeight)
  await scrollTo(page, bottom)
  await navigate(page, 'other', 'Other')
  await goBackTo(page, 'Shrink')
  await expect(page.getByTestId('shrink-done')).toBeAttached()
  await expectTop(page, bottom)
})

test('4. a restore that holds its position does no work until the layout changes', async ({ page }) => {
  await countFrames(page)
  await restoreLong(page)
  const frames = await page.evaluate(() => window.scenarioFrames)
  await page.waitForTimeout(500)
  expect(await page.evaluate(() => window.scenarioFrames)).toBe(frames)
  await setRowsShown(page, false)
  await expectTop(page, 0)
  await setRowsShown(page, true)
  await expectTop(page, 1200)
})

test('4. a layout change after the settle time is left alone', async ({ page }) => {
  await restoreLong(page)
  // the playgrounds keep the default settle time of 3 s
  await page.waitForTimeout(3200)
  await setRowsShown(page, false)
  await expectTop(page, 0)
  await setRowsShown(page, true)
  await page.waitForTimeout(300)
  await expectTop(page, 0)
})

for (const growth of [true, false]) {
  test(`4. content swapped for a shorter state and back between two frames restores${growth ? ' as it grows' : ''}`, async ({ page }) => {
    await restoreLong(page)
    // A section swaps in a loading state and back in one task. Reading the layout in between clamps
    // the position, as a grid that measures itself does, and no frame shows the shorter page.
    await page.locator(root).evaluate((el, grow) => {
      const rows = el.querySelector<HTMLElement>('.rows')!
      rows.style.display = 'none'
      void el.scrollTop
      rows.style.display = ''
      if (grow)
        rows.insertAdjacentHTML('afterend', '<div style="height: 400px"></div>')
    }, growth)
    await expectTop(page, 1200)
  })
}

test('5. async page restores after Suspense renders', async ({ page }) => {
  await open(page, '/async', 'Async')
  await scrollTo(page, 1700)
  await navigate(page, 'other', 'Other')
  await goBackTo(page, 'Async')
  await expectTop(page, 1700)
})

test('5. the page being left stays put until an async page renders', async ({ page }, info) => {
  test.skip(!info.project.name.includes('-zero'), 'With named containers, `ready` decides when the page is on screen.')
  await open(page, '/async', 'Async')
  await scrollTo(page, 800)
  await navigate(page, 'other', 'Other')
  await expectTop(page, 0)
  await goBackTo(page, 'Async')
  await expectTop(page, 800)
  const moved = await page.evaluate(() => window.scenarioScrollTrace.filter(({ path, title, top }) => path === '/async' && title === 'Other' && top))
  expect(moved).toEqual([])
})

for (const [name, path, text, link] of [
  ['the same component', '/keyed/1', 'Async', '/keyed/2'],
  ['a function component', '/functional', 'Functional', 'nav-async'],
] as const) {
  test(`5. ${name} stays put until an async page replaces it`, async ({ page }, info) => {
    test.skip(!info.project.name.startsWith('vue-zero'), 'Named containers restore without waiting for the page.')
    await open(page, path, text)
    await scrollTo(page, 800)
    const tops = await page.evaluate(link => new Promise((resolve) => {
      const heading = document.querySelector('[data-testid="title"]')!
      const seen = new Set<number>()
      const sample = () => {
        if (!heading.isConnected)
          return resolve([...seen])
        seen.add(document.querySelector('[data-scroll-root]')!.scrollTop)
        requestAnimationFrame(sample)
      }
      sample()
      document.querySelector<HTMLElement>(`[data-testid="${link}"]`)!.click()
    }), link)
    expect(tops).toEqual([800])
    await expectTop(page, 0)
  })
}

test('5. Forward to an interrupted async page starts at the top', async ({ page }, info) => {
  test.skip(!info.project.name.startsWith('vue-'), 'Exercise RouterView with automatic containers and a custom ready hook.')
  await open(page, '/long?wait-for-async', 'Long')
  await scrollTo(page, 800)
  // The next push reuses the history position of Other.
  await navigate(page, 'other', 'Other')
  await scrollTo(page, 1200)
  await goBackTo(page, 'Long')
  await expectTop(page, 800)
  await page.getByTestId('nav-async').evaluate((el: HTMLElement) => el.click())
  await page.waitForURL('**/async')
  await page.getByTestId('replace-query').dispatchEvent('click')
  await page.waitForURL('**/async?filter=1')
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await expect(page.locator(title)).toHaveText('Long')
  await expectTop(page, 800)
  if (!info.project.name.includes('-zero')) {
    // The shared layout still belongs to Long while Async is loading.
    await page.keyboard.press('Shift')
    await scrollTo(page, 500)
    await expect(page.locator(title)).toHaveText('Long')
  }
  await goBackTo(page, 'Long')
  await page.waitForURL('**/long?wait-for-async')
  await expectTop(page, 800)
  await goForwardTo(page, 'Async')
  await expectTop(page, 0)
})

test('5. leaving an async page while it hydrates keeps its position', async ({ page }, info) => {
  test.skip(info.project.name.startsWith('vue-'), 'The Vite playground renders nothing before it mounts.')
  // The page awaits 400 ms in setup: stretched, it is still hydrating when the link is clicked
  await page.addInitScript(() => {
    const later = window.setTimeout
    window.setTimeout = ((handler: TimerHandler, ms?: number, ...args: unknown[]) => later(handler, ms === 400 ? 3000 : ms, ...args)) as typeof window.setTimeout
  })
  await page.goto('/async')
  await page.waitForFunction(() => Boolean((document.querySelector('#__nuxt') as Element & { __vue_app__?: unknown }).__vue_app__))
  await scrollTo(page, 1700)
  expect(await page.evaluate(() => window.useNuxtApp?.().isHydrating)).toBe(true)
  const sidebar = page.locator('.layout > nav')
  await page.addStyleTag({ content: '.layout > nav { height: 200px; }' })
  await sidebar.evaluate(el => el.scrollTop = 90)
  await page.getByTestId('nav-other').dispatchEvent('click')
  await expect(page.locator(title)).toHaveText('Other')
  await sidebar.evaluate(el => el.scrollTop = 40)
  await goBackTo(page, 'Async')
  await expectTop(page, 1700)
  expect(await sidebar.evaluate(el => el.scrollTop)).toBe(40)
})

test('6. user input cancels a pending restore', async ({ page }) => {
  for (const input of ['wheel', 'touch', 'pointer', 'key']) {
    await test.step(input, async () => {
      await beginLateRestore(page)
      await expect(page.getByTestId('late-count')).toHaveText('40')
      if (input === 'wheel') {
        await page.locator(root).hover({ position: { x: 200, y: 200 } })
        await page.mouse.wheel(0, 200)
      }
      else if (input === 'touch') {
        await page.locator(root).dispatchEvent('touchstart', { touches: [{ identifier: 1, clientX: 200, clientY: 200 }] })
      }
      else if (input === 'pointer') {
        await page.locator(root).click({ position: { x: 200, y: 200 } })
      }
      else {
        await page.locator(root).evaluate((el) => {
          el.setAttribute('tabindex', '0')
          if (el instanceof HTMLElement)
            el.focus({ preventScroll: true })
        })
        await page.keyboard.press('ArrowDown')
      }
      await page.waitForTimeout(200)
      await scrollTo(page, 650)
      await lateContentArrived(page)
      await expect.configure({ soft: true }).poll(async () => Math.abs(await page.locator(root).evaluate(el => el.scrollTop) - 650), {
        message: `${input} must keep the user's 650 px position after all late rows arrive`,
      }).toBeLessThanOrEqual(1)
    })
  }
})

test('6. cancelling readiness without scrolling keeps the saved position', async ({ page }, info) => {
  test.skip(!info.project.name.startsWith('vue-'), 'Uses the delayed ready hook.')
  await open(page, '/long?slow-ready', 'Long')
  await scrollTo(page, 800)
  await navigate(page, 'other', 'Other')
  await expectTop(page, 0)
  await goBackTo(page, 'Long')
  await page.keyboard.press('Shift')
  await page.waitForTimeout(1100) // Allow the cancelled ready hook to resolve.
  await goForwardTo(page, 'Other')
  await goBackTo(page, 'Long')
  await expectTop(page, 800)
})

test('6. input during settling preserves an untouched clamped container', async ({ page }) => {
  await beginLateRestore(page)
  await expect(page.getByTestId('late-count')).toHaveText('40')
  await page.keyboard.press('Shift')
  await goForwardTo(page, 'Other')
  await goBackTo(page, 'Late')
  await lateContentArrived(page)
  await expectTop(page, 3500)
})

test('6. scrolling an unrelated sidebar preserves a pending named restore', async ({ page }, info) => {
  test.skip(!/^vue-(?:chromium|webkit)$/.test(info.project.name), 'Uses the delayed ready hook for named containers.')
  await open(page, '/long?slow-ready', 'Long')
  await scrollTo(page, 800)
  await navigate(page, 'other', 'Other')
  await expectTop(page, 0)
  await goBackTo(page, 'Long')
  await page.keyboard.press('Shift')
  await page.evaluate(() => new Promise<void>((resolve) => {
    const sidebar = document.body.appendChild(document.createElement('aside'))
    sidebar.style.cssText = 'position:fixed;width:20px;height:20px;overflow:auto'
    sidebar.appendChild(document.createElement('div')).style.height = '100px'
    sidebar.addEventListener('scroll', () => resolve(), { once: true })
    sidebar.scrollTop = 40
  }))
  // Let the cancelled ready hook resolve before leaving.
  await page.waitForTimeout(1100)
  await goForwardTo(page, 'Other')
  await goBackTo(page, 'Long')
  await expectTop(page, 800)
})

test('6. scrolling one container keeps the pending position of another', async ({ page }, info) => {
  test.skip(!/^vue-(?:chromium|webkit)$/.test(info.project.name), 'Uses the delayed ready hook for named containers.')
  await open(page, '/inner?slow-ready', 'Inner')
  await scrollTo(page, 400)
  await page.getByTestId('inner').evaluate(el => el.scrollTop = 700)
  await navigate(page, 'other', 'Other')
  await expectTop(page, 0)
  await goBackTo(page, 'Inner')
  await expectTop(page, 0)
  await page.keyboard.press('Shift')
  await scrollTo(page, 200)
  await goForwardTo(page, 'Other')
  await goBackTo(page, 'Inner')
  await expectTop(page, 200)
  await expect.poll(() => page.getByTestId('inner').evaluate(el => el.scrollTop)).toBe(700)
})

test('6. a scroll before the page is ready is kept when you leave', async ({ page }) => {
  await open(page, '/long?slow-ready', 'Long')
  await scrollTo(page, 3000)
  await navigate(page, 'other', 'Other')
  await expectTop(page, 0)
  await page.goBack()
  await expect(page.locator(title)).toHaveText('Long')
  await page.keyboard.press('Shift')
  await scrollTo(page, 700)
  await navigate(page, 'other', 'Other')
  await expectTop(page, 0)
  await goBackTo(page, 'Long')
  await expectTop(page, 700)
})

test('6. a scroll by the app during a restore keeps its position as content grows', async ({ page }) => {
  await beginLateRestore(page)
  await expect(page.getByTestId('late-count')).toHaveText('40')
  await scrollTo(page, 650)
  await lateContentArrived(page)
  await expectTop(page, 650)
})

test('6. a horizontal app scroll wins while a reversed vertical restore is clamped', async ({ page }) => {
  await open(page, '/late', 'Late')
  await page.addStyleTag({ content: `
    [data-scroll-root] { display: flex; flex-direction: column-reverse; }
    [data-scroll-root] > * { min-width: 200%; }
  ` })
  await lateContentArrived(page)
  await scrollTo(page, -3500)
  await navigate(page, 'other', 'Other')
  await goBackTo(page, 'Late')
  await expect(page.getByTestId('late-count')).toHaveText('40')
  await page.locator(root).evaluate(el => el.scrollLeft = 100)
  await lateContentArrived(page)
  expect(await page.locator(root).evaluate(el => el.scrollLeft)).toBe(100)
})

test('6. a scroll by the app in the same frame as content growth keeps its position', async ({ page }) => {
  await restoreLong(page)
  await page.locator(root).evaluate((el) => {
    el.insertAdjacentHTML('beforeend', '<div style="height: 400px"></div>')
    el.scrollTop = 650
  })
  await expectTop(page, 650)
})

test('6. user input while the page is still loading cancels its restore', async ({ page }) => {
  await open(page, '/async', 'Async')
  await scrollTo(page, 2000)
  await navigate(page, 'other', 'Other')
  await page.goBack()
  // Async waits 400 ms in setup, so this lands before it renders. A press, not a wheel,
  // because Chromium animates wheel scrolling past the position the test sets
  await page.locator(root).click({ position: { x: 200, y: 200 } })
  await page.locator(root).evaluate(el => el.scrollTop = 300)
  await expect(page.locator(title)).toHaveText('Async')
  await page.waitForTimeout(500)
  await expectTop(page, 300)
})

for (const ending of ['input', 'navigation', 'timeout']) {
  test(`6. restores anchoring for a container matched twice after ${ending}`, async ({ page }, info) => {
    await open(page, '/long', 'Long')
    await page.locator(root).evaluate((el) => {
      el.setAttribute('data-scroll-restoration-id', 'pane')
      if (el instanceof HTMLElement)
        el.style.overflowAnchor = 'auto'
    })
    await scrollTo(page, 1200)
    await navigate(page, 'other', 'Other')
    const late = ending === 'navigation' && !info.project.name.includes('-zero')
    if (late)
      await page.locator(root).evaluate(el => el.removeAttribute('data-scroll-restoration-id'))
    await goBackTo(page, 'Long')
    await expectTop(page, 1200)
    if (late)
      await page.locator(root).evaluate(el => el.setAttribute('data-scroll-restoration-id', 'pane'))
    const anchoring = () => page.locator(root).evaluate(el => (el as HTMLElement).style.overflowAnchor)
    await expect.poll(anchoring).toBe('none')

    if (ending === 'input')
      await page.locator(root).dispatchEvent('wheel')
    else if (ending === 'navigation')
      await goForwardTo(page, 'Other')

    await expect.poll(anchoring).toBe('auto')
  })
}

test('7. a new navigation cancels a pending restore', async ({ page }) => {
  await beginLateRestore(page)
  await expect(page.getByTestId('late-count')).toHaveText('40')
  await page.getByTestId('nav-long').evaluate((el) => {
    if (el instanceof HTMLElement)
      el.click()
  })
  await expect(page.locator(title)).toHaveText('Long')
  await expectTop(page, 0)
  await scrollTo(page, 800)
  await page.waitForTimeout(1700)
  await expect(page.locator(title)).toHaveText('Long')
  await expectTop(page, 800)
})

for (const mode of ['missing', 'late-mounted', 'replaced', 'mounted after input']) {
  test(`7. Forward keeps the position of a ${mode} named container`, async ({ page }, info) => {
    const inside = mode === 'mounted after input'
    test.skip(!inside && info.project.name.includes('-zero'), 'The panel is outside the routed page.')
    await open(page, '/long', 'Long')
    const mount = () => page.evaluate((inside) => {
      const panel = document.createElement('div')
      panel.dataset.scrollRestorationId = 'temporary'
      panel.style.cssText = 'position:fixed; width:100px; height:100px; overflow:auto; pointer-events:none'
      panel.innerHTML = '<div style="height:1000px"></div>'
      const parent = inside ? document.querySelector('[data-testid="title"]')!.parentElement! : document.body
      parent.append(panel)
    }, inside)
    const panel = page.locator('[data-scroll-restoration-id="temporary"]')
    await mount()
    await panel.evaluate(el => el.scrollTop = 500)
    await expect.poll(() => panel.evaluate(el => el.scrollTop)).toBe(500)
    await scrollTo(page, 1200)
    await navigate(page, 'other', 'Other')
    await expectTop(page, 0)
    if (!inside && mode !== 'replaced')
      await panel.evaluate(el => el.remove())
    await goBackTo(page, 'Long')
    await expectTop(page, 1200)
    if (mode === 'mounted after input') {
      await page.keyboard.press('Shift')
      await mount()
      expect(await panel.evaluate(el => el.scrollTop)).toBe(0)
    }
    else if (mode !== 'missing') {
      if (mode === 'replaced')
        await panel.evaluate(el => el.replaceWith(el.cloneNode(true)))
      else
        await mount()
      await expect.poll(() => panel.evaluate(el => el.scrollTop)).toBe(500)
      await panel.evaluate(el => el.firstElementChild!.setAttribute('style', 'height:200px'))
      await expect.poll(() => panel.evaluate(el => el.scrollTop)).toBe(100)
    }
    await goForwardTo(page, 'Other')
    await expectTop(page, 0)
    if (!inside) {
      if (mode !== 'missing')
        await panel.evaluate(el => el.remove())
      await mount()
    }
    await goBackTo(page, 'Long')
    if (inside)
      await mount()
    await expect.poll(() => panel.evaluate(el => el.scrollTop)).toBe(500)
  })
}

test('7. a layout clamp after input keeps the saved position', async ({ page }) => {
  await restoreLong(page)
  await page.keyboard.press('Shift')
  await setRowsShown(page, false)
  await expectTop(page, 0)
  await goForwardTo(page, 'Other')
  await goBackTo(page, 'Long')
  await expectTop(page, 1200)
})

test('7. capture preserves the target when content shrinks before the next frame', async ({ page }) => {
  await restoreLong(page)
  const saved = await page.locator(root).evaluate((el) => {
    const rows = el.querySelector<HTMLElement>('.rows')!
    rows.style.display = 'none'
    const clamped = el.scrollTop
    window.dispatchEvent(new Event('pagehide'))
    const entries = JSON.parse(sessionStorage.getItem('vue-router-scroll-restoration')!)
    rows.style.display = ''
    return { clamped, positions: Object.values(entries.at(-1)[1]) }
  })
  expect(saved.clamped).toBeLessThan(1200)
  expect(saved.positions).toContainEqual({ left: 0, top: 1200 })
})

test('7. Forward while late content is settling keeps the target for the next Back', async ({ page }) => {
  await beginLateRestore(page)
  await expect(page.getByTestId('late-count')).toHaveText('40')
  await expect.poll(() => page.locator(root).evaluate(el => el.scrollTop > 0 && el.scrollTop < 3500)).toBe(true)
  await goForwardTo(page, 'Other')
  await expectTop(page, 0)
  await goBackTo(page, 'Late')
  await lateContentArrived(page)
  await expectTop(page, 3500)
})

for (const top of [0, 400]) {
  test(`7. interrupted Back keeps the window target with element offset ${top}`, async ({ page }) => {
    await open(page, '/long', 'Long')
    await page.addStyleTag({ content: 'html, body { height: auto; min-height: var(--height, 2100px); } .layout { position: fixed; inset: 0; }' })
    await scrollTo(page, top)
    const windowTop = () => page.evaluate(() => Math.round(window.scrollY))
    await page.evaluate(() => window.scrollTo(0, 900))
    await expect.poll(windowTop).toBe(900)
    await navigate(page, 'other', 'Other')
    await expect.poll(windowTop).toBe(0)
    await page.evaluate(() => document.documentElement.style.setProperty('--height', '1000px'))
    await goBackTo(page, 'Long')
    await expect.poll(windowTop).toBe(300)
    await goForwardTo(page, 'Other')
    await expect.poll(windowTop).toBe(0)
    await page.evaluate(() => document.documentElement.style.removeProperty('--height'))
    await goBackTo(page, 'Long')
    await expect.poll(windowTop).toBe(900)
    await expectTop(page, top)
  })
}

test('7. Forward before the page is ready keeps the position for the next Back', async ({ page }, info) => {
  test.skip(!info.project.name.startsWith('nuxt-'), 'Nuxt waits for page:loading:end before restoring.')
  await open(page, '/late', 'Late')
  await lateContentArrived(page)
  await scrollTo(page, 3500)
  await navigate(page, 'other', 'Other')
  await expectTop(page, 0)
  await page.evaluate(() => {
    const off = window.useNuxtApp!().hook('page:loading:end', () => {
      off()
      document.body.dataset.waiting = 'true'
      return new Promise<void>((resolve) => {
        window.addEventListener('release-page', () => resolve(), { once: true })
      })
    })
  })
  await goBackTo(page, 'Late')
  await page.waitForFunction(() => document.body.dataset.waiting)
  await goForwardTo(page, 'Other')
  await page.evaluate(() => window.dispatchEvent(new Event('release-page')))
  await expectTop(page, 0)
  await goBackTo(page, 'Late')
  await lateContentArrived(page)
  await expectTop(page, 3500)
})

test('7. leaving with a click before the content is back keeps the window position', async ({ page }) => {
  await open(page, '/long', 'Long')
  await page.addStyleTag({ content: 'html, body { height: auto; min-height: var(--height, 2100px); } .layout { position: fixed; inset: 0; }' })
  const windowTop = () => page.evaluate(() => Math.round(window.scrollY))
  await page.evaluate(() => window.scrollTo(0, 900))
  await expect.poll(windowTop).toBe(900)
  await navigate(page, 'other', 'Other')
  await expect.poll(windowTop).toBe(0)
  await page.evaluate(() => document.documentElement.style.setProperty('--height', '1000px'))
  await goBackTo(page, 'Long')
  await expect.poll(windowTop).toBe(300)
  // A real click: the input ends the restore before the navigation starts
  await navigate(page, 'other', 'Other')
  await expect.poll(windowTop).toBe(0)
  await page.evaluate(() => document.documentElement.style.removeProperty('--height'))
  await goBackTo(page, 'Long')
  await expect.poll(windowTop).toBe(900)
})

test('7. leaving before the content is back keeps the place the reader chose', async ({ page }) => {
  await beginLateRestore(page)
  await expect(page.getByTestId('late-count')).toHaveText('40')
  const top = () => page.locator(root).evaluate(el => Math.round(el.scrollTop))
  const end = () => page.locator(root).evaluate(el => Math.round(el.scrollHeight - el.clientHeight))
  await expect.poll(async () => await top() - await end()).toBe(0)
  const chosen = await top()
  await page.locator(root).hover()
  // Away from the end of the short page and back to it
  await page.mouse.wheel(0, -200)
  await expect.poll(top).toBeLessThan(chosen - 100)
  await page.mouse.wheel(0, 200)
  await expect.poll(top).toBe(chosen)
  await page.getByTestId('nav-other').click()
  await expect(page.locator(title)).toHaveText('Other')
  await goBackTo(page, 'Late')
  await lateContentArrived(page)
  await expectTop(page, chosen)
})

test('7. leaving the page ends its restore at once', async ({ page }) => {
  // What a restore holds: timers as long as `settle`, scroll listeners and observers
  await page.addInitScript(() => {
    const timers = new Set<unknown>()
    const listeners: AbortSignal[] = []
    const observers = new Set<object>()
    const { setTimeout, clearTimeout } = window
    window.setTimeout = ((callback: () => void, delay?: number) => {
      const timer = setTimeout(callback, delay)
      if (delay === 3000)
        timers.add(timer)
      return timer
    }) as typeof window.setTimeout
    window.clearTimeout = (timer) => {
      timers.delete(timer)
      clearTimeout(timer)
    }
    const { addEventListener } = EventTarget.prototype
    EventTarget.prototype.addEventListener = function (type, listener, options) {
      if (type === 'scroll' && typeof options === 'object' && options.signal)
        listeners.push(options.signal)
      addEventListener.call(this, type, listener, options)
    }
    for (const { prototype } of [ResizeObserver, MutationObserver]) {
      const { observe, disconnect } = prototype
      prototype.observe = function (...args: [never, never]) {
        // Playwright watches the document itself
        if ((args[0] as Node) !== document)
          observers.add(this)
        observe.apply(this, args)
      }
      prototype.disconnect = function () {
        observers.delete(this)
        disconnect.call(this)
      }
    }
    window.scenarioHeld = () => [timers.size, listeners.filter(signal => !signal.aborted).length, observers.size]
  })
  await beginLateRestore(page)
  await expect(page.getByTestId('late-count')).toHaveText('40')
  const [timers, listeners] = await page.evaluate(() => window.scenarioHeld())
  expect(timers).toBeGreaterThan(0)
  expect(listeners).toBeGreaterThan(0)
  // Input ends the restore, and its position stays pending only while the page does
  await page.keyboard.press('Shift')
  await goForwardTo(page, 'Other')
  await expect.poll(() => page.evaluate(() => window.scenarioHeld()), { timeout: 1000 }).toEqual([0, 0, 0])
})

test('8. query-only filter changes keep position', async ({ page }) => {
  await open(page, '/filters?status=a', 'Filters: a')
  await page.getByTestId('filter-b').scrollIntoViewIfNeeded()
  const saved = await page.locator(root).evaluate(el => el.scrollTop)
  await page.getByTestId('filter-b').click()
  await expect(page.locator(title)).toHaveText('Filters: b')
  await expect(page).toHaveURL(/\/filters\?status=b$/)
  await expectTop(page, saved)
  await page.getByTestId('filter-a').click()
  await expect(page.locator(title)).toHaveText('Filters: a')
  await expectTop(page, saved)
})

test('8. Back twice before readiness restores the selected query entry', async ({ page }, info) => {
  test.skip(!info.project.name.startsWith('vue-'), 'Uses the delayed ready hook.')
  await open(page, '/filters?status=a&slow-ready', 'Filters: a')
  await scrollTo(page, 800)
  await page.getByTestId('filter-b').dispatchEvent('click')
  await expect(page.locator(title)).toHaveText('Filters: b')
  await scrollTo(page, 1200)
  await navigate(page, 'other', 'Other')
  await expectTop(page, 0)
  await goBackTo(page, 'Filters: b')
  await goBackTo(page, 'Filters: a')
  await expectTop(page, 800)
})

test('8. a query the app adds while content loads leaves the restore running', async ({ page }) => {
  await beginLateRestore(page)
  await page.evaluate(async () => {
    const root: Element & { __vue_app__?: App } = document.querySelector('#app, #__nuxt')!
    await root.__vue_app__!.config.globalProperties.$router.push('/late?sort=name')
  })
  await lateContentArrived(page)
  await expectTop(page, 3500)
})

test('8. query traversal during settling restores the selected snapshot', async ({ page }) => {
  await open(page, '/filters?status=a', 'Filters: a')
  await scrollTo(page, 800)
  await page.getByTestId('filter-b').dispatchEvent('click')
  await expect(page.locator(title)).toHaveText('Filters: b')
  await scrollTo(page, 1200)
  await navigate(page, 'other', 'Other')
  await goBackTo(page, 'Filters: b')
  await expectTop(page, 1200)
  await goBackTo(page, 'Filters: a')
  await expectTop(page, 800)
  await navigate(page, 'other', 'Other')
  await goBackTo(page, 'Filters: a')
  await expectTop(page, 800)
})

test('8. the entry a query change leaves keeps its own position', async ({ page }) => {
  await open(page, '/filters?status=a', 'Filters: a')
  await page.getByTestId('filter-b').scrollIntoViewIfNeeded()
  const saved = await page.locator(root).evaluate(el => el.scrollTop)
  await page.getByTestId('filter-b').click()
  await expect(page.locator(title)).toHaveText('Filters: b')
  await navigate(page, 'other', 'Other')
  await page.evaluate(() => history.go(-2))
  await expect(page.locator(title)).toHaveText('Filters: a')
  await expectTop(page, saved)
})

test('8. Back and Forward over a query-only change restore each position', async ({ page }) => {
  await open(page, '/filters?status=a', 'Filters: a')
  await page.getByTestId('filter-b').scrollIntoViewIfNeeded()
  const saved = await page.locator(root).evaluate(el => el.scrollTop)
  await page.getByTestId('filter-b').click()
  await expect(page.locator(title)).toHaveText('Filters: b')
  await scrollTo(page, saved + 500)
  await goBackTo(page, 'Filters: a')
  await expectTop(page, saved)
  await goForwardTo(page, 'Filters: b')
  await expectTop(page, saved + 500)
})

test('9. hash scrolling respects the container and scroll-margin-top', async ({ page }) => {
  await open(page, '/long', 'Long')
  await scrollTo(page, 900)
  await navigate(page, 'hash', 'Hash')
  await expect.poll(() => page.getByTestId('section-5').evaluate((el) => {
    const container = document.querySelector('[data-scroll-root]')
    if (!container)
      throw new Error('Fixture scroll root is missing')
    const inset = el.getBoundingClientRect().top - container.getBoundingClientRect().top - container.clientTop
    return Math.abs(inset - Number.parseFloat(getComputedStyle(el).scrollMarginTop))
  })).toBeLessThanOrEqual(1)
  await expect.poll(() => page.evaluate(() => Math.abs(window.scrollY))).toBeLessThanOrEqual(1)
})

test('9. an encoded hash finds its element', async ({ page }) => {
  await open(page, '/hash', 'Hash')
  await page.getByTestId('hash-encoded').click()
  await expect(page).toHaveURL(/#secci%C3%B3n-%2541$/)
  await expect.poll(() => page.getByTestId('section-encoded').evaluate((el) => {
    const container = document.querySelector('[data-scroll-root]')!
    return Math.abs(el.getBoundingClientRect().top - container.getBoundingClientRect().top - 40)
  })).toBeLessThanOrEqual(1)
})

test('9. Back, Forward and reload on a hash URL restore the saved position', async ({ page }) => {
  await open(page, '/long', 'Long')
  await scrollTo(page, 900)
  await navigate(page, 'hash', 'Hash')
  await expect(page).toHaveURL(/\/hash#section-5$/)
  await expect.poll(() => page.locator(root).evaluate(el => el.scrollTop)).toBeGreaterThan(2000)
  await scrollTo(page, 4000)
  await navigate(page, 'other', 'Other')
  await expectTop(page, 0)
  await goBackTo(page, 'Hash')
  await expectTop(page, 4000)
  await goBackTo(page, 'Long')
  await expectTop(page, 900)
  await goForwardTo(page, 'Hash')
  await expectTop(page, 4000)
  await page.reload()
  await expect(page.locator(title)).toHaveText('Hash')
  await expectTop(page, 4000)
})

test('9. a section that loads after its page scrolls into view', async ({ page }) => {
  const inset = () => page.getByTestId('section-5').evaluate(el =>
    el.getBoundingClientRect().top - document.querySelector('[data-scroll-root]')!.getBoundingClientRect().top)
  await open(page, '/hash?late#section-5', 'Hash')
  await expect(page.getByTestId('section-5')).toBeAttached()
  await expect.poll(inset).toBeCloseTo(40, 0)

  await open(page, '/long', 'Long')
  await scrollTo(page, 900)
  await push(page, '/hash?late#section-5')
  await expect(page.getByTestId('section-5')).toBeAttached()
  await expect.poll(inset).toBeCloseTo(40, 0)
})

for (const [name, move] of Object.entries({
  'page scroll': () => {
    document.querySelector('[data-scroll-root]')!.scrollTop = 120
  },
  'focus followed by a scroll': () => {
    document.querySelector<HTMLElement>('nav a')!.focus({ preventScroll: true })
    document.querySelector('[data-scroll-root]')!.scrollTop = 120
  },
  'same-frame scroll': () => {
    const nav = document.querySelector('nav')!
    nav.scrollTop = 40
    nav.scrollTop = 0
  },
  'focus': () => {
    const link = document.querySelector('nav a') as HTMLElement
    link.focus({ preventScroll: true })
    link.blur()
  },
  'scroll': () => {
    const nav = document.querySelector('nav')!
    nav.scrollTop = 40
    setTimeout(() => nav.scrollTop = 0, 100)
  },
})) {
  for (const early of [true, false]) {
    test(`9. a ${name} that ${early ? 'comes before the page is ready' : 'comes after the page opens'} ends the wait for a section`, async ({ page }) => {
      await open(page, '/long', 'Long')
      await page.addStyleTag({ content: 'nav { height: 100px; overflow: auto }' })
      if (early && (name === 'focus' || name === 'same-frame scroll'))
        await scrollTo(page, 300)
      if (early) {
        // Runs once the route has changed and before the page renders
        await page.evaluate((source) => {
          const { pushState } = history
          history.pushState = function (...args) {
            pushState.apply(this, args)
            queueMicrotask(new Function(`(${source})()`) as () => void)
          }
        }, move.toString())
      }
      await push(page, '/hash?late#section-5')
      await expect(page.locator(title)).toHaveText('Hash')
      if (!early) {
        await expect(page.getByTestId('section-5')).not.toBeAttached()
        await page.evaluate(move)
      }
      await expect(page.getByTestId('section-5')).toBeAttached()
      const initial = early && name === 'same-frame scroll' ? 300 : 0
      await expectTop(page, name === 'page scroll' || name === 'focus followed by a scroll' ? 120 : initial)
    })
  }
}

test('9. an overtaken navigation cannot cancel the next page’s late section', async ({ page }) => {
  await open(page, '/long', 'Long')
  await page.evaluate(async () => {
    const root: Element & { __vue_app__?: App } = document.querySelector('#app, #__nuxt')!
    const router = root.__vue_app__!.config.globalProperties.$router
    let release!: () => void
    const blocked = new Promise<void>((resolve) => {
      const remove = router.beforeResolve(() => {
        remove()
        resolve()
        return new Promise<void>(resume => release = resume)
      })
    })
    const older = router.push('/other')
    await blocked
    await router.push('/hash?late#section-5')
    release()
    await older
  })
  await expect(page.getByTestId('section-5')).toBeAttached()
  await expect.poll(() => page.locator(root).evaluate(el => el.scrollTop)).toBeGreaterThan(2000)
})

for (const timing of ['same task', 'animation callback']) {
  test(`9. a scroll undone in the ${timing} before the section jump cancels it`, async ({ page }) => {
    await open(page, '/hash#added', 'Hash')
    await page.addStyleTag({ content: 'nav { height: 100px; overflow: auto }' })
    await page.waitForTimeout(400)
    await page.evaluate((timing) => {
      const move = () => {
        const nav = document.querySelector('nav')!
        nav.scrollTop = 40
        nav.scrollTop = 0
      }
      if (timing === 'same task')
        move()
      else
        requestAnimationFrame(move)
      document.querySelector('[data-testid="section-encoded"]')!.insertAdjacentHTML('beforeend', '<div style="margin-top:400px" id="added">Added</div>')
    }, timing)
    await expectTop(page, 0)
  })
}

test('9. a shared position survives replacement of the container with a missing hash', async ({ page }, info) => {
  test.skip(info.project.name.includes('-zero'), 'Replace the named layout container.')
  await open(page, '/items', 'Items')
  await scrollTo(page, 900)
  await navigate(page, 'other', 'Other')
  await push(page, '/items#missing')
  await expectTop(page, 900)
  await page.locator(root).evaluate(el => el.replaceWith(el.cloneNode(true)))
  await expectTop(page, 900)
})

test('9. a shared position at zero wins over a late section', async ({ page }) => {
  await open(page, '/items', 'Items')
  await navigate(page, 'other', 'Other')
  await push(page, '/items#late-item')
  await expect(page.locator(title)).toHaveText('Items')
  await page.waitForTimeout(400)
  await page.getByTestId('overview').evaluate(el => el.insertAdjacentHTML('beforeend', '<div id="late-item">Late item</div>'))
  await expectTop(page, 0)
})

test('9. input, a query link and an id on an old element don\'t scroll to a late section', async ({ page }) => {
  for (const [hash, act] of [
    ['section-5', () => page.keyboard.press('Shift')],
    ['section-5', () => page.getByTestId('title').dispatchEvent('click')],
    ['section-5', () => push(page, '/hash?late&sort=name#section-5')],
    ['gained', () => page.getByTestId('section-encoded').evaluate(el => el.id = 'gained')],
  ] as const) {
    await open(page, '/other', 'Other')
    await push(page, `/hash?late#${hash}`)
    await expect(page.locator(title)).toHaveText('Hash')
    // An id that is there once the page is ready counts, and Nuxt's is ready later than it shows
    await page.waitForTimeout(400)
    await expect(page.getByTestId('section-5')).not.toBeAttached()
    await act()
    await expect(page.getByTestId('section-5')).toBeAttached()
    await expectTop(page, 0)
  }
})

test('10. window and element containers restore independently', async ({ page }) => {
  await open(page, '/inner', 'Inner')
  await page.addStyleTag({ content: 'html, body { height: auto; min-height: 2100px; } .layout { position: fixed; inset: 0; }' })
  await scrollTo(page, 400)
  await page.getByTestId('inner').evaluate(el => el.scrollTop = 700)
  await page.evaluate(() => window.scrollTo(0, 300))
  await expect.poll(() => page.evaluate(() => Math.abs(window.scrollY - 300))).toBeLessThanOrEqual(1)
  await expect.poll(() => page.getByTestId('inner').evaluate(el => Math.abs(el.scrollTop - 700))).toBeLessThanOrEqual(1)
  await navigate(page, 'other', 'Other')
  await expectTop(page, 0)
  await expect.poll(() => page.evaluate(() => Math.abs(window.scrollY))).toBeLessThanOrEqual(1)
  await scrollTo(page, 600)
  await page.evaluate(() => window.scrollTo(0, 150))
  await goBackTo(page, 'Inner')
  await expectTop(page, 400)
  await expect.poll(() => page.getByTestId('inner').evaluate(el => Math.abs(el.scrollTop - 700))).toBeLessThanOrEqual(1)
  await expect.poll(() => page.evaluate(() => Math.abs(window.scrollY - 300))).toBeLessThanOrEqual(1)
})

test('10. a scroll by the app on the window during a restore keeps its position as content grows', async ({ page }) => {
  await open(page, '/long', 'Long')
  await page.addStyleTag({ content: 'html, body { height: auto; min-height: 2100px; } .layout { position: fixed; inset: 0; }' })
  await page.evaluate(() => window.scrollTo(0, 300))
  await expect.poll(() => page.evaluate(() => Math.abs(window.scrollY - 300))).toBeLessThanOrEqual(1)
  await navigate(page, 'other', 'Other')
  await expect.poll(() => page.evaluate(() => Math.abs(window.scrollY))).toBeLessThanOrEqual(1)
  await goBackTo(page, 'Long')
  await expect.poll(() => page.evaluate(() => Math.abs(window.scrollY - 300))).toBeLessThanOrEqual(1)
  await page.evaluate(() => window.scrollTo(0, 100))
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div style="height: 400px"></div>'))
  await page.waitForTimeout(300)
  expect(await page.evaluate(() => Math.round(window.scrollY))).toBe(100)
})

test('10. a selector that matches several elements keeps the first', async ({ page }) => {
  const warnings: string[] = []
  page.on('console', message => message.type() === 'warning' && warnings.push(message.text()))
  await open(page, '/long', 'Long')
  await scrollTo(page, 1500)
  // a second [data-scroll-root] inside the page, after the layout's in document order
  await page.locator(title).evaluate((el) => {
    el.insertAdjacentHTML('afterend', '<div data-scroll-root data-testid="twin" style="height: 100px; overflow-y: auto"><div style="height: 1000px"></div></div>')
    document.querySelector<HTMLElement>('[data-testid="twin"]')!.scrollTop = 200
  })
  await navigate(page, 'other', 'Other')
  await goBackTo(page, 'Long')
  await expectTop(page, 1500)
  // production builds drop the development warning
  expect(warnings.filter(text => text.includes('vue-router-scroll-restoration'))).toEqual([])
})

test('10. a selector that matches several elements warns once in development', async ({ page }) => {
  // the built core (`pnpm validate` runs before the e2e tests), as a development bundler serves it
  const core = readFileSync(new URL('../../dist/runtime/core.js', import.meta.url), 'utf8').replaceAll('process.env.NODE_ENV', '"development"')
  await page.route('**/__core.js', route => route.fulfill({ contentType: 'text/javascript', body: core }))
  await open(page, '/other', 'Other')
  const result = await page.evaluate(async (url) => {
    const warnings: unknown[] = []
    console.warn = (...args: unknown[]) => warnings.push(args.join(' '))
    document.body.insertAdjacentHTML('beforeend', '<div class="twin" id="first"></div><div class="twin" id="second"></div>')
    const { findContainers } = await import(url)
    const found = findContainers(['.twin']).map((container: { element: Element }) => container.element.id)
    findContainers(['.twin'])
    return { found, warnings }
  }, '/__core.js')
  expect(result.found).toEqual(['first'])
  expect(result.warnings).toEqual(['[vue-router-scroll-restoration] ".twin" matches 2 elements. Only the first is saved and restored; use a selector that matches the one that scrolls.'])
})

test('11. a route-created container restores after remount', async ({ page }) => {
  await open(page, '/inner', 'Inner')
  await page.getByTestId('inner').evaluate((el) => {
    el.scrollTop = 1350
    el.setAttribute('data-original-container', 'true')
  })
  await expect.poll(() => page.getByTestId('inner').evaluate(el => Math.abs(el.scrollTop - 1350))).toBeLessThanOrEqual(1)
  await navigate(page, 'other', 'Other')
  await expect(page.getByTestId('inner')).toHaveCount(0)
  await goBackTo(page, 'Inner')
  await expect(page.getByTestId('inner')).not.toHaveAttribute('data-original-container', 'true')
  await expect.poll(() => page.getByTestId('inner').evaluate(el => Math.abs(el.scrollTop - 1350))).toBeLessThanOrEqual(1)
})

test('12. reload restores the history entry position', async ({ page }) => {
  await open(page, '/long', 'Long')
  await scrollTo(page, 1800)
  await page.reload()
  await expect(page.locator(title)).toHaveText('Long')
  await expectTop(page, 1800)
})

test('12. restores a history snapshot persisted by the previous runtime', async ({ page }, info) => {
  test.skip(info.project.name.includes('-zero'), 'The snapshot is keyed by a named container.')
  await page.addInitScript(() => {
    const position = history.state?.position ?? history.length - 1
    sessionStorage.setItem('vue-router-scroll-restoration', JSON.stringify([
      [`entry:${position}`, { '[data-scroll-root]': { left: 0, top: 1800 } }],
    ]))
  })
  await open(page, '/long', 'Long')
  await page.reload()
  await expect(page.locator(title)).toHaveText('Long')
  await expectTop(page, 1800)
})

test('12. a fresh load after Back starts at the top', async ({ page }) => {
  await leaveLong(page)
  // Nuxt scrolls the new page to the top a frame after its title shows
  await page.waitForTimeout(200)
  await scrollTo(page, 2000)
  await goBackTo(page, 'Long')
  await expectTop(page, 1200)
  // The new entry takes the index of the Other entry it prunes; Other's snapshot isn't its own
  await open(page, '/late', 'Late')
  await lateContentArrived(page)
  await expectTop(page, 0)
})

test('12. reload restores in an app that mounts once the router is ready', async ({ page }, info) => {
  test.skip(!info.project.name.startsWith('vue-'), 'Nuxt mounts the app itself.')
  await open(page, '/long?mount-when-ready', 'Long')
  await scrollTo(page, 800)
  await page.reload()
  await expect(page.locator(title)).toHaveText('Long')
  await expectTop(page, 800)
})

test('13. per-route false and function policies keep position', async ({ page }) => {
  await open(page, '/long', 'Long')
  await scrollTo(page, 1200)
  await navigate(page, 'keep', 'Keep')
  await expectTop(page, 1200)
  await scrollTo(page, 800)
  await navigate(page, 'keep-function', 'Keep')
  await expect(page).toHaveURL(/\/keep-function$/)
  await expectTop(page, 800)
})

test('14. hidden overview restores on Back and the in-page push link', async ({ page }) => {
  await open(page, '/items', 'Items')
  await scrollTo(page, 1200)
  await page.getByTestId('overview').evaluate(el => el.setAttribute('data-original-overview', 'true'))
  await page.getByTestId('overview').getByTestId('row-28').getByRole('link').click()
  await expect(page.locator(title)).toHaveText('Item 28')
  await expect(page.getByTestId('overview')).toBeHidden()
  await expectTop(page, 0, true)
  await goBackTo(page, 'Items')
  await expectTop(page, 1200, true)
  await expect(page.getByTestId('overview')).toHaveAttribute('data-original-overview', 'true')
  await page.getByTestId('overview').getByTestId('row-28').getByRole('link').click()
  await expect(page.locator(title)).toHaveText('Item 28')
  await expectTop(page, 0, true)
  await page.getByTestId('back-to-overview').click()
  await expect(page.locator(title)).toHaveText('Items')
  await expectTop(page, 1200, true)
  await expect(page.getByTestId('overview')).toHaveAttribute('data-original-overview', 'true')
})

test('14. restores a shared snapshot persisted by the previous runtime', async ({ page }, info) => {
  test.skip(info.project.name.includes('-zero'), 'The snapshot is keyed by a named container.')
  await page.addInitScript(() => {
    sessionStorage.setItem('vue-router-scroll-restoration', JSON.stringify([
      ['key:items', { '[data-scroll-root]': { left: 0, top: 1200 } }],
    ]))
  })
  await open(page, '/other', 'Other')
  await navigate(page, 'items', 'Items')
  await expectTop(page, 1200)
})

test('15. blocked and redirected navigations preserve the right entries', async ({ page }) => {
  await open(page, '/long', 'Long')
  await scrollTo(page, 1200)
  await page.getByTestId('nav-blocked').click()
  await page.waitForTimeout(200)
  await expect(page).toHaveURL(/\/long$/)
  await expect(page.locator(title)).toHaveText('Long')
  await expectTop(page, 1200)
  await scrollTo(page, 1400)
  await navigate(page, 'redirect', 'Other')
  await expect(page).toHaveURL(/\/other$/)
  await expectTop(page, 0)
  await scrollTo(page, 700)
  await goBackTo(page, 'Long')
  await expectTop(page, 1400)
  await goForwardTo(page, 'Other')
  await expectTop(page, 700)
})

test('17. Back to a page with a transition from a page without one restores', async ({ page }) => {
  await open(page, '/fade', 'Fade')
  await scrollTo(page, 1500)
  await navigate(page, 'other', 'Other')
  await goBackTo(page, 'Fade')
  await expectTop(page, 1500)
})

test('17. Back restores when the old page leaves before the new one mounts', async ({ page }, info) => {
  test.skip(!info.project.name.startsWith('vue-zero'), 'Named containers restore without waiting for the page.')
  await open(page, '/swap/long', 'Long')
  await scrollTo(page, 800)
  await page.getByTestId('/swap/other').evaluate((el: HTMLElement) => el.click())
  await expect(page.locator(title)).toHaveText('Other')
  await expectTop(page, 0)
  await goBackTo(page, 'Long')
  await expectTop(page, 800)
})

test('16. SSR renders HTML and navigates without hydration warnings', async ({ page, request }, info) => {
  test.skip(info.project.name.startsWith('vue-'), 'The Vite playground is client-rendered; SSR is a Nuxt-only scenario.')
  const problems: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error' || /hydrat/i.test(message.text()))
      problems.push(`console ${message.type()}: ${message.text()}`)
  })
  page.on('pageerror', error => problems.push(`pageerror: ${error.message}`))
  for (const { path, heading } of [
    { path: '/long', heading: 'Long' },
    { path: '/async', heading: 'Async' },
    { path: '/inner', heading: 'Inner' },
    { path: '/items', heading: 'Items' },
  ]) {
    const response = await request.get(path)
    expect(response.status()).toBe(200)
    const html = await response.text()
    expect(html).toMatch(/<div[^>]*data-scroll-root/)
    expect(html).toMatch(new RegExp(`<h1[^>]*data-testid="title"[^>]*>\\s*${heading}\\s*</h1>`))
    expect(html).toContain('data-testid="row-20"')
    await open(page, path, heading)
    await navigate(page, 'other', 'Other')
    await goBackTo(page, heading)
  }
  await page.waitForTimeout(200)
  expect(problems).toEqual([])
})

test('open waits for a server-rendered page to hydrate', async ({ page }, info) => {
  test.skip(info.project.name.startsWith('vue-'), 'The Vite playground renders nothing before it mounts.')
  // Holds the app back for a second before it mounts, as a busy machine does
  await page.addInitScript(() => {
    let useNuxtApp: Window['useNuxtApp']
    Object.defineProperty(window, 'useNuxtApp', {
      get: () => useNuxtApp,
      set: (value: NonNullable<typeof useNuxtApp>) => {
        useNuxtApp = value
        queueMicrotask(() => value().hook('app:created', () => new Promise(resolve => setTimeout(resolve, 1000))))
      },
    })
  })
  await open(page, '/filters?status=a', 'Filters: a')
  await page.evaluate(() => window.scenarioSameDocument = true)
  await page.getByTestId('filter-b').click()
  await expect(page.locator(title)).toHaveText('Filters: b')
  expect(await page.evaluate(() => window.scenarioSameDocument)).toBe(true)
})

test('18. without configuration the scrollers of the page restore and the sidebar stays', async ({ page }, info) => {
  test.skip(!info.project.name.includes('-zero'), 'The other projects name their containers.')
  const panel = page.getByTestId('panel')
  const detail = page.getByTestId('detail')
  const marked = page.getByTestId('marked')
  const sibling = page.getByTestId('sibling')
  const sidebar = page.locator('.layout > nav')
  const top = (locator: typeof panel) => locator.evaluate(el => Math.round(el.scrollTop))
  await open(page, '/panel', 'Panel')
  await page.addStyleTag({ content: '.layout > nav { height: 200px; }' })
  // Wait for the inserted sibling before scrolling so anchoring cannot shift the saved position.
  await expect(marked).toBeVisible()
  await scrollTo(page, 400)
  await panel.evaluate(el => el.scrollTop = 700)
  await detail.evaluate(el => el.scrollTop = 500)
  await marked.evaluate(el => el.scrollTop = 300)
  await sibling.evaluate(el => el.scrollTop = 200)
  await sidebar.evaluate(el => el.scrollTop = 90)
  await expectTop(page, 400)
  await navigate(page, 'other', 'Other')
  await expectTop(page, 0)
  expect(await top(sidebar)).toBe(90)
  await sidebar.evaluate(el => el.scrollTop = 40)
  await goBackTo(page, 'Panel')
  await expectTop(page, 400)
  await expect.poll(() => top(panel)).toBe(700)
  await expect.poll(() => top(detail)).toBe(500)
  await expect.poll(() => top(marked)).toBe(300)
  await expect.poll(() => top(sibling)).toBe(200)
  expect(await top(page.getByTestId('short'))).toBe(0)
  expect(await top(sidebar)).toBe(40)

  await goForwardTo(page, 'Other')
  await goBackTo(page, 'Panel')
  await expect.poll(() => top(detail)).toBe(500)
})

test('18. reused panels reset and restore under a componentless route', async ({ page }, info) => {
  test.skip(!info.project.name.startsWith('vue-zero'))
  await open(page, '/group/1', 'Panel')
  const panel = page.getByTestId('panel')
  const top = () => panel.evaluate(el => el.scrollTop)
  await panel.evaluate(el => el.scrollTop = 600)
  await page.getByTestId('next-panel').click()
  await expect(page).toHaveURL(/group\/2$/)
  await expect.poll(top).toBe(0)
  await page.goBack()
  await expect.poll(top).toBe(600)
  await page.goForward()
  await expect.poll(top).toBe(0)
})

test('18. a parent route sidebar stays put between child pages', async ({ page }, info) => {
  test.skip(!info.project.name.includes('-zero'))
  await open(page, '/items/1', 'Item 1')
  const sidebar = page.getByTestId('parent-sidebar')
  await sidebar.evaluate(el => el.scrollTop = 90)
  await sidebar.evaluate(el => el.setAttribute('data-original-sidebar', 'true'))
  await page.getByTestId('next-item').click()
  await expect(page.locator(title)).toHaveText('Item 2')
  await expectTop(page, 0)
  await expect(sidebar).toHaveAttribute('data-original-sidebar', 'true')
  expect(await sidebar.evaluate(el => el.scrollTop)).toBe(90)
  await sidebar.evaluate(el => el.scrollTop = 40)
  await goBackTo(page, 'Item 1')
  await expectTop(page, 0)
  expect(await sidebar.evaluate(el => el.scrollTop)).toBe(40)
})

test('18. Back between two pages of the same route restores', async ({ page }) => {
  await open(page, '/product/1', 'Item 1')
  await scrollTo(page, 800)
  // A real click would first scroll the link into view
  await page.getByTestId('next-item').evaluate((el: HTMLElement) => el.click())
  await expect(page.locator(title)).toHaveText('Item 2')
  await expectTop(page, 0)
  await goBackTo(page, 'Item 1')
  await expectTop(page, 800)
})

test('18. a new marked panel keeps its initial position on push', async ({ page }, info) => {
  test.skip(!info.project.name.includes('-zero'))
  await open(page, '/other', 'Other')
  await navigate(page, 'inner', 'Inner')
  await expectTop(page, 0)
  expect(await page.getByTestId('inner').evaluate(el => el.scrollTop)).toBe(120)
})

test('18. a push to an async page resets the layout after Suspense resolves', async ({ page }, info) => {
  test.skip(!info.project.name.includes('-zero'))
  await open(page, '/long', 'Long')
  await scrollTo(page, 800)
  await navigate(page, 'async', 'Async')
  await expectTop(page, 0)
})

test('18. a functional page can be left and restored', async ({ page }, info) => {
  test.skip(!info.project.name.startsWith('vue-zero'))
  await open(page, '/functional', 'Functional')
  await scrollTo(page, 800)
  await navigate(page, 'other', 'Other')
  await goBackTo(page, 'Functional')
  await expectTop(page, 800)
})

test('18. interrupted restores preserve pending panels and clean up temporary scrolls', async ({ page }, info) => {
  test.skip(!info.project.name.includes('-zero'))
  await page.addInitScript(() => {
    const later = window.setTimeout
    window.setTimeout = ((handler: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (ms === 350 && typeof handler === 'function' && sessionStorage.getItem('hold-panel')) {
        window.addEventListener('release-panel', () => handler(...args), { once: true })
        return 0
      }
      return later(handler, ms, ...args)
    }) as typeof window.setTimeout
  })
  const detail = page.getByTestId('detail')
  const marked = page.getByTestId('marked')
  const short = page.getByTestId('short')
  await open(page, '/panel', 'Panel')
  await detail.evaluate(el => el.scrollTop = 500)
  await marked.evaluate(el => el.scrollTop = 300)
  await page.evaluate(() => sessionStorage.setItem('hold-panel', '1'))
  await navigate(page, 'other', 'Other')
  await goBackTo(page, 'Panel')
  await expect.poll(() => short.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
  await goForwardTo(page, 'Other')
  await goBackTo(page, 'Panel')
  await expect.poll(() => short.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
  await page.evaluate(() => window.dispatchEvent(new Event('release-panel')))
  await expect.poll(() => detail.evaluate(el => el.scrollTop)).toBe(500)
  await expect.poll(() => marked.evaluate(el => el.scrollTop)).toBe(300)
  await goForwardTo(page, 'Other')
  await goBackTo(page, 'Panel')
  await expect.poll(() => short.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
  await page.keyboard.press('Shift')
  await page.evaluate(() => window.dispatchEvent(new Event('release-panel')))
  await expect.poll(() => short.evaluate(el => el.scrollTop)).toBe(0)
  expect(await detail.evaluate(el => el.scrollTop)).toBe(0)
})
