/**
 * Line-clamped text with an expander that appears only when the text is actually cut off.
 * Whether it is depends on the rendered width, so it is measured (ResizeObserver) rather than
 * guessed from the text length.
 *
 * Bind `:ref="el => observe(key, el as Element | null)"` on the clamped element, toggle the clamp
 * class with `isExpanded(key)` (`line-clamp-*` sets `display: -webkit-box`, so the expanded state
 * must reset it to `block`), and show the expander while `hasExpander(key)`.
 */
export function useClampedText<K extends string | number>() {
  const expandedKeys = ref<K[]>([]) as Ref<K[]>
  const clampedKeys = ref<K[]>([]) as Ref<K[]>
  const elements = new Map<K, Element>()
  const keysByElement = new WeakMap<Element, K>()
  let observer: ResizeObserver | null = null

  function isExpanded(key: K) {
    return expandedKeys.value.includes(key)
  }

  function hasExpander(key: K) {
    return clampedKeys.value.includes(key) || isExpanded(key)
  }

  function measure(element: Element) {
    const key = keysByElement.get(element)
    // While expanded nothing is clipped; keep the last answer so the "show less" button stays.
    if (key === undefined || isExpanded(key)) return
    const clamped = element.scrollHeight > element.clientHeight + 1
    const listed = clampedKeys.value.includes(key)
    if (clamped && !listed) clampedKeys.value = [...clampedKeys.value, key]
    else if (!clamped && listed) clampedKeys.value = clampedKeys.value.filter(entry => entry !== key)
  }

  function observe(key: K, element: Element | null) {
    const previous = elements.get(key)
    if (previous === element) return
    if (previous) observer?.unobserve(previous)
    if (!element) {
      elements.delete(key)
      return
    }
    elements.set(key, element)
    keysByElement.set(element, key)
    if (typeof ResizeObserver === 'undefined') return
    observer ??= new ResizeObserver(entries => entries.forEach(entry => measure(entry.target)))
    observer.observe(element)
  }

  function toggle(key: K) {
    expandedKeys.value = isExpanded(key)
      ? expandedKeys.value.filter(entry => entry !== key)
      : [...expandedKeys.value, key]
  }

  onBeforeUnmount(() => {
    observer?.disconnect()
    observer = null
  })

  return { observe, toggle, isExpanded, hasExpander }
}
