import { activate } from '../src/core/activity'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaults, validateSettings, type Candidate, type HistoryEntry } from '../src/core/api'
import { canAct, cpuUsage, measure, policy, retain, stale } from '../src/core/monitor'
import { candidates, inspect } from '../src/core/tabs'
import { handle, invalidate, poll, start } from '../src/core/browser'

const now = 1700000000000
const tab = {
  id: 1,
  windowId: 1,
  url: 'https://news.example.com/a',
  title: 'Private title',
  active: false,
  incognito: false,
  pinned: false,
  audible: false,
  autoDiscardable: true,
  discarded: false,
  status: 'complete' as const,
  lastAccessed: now - 3600000,
}
const auto = { ...defaults, auto: true, allowed: ['example.com'], notifications: true }
const ram = { capacity: 100, availableCapacity: 10 }
function counters(n: number, idle = 15) {
  return [{ total: n * 100, idle: n * idle }]
}

describe('settings and eligibility', () => {
  it('fills missing fields and normalizes domains', () => {
    expect(validateSettings({})).toEqual(defaults)
    expect(defaults.auto).toBe(false)
    expect(validateSettings({ allowed: ['Example.COM.', 'example.com'] }).allowed).toEqual([
      'example.com',
    ])
    for (const bad of [
      { auto: 1 },
      { history: 'yes' },
      { idleMinutes: -1 },
      { ram: 101 },
      { cpu: 0 },
      { allowed: ['https://example.com'] },
      { exclusions: [null] },
    ]) {
      expect(() => validateSettings(bad)).toThrow()
    }
  })
  it('requires complete eligibility data', () => {
    for (const change of [
      { active: true },
      { pinned: true },
      { splitViewId: 0 },
      { audible: true },
      { discarded: true },
      { autoDiscardable: false },
      { pendingUrl: 'https://example.org' },
      { status: 'loading' as const },
      { url: 'chrome://version' },
      { url: 'file:///test' },
      { incognito: true },
      { lastAccessed: 0 },
      { lastAccessed: now },
      { id: -1 },
    ]) {
      expect(typeof inspect({ ...tab, ...change }, auto, now, true)).toBe('string')
    }
    for (const key of [
      'active',
      'pinned',
      'url',
      'audible',
      'discarded',
      'autoDiscardable',
      'status',
      'lastAccessed',
      'id',
      'incognito',
    ]) {
      expect(typeof inspect({ ...tab, [key]: undefined }, auto, now, true)).toBe('string')
    }
  })
  it('matches exact hosts and subdomains, prioritizes exclusions, ranks oldest first', () => {
    const all = [
      tab,
      { ...tab, id: 2, url: 'https://example.com', lastAccessed: now - 7200000 },
      { ...tab, id: 3, url: 'https://badexample.com' },
    ]
    expect(candidates(all, auto, now, true).map((x) => x.id)).toEqual([2, 1])
    expect(candidates(all, { ...auto, exclusions: ['example.com'] }, now, true)).toEqual([])
    expect(candidates(all, { ...auto, exclusions: ['example.com'] }, now).map((x) => x.id)).toEqual(
      [3],
    )
    expect(candidates(all, defaults, now, true)).toEqual([])
  })
})

describe('system samples', () => {
  it('weights cores by elapsed counters and rejects missing/reset intervals', () => {
    const before = [...counters(1), ...counters(1)]
    expect(
      cpuUsage(before, [
        { total: 200, idle: 115 },
        { total: 400, idle: 15 },
      ]),
    ).toBe(75)
    for (const after of [null, before, counters(2), [...counters(0), ...counters(3)]])
      expect(cpuUsage(before, after)).toBeNull()
  })
  it('distinguishes spikes, confirmation, hysteresis, gaps and recovery', () => {
    const first = measure(undefined, auto, now, ram, counters(1, 60))
    expect(first.sample).toMatchObject({
      status: 'first',
      ram: 90,
      cpu: null,
      available: 10,
      level: 'elevated',
    })
    const read = (n: number, prev: typeof first, availableCapacity: number) =>
      measure(
        prev,
        auto,
        now + n * 30000,
        { capacity: 100, availableCapacity },
        counters(n + 1, 60),
      )
    expect(read(1, first, 11).sample.level).toBe('normal')
    const high = read(2, first, 10)
    expect(high.sample.level).toBe('high')
    expect(read(3, high, 15).sample.level).toBe('high')
    expect(read(3, high, 16).sample.level).toBe('normal')
    expect(read(6, high, 10).sample).toMatchObject({ status: 'gap', cpu: null, level: 'elevated' })
    expect(stale(now, now + policy.maxGap + 1)).toBe(true)
    expect(canAct(high, auto, now + 60000)).toBe(true)
    expect(canAct(high, defaults, now + 60000)).toBe(false)
    expect(canAct(high, auto, now + 160000)).toBe(false)
    const lost = measure(high, auto, now + 90000, ram, null)
    expect(lost.sample.status).toBe('error')
    expect(canAct(lost, auto, now + 90000)).toBe(false)
  })
  it('never acts on CPU alone', () => {
    let m = measure(undefined, auto, now, { ...ram, availableCapacity: 80 }, counters(1))
    for (let n = 1; n <= 3; n++)
      m = measure(m, auto, now + n * 30000, { ...ram, availableCapacity: 80 }, counters(n + 1))
    expect(m.sample).toMatchObject({ level: 'high', source: 'CPU', cpu: 85 })
    expect(canAct(m, auto, m.sample.at)).toBe(false)
  })
  it('bounds local history by age and count', () => {
    const row: HistoryEntry = { at: now, type: 'manual', success: 1, skipped: 0, failed: 0 }
    expect(retain(Array(600).fill(row), now)).toHaveLength(500)
    expect(retain([row], now + policy.historyAge)).toEqual([])
  })
})

function browser() {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  const data: Record<string, unknown> = { settings: auto }
  const all = Array.from({ length: 6 }, (_, i) => ({ ...tab, id: i + 1 }))
  const get = vi.fn(async (id: number) => all[id - 1])
  const discard = vi.fn(async (id: number) => ({ id, discarded: true }))
  const create = vi.fn()
  const notify = vi.fn()
  const contains = vi.fn(async () => true)
  const memory = vi.fn(async () => ram)
  const alarms = { get: async () => (create.mock.calls.length ? {} : undefined), create }
  const session: Record<string, number> = Object.fromEntries(
    all.map((tab) => ['idle:' + tab.id, tab.lastAccessed]),
  )
  const storage = {
    session: {
      get: async (key: string | null) => (key === null ? { ...session } : { [key]: session[key] }),
      set: async (values: Record<string, number>) => {
        Object.assign(session, values)
      },
      remove: async (keys: string[]) => {
        for (const key of keys) delete session[key]
      },
    },
    local: {
      get: async (key: string) => structuredClone({ [key]: data[key] }),
      set: async (values: object) => {
        Object.assign(data, structuredClone(values))
      },
      remove: async (key: string) => {
        delete data[key]
      },
    },
  }
  vi.stubGlobal('chrome', {
    storage,
    alarms,
    tabs: {
      get,
      query: async () => all,
      discard,
      onActivated: { addListener: vi.fn() },
      onCreated: { addListener: vi.fn() },
      onRemoved: { addListener: vi.fn() },
    },
    windows: { get: async () => ({ type: 'normal' }) },
    system: {
      memory: { getInfo: memory },
      cpu: {
        getInfo: async () => ({
          processors: [{ usage: counters(1 + (Date.now() - now) / 30000, 60)[0] }],
        }),
      },
    },
    permissions: { contains },
    notifications: { create: notify },
    action: { setTitle: vi.fn(), setBadgeText: vi.fn(), setBadgeBackgroundColor: vi.fn() },
  })
  return { session, data, all, get, discard, notify, create, contains, memory }
}
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
async function tick(n = 1) {
  for (let i = 0; i < n; i++) {
    vi.advanceTimersByTime(30000)
    await poll()
  }
}

describe('worker', () => {
  it('counts from departure, not activation, even after long foreground use', async () => {
    const { all, session, discard } = browser()
    const original = (await handle({ type: 'state' })).candidates[0]
    all[0].active = true
    await start()
    vi.advanceTimersByTime(3600000)
    all[0].active = false
    all[1].active = true
    await activate({ tabId: 2, windowId: 1 })
    delete session['idle:3']
    const state = await handle({ type: 'discard', tabs: [original] })
    expect(state.results[0].status).toBe('skipped')
    expect(state.candidates.map((item) => item.id)).toEqual([4, 5, 6])
    expect(discard).not.toHaveBeenCalled()
    const zero = await handle({
      type: 'save',
      expected: auto,
      settings: { ...auto, idleMinutes: 0 },
    })
    expect(zero.candidates.find((item) => item.id === 1)?.idleMinutes).toBe(0)
    vi.advanceTimersByTime(1800000)
    const later = await handle({ type: 'save', expected: zero.settings, settings: auto })
    expect(later.candidates.find((item) => item.id === 1)?.idleMinutes).toBe(30)
  })
  it('reports the requested id once when Chrome replaces the discarded tab', async () => {
    const { discard } = browser()
    const [selected] = (await handle({ type: 'state' })).candidates
    discard.mockResolvedValueOnce({ id: 99, discarded: true })
    const state = await handle({ type: 'discard', tabs: [selected] })
    expect(discard.mock.calls).toEqual([[selected.id]])
    expect(state.results).toMatchObject([{ id: selected.id, status: 'success' }])
    expect(state.history).toMatchObject([{ success: 1, failed: 0 }])
  })
  it('rechecks selections and reports partial failures without persisting tab data', async () => {
    const { all, discard, get } = browser()
    const selected = (await handle({ type: 'state' })).candidates
    all[0].active = true
    all[1].url += '?changed'
    get.mockImplementation(async (id) => {
      if (id === 3) throw Error()
      return all[id - 1]
    })
    discard.mockRejectedValueOnce(Error())
    const state = await handle({ type: 'discard', tabs: selected })
    expect(state.results.map((x) => x.status)).toEqual([
      'skipped',
      'skipped',
      'skipped',
      'failed',
      'success',
      'success',
    ])
    expect(discard.mock.calls).toEqual([[4], [5], [6]])
    expect(state.history).toEqual([{ type: 'manual', at: now, success: 2, failed: 1, skipped: 3 }])
  })
  it('rechecks settings before each action and fails closed on malformed input', async () => {
    const { data, discard } = browser()
    const selected = (await handle({ type: 'state' })).candidates
    discard.mockImplementationOnce(async (id) => {
      data.settings = { ...auto, exclusions: ['example.com'] }
      return { id, discarded: true }
    })
    await handle({ type: 'discard', tabs: selected })
    expect(discard).toHaveBeenCalledTimes(1)
    await expect(handle({ type: 'discard', tabs: [{} as Candidate] })).rejects.toThrow()
    await expect(handle({ type: 'bogus' } as never)).rejects.toThrow()
    await expect(
      handle({ type: 'save', expected: auto, settings: { ...auto, cpu: 999 } }),
    ).rejects.toThrow()
  })
  it('preserves new popup exclusions against stale options saves', async () => {
    browser()
    const { settings: expected } = await handle({ type: 'state' })
    const { settings: updated } = await handle({ type: 'exclude', domain: 'example.com' })
    await expect(handle({ type: 'save', settings: defaults } as never)).rejects.toThrow()
    await expect(handle({ type: 'save', settings: defaults, expected })).rejects.toThrow(
      'другом окне',
    )
    expect((await handle({ type: 'state' })).settings).toEqual(updated)
    expect(
      (await handle({ type: 'save', settings: defaults, expected: updated })).settings,
    ).toEqual(defaults)
  })
  it('invalidates queued automatic and manual discards when a save arrives', async () => {
    const { discard, all, data } = browser()
    await start()
    await tick()
    const selected = (await handle({ type: 'state' })).candidates
    vi.advanceTimersByTime(30000)
    const listen = vi.fn()
    const wake = vi.fn()
    const onAlarm = vi.fn()
    const url = 'chrome-extension://id/'
    Object.assign(chrome, {
      runtime: {
        id: 'id',
        getURL: () => url,
        onMessage: { addListener: listen },
        onInstalled: { addListener: vi.fn() },
        onStartup: { addListener: wake },
      },
      alarms: { ...chrome.alarms, onAlarm: { addListener: onAlarm } },
    })
    await import('../src/background')
    const send = (command: unknown) =>
      new Promise((resolve) => listen.mock.calls[0][0](command, { id: 'id', url }, resolve))
    let release!: () => void
    let blocked!: () => void
    const entered = new Promise<void>((resolve) => {
      blocked = resolve
    })
    const pause = new Promise<void>((resolve) => {
      release = resolve
    })
    Object.assign(chrome.tabs, {
      query: async () => {
        blocked()
        await pause
        return all
      },
    })
    const state = send({ type: 'state' })
    await entered
    onAlarm.mock.calls[0][0]({ name: 'vitals' })
    wake.mock.calls[0][0]()
    const manual = send({ type: 'discard', tabs: selected.slice(0, 1) })
    const save = send({ type: 'save', expected: auto, settings: { ...auto, auto: false } })
    release()
    await Promise.all([state, manual, save])
    expect(data.settings).toMatchObject({ auto: false })
    expect(discard).not.toHaveBeenCalled()
    expect(await manual).toMatchObject({ results: [{ status: 'skipped' }] })
    await send({ type: 'discard', tabs: selected.slice(0, 1) })
    expect(discard).toHaveBeenCalledTimes(1)
  })
  it('persists alarm, episode budget and notification across worker wakes', async () => {
    const { create, discard, notify, memory } = browser()
    await start()
    await tick(2)
    await start()
    expect(create).toHaveBeenCalledTimes(1)
    expect(discard).toHaveBeenCalledTimes(1)
    await tick(3)
    expect(discard).toHaveBeenCalledTimes(1)
    await tick(12)
    expect(discard).toHaveBeenCalledTimes(3)
    expect(notify).toHaveBeenCalledTimes(1)
    memory.mockResolvedValueOnce({ ...ram, availableCapacity: 80 })
    await tick(4)
    expect(discard).toHaveBeenCalledTimes(4)
    expect(notify).toHaveBeenCalledTimes(2)
  })
  it('stops if settings change during selection, respects opt-out and denied notifications', async () => {
    const { discard, get, notify, contains } = browser()
    contains.mockResolvedValue(false)
    get.mockImplementationOnce(async () => {
      invalidate()
      return tab
    })
    await start()
    await tick(2)
    expect(notify).not.toHaveBeenCalled()
    await handle({
      type: 'save',
      expected: auto,
      settings: { ...auto, auto: false, history: false },
    })
    await handle({ type: 'exclude', domain: 'example.com' })
    await handle({ type: 'clear' })
    await tick(6)
    const state = await handle({ type: 'state' })
    expect(discard).not.toHaveBeenCalled()
    expect(state.history).toEqual([])
    expect(state.settings.exclusions).toEqual(['example.com'])
    expect(state.sample.level).toBe('high')
  })
})
