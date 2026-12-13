import type { PageName, PageTarget } from '~/types/page'
import { rememberScroll, restoreScroll, scrollToPageTop } from '~/utils/pageScroll'

const currentPage = ref<PageName>('Home')
const pageMeta = ref<Record<string, any> | null>(null)

const pendingLoginTarget = ref<{ page: PageName; meta: Record<string, any> | null } | null>(null)

// Only these meta keys are persisted in the URL hash; ephemeral keys like returnTarget are excluded
const HASH_META_KEYS = ['eventId', 'tab', 'articleId', 'spaceId', 'slug', 'pathId', 'tag']

function buildHash(page: PageName, meta: Record<string, any> | null, extra?: Record<string, string | number>): string {
  const params = new URLSearchParams()
  if (meta) {
    for (const key of HASH_META_KEYS) {
      if (meta[key] != null) params.set(key, String(meta[key]))
    }
  }
  if (extra) {
    for (const [key, value] of Object.entries(extra)) params.set(key, String(value))
  }
  const paramStr = params.toString()
  return paramStr ? `${page}?${paramStr}` : page
}

export function parseDeepLinkHash(): { page: PageName; meta: Record<string, any> | null } | null {
  if (!import.meta.client) return null
  const hash = window.location.hash.slice(1)
  if (!hash) return null

  const [pageName, paramStr] = hash.split('?')
  if (!pageName) return null

  const meta: Record<string, any> = {}
  if (paramStr) {
    new URLSearchParams(paramStr).forEach((value, key) => {
      const num = Number(value)
      meta[key] = !isNaN(num) && value !== '' ? num : value
    })
  }

  return { page: pageName as PageName, meta: Object.keys(meta).length ? meta : null }
}

// Auto-initialize from hash on module load so components can read pageMeta during setup
if (import.meta.client) {
  const state = parseDeepLinkHash()
  if (state) {
    currentPage.value = state.page
    pageMeta.value = state.meta
  }

  window.addEventListener('hashchange', () => {
    if (window.location.hash.slice(1) === buildHash(currentPage.value, pageMeta.value)) return
    const state = parseDeepLinkHash()
    if (!state || state.page === 'Login') return

    // On the login screen the target waits until the user has signed in
    if (currentPage.value === 'Login') {
      pendingLoginTarget.value = state
      return
    }
    // Back/forward to another page goes to where the user was; a tab change on this one to its top.
    const otherPage = state.page !== currentPage.value
    const hash = window.location.hash.slice(1)
    currentPage.value = state.page
    pageMeta.value = state.meta
    nextTick(() => otherPage ? restoreScroll(hash) : scrollToPageTop())
  })
}

export const usePage = () => {
  /** `back` marks a return to a page the user came from: it opens where they had scrolled to. */
  const setPage = (page: PageName, meta?: Record<string, any>, options: { back?: boolean } = {}) => {
    if (page === 'Login' && currentPage.value !== 'Login') {
      pendingLoginTarget.value = { page: currentPage.value, meta: pageMeta.value }
    }

    if (import.meta.client) {
      // A return target may describe this page in more detail (its open tab) than the hash does.
      const returnTarget = meta?.returnTarget as PageTarget | undefined
      const hashes = [window.location.hash.slice(1) || currentPage.value]
      if (returnTarget?.page === currentPage.value) hashes.push(buildHash(returnTarget.page, returnTarget.meta ?? null))
      rememberScroll(hashes)
    }

    currentPage.value = page
    pageMeta.value = meta || null
    // Skip hash update for Login so deep links survive auth redirects
    if (import.meta.client && page !== 'Login') {
      window.location.hash = buildHash(page, meta || null)
    }
    if (import.meta.client && !meta?.section) {
      const hash = buildHash(page, meta || null)
      nextTick(() => options.back ? restoreScroll(hash) : scrollToPageTop())
    }
  }

  /**
   * Puts page-local state (e.g. which detail modal is open) into the URL hash without navigating,
   * so a full reload — the PWA reloads itself when a new service worker takes over — lands on the
   * same state. `replaceState` fires no `hashchange`, and the hash parser hands the params back as
   * `pageMeta` on load. Pass `null` to drop them again.
   */
  function setHashState(extra: Record<string, string | number> | null) {
    if (!import.meta.client || currentPage.value === 'Login') return
    const hash = buildHash(currentPage.value, pageMeta.value, extra ?? undefined)
    if (window.location.hash.slice(1) === hash) return
    window.history.replaceState(window.history.state, '', `#${hash}`)
  }

  function consumePendingLoginTarget() {
    const target = pendingLoginTarget.value
    pendingLoginTarget.value = null
    return target
  }

  return { currentPage, setPage, pageMeta, setHashState, consumePendingLoginTarget }
}
