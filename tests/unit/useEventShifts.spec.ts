import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

vi.mock('~/composables/useAuth', () => ({ useAuth: () => ({ resolveFlag: (flag: boolean) => flag }) }))
vi.mock('~/composables/useI18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('~/composables/useToast', () => ({ useToast: () => ({ error: vi.fn(), success: vi.fn() }) }))

// Not a static import: tsconfig.tests.json knows no Nuxt auto-imports and would fail on the composable.
const { useEventShifts } = await vi.importActual<any>('~/composables/useEventShifts')

const apiFetch = vi.fn()

const newShift = {
  id: -1,
  name: 'Theke',
  description: '',
  startsAt: '2026-06-01T18:00',
  endsAt: '2026-06-01T20:00',
  requiredPeople: 2,
  memberIds: [],
  memberQuery: '',
}

beforeEach(() => {
  apiFetch.mockReset()
  vi.stubGlobal('ref', ref)
  vi.stubGlobal('apiFetch', apiFetch)
})

afterEach(() => { vi.unstubAllGlobals() })

describe('useEventShifts.saveShiftSlots', () => {
  it('saves the description of a new shift type together with the shift', async () => {
    apiFetch
      .mockResolvedValueOnce({ ok: true, shifts: [] })
      .mockResolvedValueOnce({ ok: true, typeDescriptions: { theke: 'Getränke ausgeben' } })
    const { saveShiftSlots, shiftTypeDescriptions, shiftSaving } = useEventShifts(ref(7))

    await saveShiftSlots([newShift], { theke: 'Getränke ausgeben' })

    expect(apiFetch.mock.calls.map(([url]) => url)).toEqual([
      '/api/events/7/shifts',
      '/api/events/7/shifts/type-descriptions',
    ])
    expect(apiFetch.mock.calls[1]![1].body).toEqual({ entries: { theke: 'Getränke ausgeben' } })
    expect(shiftTypeDescriptions.value).toEqual({ theke: 'Getränke ausgeben' })
    expect(shiftSaving.value).toBe(false)
  })

  it('does not save the description when the shift itself was rejected', async () => {
    apiFetch.mockResolvedValue({ ok: false, error: 'nope' })
    const { saveShiftSlots } = useEventShifts(ref(7))

    await saveShiftSlots([newShift], { theke: 'Getränke ausgeben' })

    expect(apiFetch.mock.calls.some(([url]) => String(url).endsWith('/type-descriptions'))).toBe(false)
  })
})
