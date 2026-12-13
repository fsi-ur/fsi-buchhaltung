import { nextTick } from 'vue'

/**
 * Scroll position of the window across pages and layout changes. There are no routes, so the
 * browser can't do it: a page that is come back to loads its data first and is short until then.
 * Client only.
 */

/** Positions by URL hash, so coming back by button or with the browser's back key finds them alike. */
const positions = new Map<string, number>()

/** How long content may take to load, and how long it must be unchanged to count as settled. */
const RESTORE_TIMEOUT_MS = 10_000
const SETTLED_MS = 700

const USER_INPUT_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

let stopRestoring: (() => void) | null = null

/** The page's position, also while a modal has taken the body out of the scroll flow. */
function currentScrollY() {
  const body = document.body.style
  return body.position === 'fixed' ? -Number.parseFloat(body.top || '0') : window.scrollY
}

export function rememberScroll(hashes: string[]) {
  const y = currentScrollY()
  for (const hash of hashes) positions.set(hash, y)
}

export function scrollToPageTop() {
  stopRestoring?.()
  window.scrollTo({ top: 0, behavior: 'instant' })
}

/**
 * Goes back to the position remembered for this hash as soon as the page is long enough, and holds
 * it while content above still loads. Any input of the user ends it: from then on they scroll.
 */
export function restoreScroll(hash: string) {
  const top = positions.get(hash) ?? 0
  scrollToPageTop()
  if (top <= 0) return

  let settledTimer: number | undefined
  const root = document.documentElement

  const stop = () => {
    observer.disconnect()
    window.clearTimeout(settledTimer)
    window.clearTimeout(timeoutTimer)
    for (const name of USER_INPUT_EVENTS) window.removeEventListener(name, stop, true)
    stopRestoring = null
  }
  const apply = () => {
    if (root.scrollHeight - window.innerHeight < top) return
    window.scrollTo({ top, behavior: 'instant' })
    window.clearTimeout(settledTimer)
    settledTimer = window.setTimeout(stop, SETTLED_MS)
  }

  const observer = new ResizeObserver(apply)
  // The page got shorter since: as far down as it goes is the closest there is.
  const timeoutTimer = window.setTimeout(() => {
    if (settledTimer === undefined) window.scrollTo({ top, behavior: 'instant' })
    stop()
  }, RESTORE_TIMEOUT_MS)
  for (const name of USER_INPUT_EVENTS) window.addEventListener(name, stop, { capture: true, passive: true })
  stopRestoring = stop
  observer.observe(document.body)
  apply()
}

/**
 * Runs a change that makes parts of the page longer or shorter while the given element stays where
 * it is on the screen. If its top was scrolled out of view, it moves down to `minTop`.
 */
export async function keepInPlace(find: () => Element | null | undefined, change: () => void, minTop = Number.NEGATIVE_INFINITY) {
  const before = find()?.getBoundingClientRect().top
  const root = document.documentElement.style
  // The browser's own anchoring would correct on top of ours.
  root.setProperty('overflow-anchor', 'none')
  try {
    change()
    await nextTick()
    const after = find()?.getBoundingClientRect().top
    if (before !== undefined && after !== undefined) {
      window.scrollBy({ top: after - Math.max(before, minTop), behavior: 'instant' })
    }
  } finally {
    requestAnimationFrame(() => requestAnimationFrame(() => root.removeProperty('overflow-anchor')))
  }
}
