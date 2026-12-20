import {
  defaults,
  validateSettings,
  type Candidate,
  type Command,
  type HistoryEntry,
  type Result,
  type Sample,
  type State,
} from './api'
import { canAct, measure, policy, retain, stale, summary, type Monitor } from './monitor'
import { candidates, inspect } from './tabs'
import { tabs, latestTab } from './activity'

export const alarm = 'vitals'

async function settings() {
  const data = await chrome.storage.local.get('settings')
  return validateSettings(data.settings === undefined ? defaults : data.settings)
}

async function monitor(): Promise<Monitor | undefined> {
  return (await chrome.storage.local.get('monitor')).monitor as Monitor | undefined
}

async function history(entry?: HistoryEntry) {
  const data = await chrome.storage.local.get('history')
  const rows: HistoryEntry[] = Array.isArray(data.history) ? data.history : []
  const kept = retain(entry ? [...rows, entry] : rows, Date.now())
  if (entry || kept.length !== rows.length) await chrome.storage.local.set({ history: kept })
  return kept
}

async function badge(sample: Sample) {
  const [text, color, title] = {
    normal: ['OK', '#047857', 'Норма'],
    elevated: ['↑', '#b45309', 'Повышенная нагрузка'],
    high: ['!', '#be123c', 'Высокая нагрузка'],
    unknown: ['?', '#475569', 'Нет полных данных'],
  }[sample.level]
  await Promise.all([
    chrome.action.setBadgeText({ text }),
    chrome.action.setBadgeBackgroundColor({ color }),
    chrome.action.setTitle({
      title: ['TabVitals', title, sample.source].filter(Boolean).join(' · '),
    }),
  ])
}

// An incoming settings write invalidates in-flight selections before it waits in the worker queue.
export let revision = 0
export function invalidate() {
  revision++
}

async function discardOne(candidate: Candidate, version: number, auto?: Monitor): Promise<Result> {
  const id = candidate.id
  const skip = (reason: string): Result => ({ id, status: 'skipped', reason })
  try {
    const tab = await chrome.tabs.get(id).catch(() => null)
    if (!tab || tab.id !== id) return skip('Вкладка недоступна')
    if (tab.url !== candidate.url) return skip('Адрес изменился')
    const window = await chrome.windows.get(tab.windowId)
    if (window.type !== 'normal') return skip('Необычное окно')
    // Refresh again after the asynchronous window check.
    const [current, latest] = await Promise.all([settings(), latestTab(id).catch(() => null)])
    if (
      !latest ||
      latest.id !== id ||
      latest.windowId !== tab.windowId ||
      latest.url !== candidate.url
    )
      return skip('Вкладка изменилась')
    const now = Date.now()
    const inspected = inspect(latest, current, now, !!auto)
    if (typeof inspected === 'string') return skip(inspected)
    if (version !== revision || (auto && !canAct(auto, current, now)))
      return skip('Условия изменились')
    const result = await chrome.tabs.discard(id)
    // Chrome can replace the selected tab with a discarded tab carrying a new ID.
    if (result?.discarded === true) return { id, status: 'success', reason: 'Выгружена' }
  } catch {
    /* Chrome may reject a discard even if the tab was eligible. */
  }
  return { id, status: 'failed', reason: 'Не удалось выгрузить' }
}

async function discard(selected: Candidate[], version: number, auto?: Monitor) {
  const results: Result[] = []
  for (const candidate of selected) results.push(await discardOne(candidate, version, auto))
  if ((await settings()).history)
    await history(summary(auto ? 'auto' : 'manual', results, Date.now()))
  return results
}

export async function poll(version = revision) {
  const [prev, s, memory, cpu] = await Promise.all([
    monitor(),
    settings(),
    chrome.system.memory.getInfo().catch(() => null),
    chrome.system.cpu.getInfo().catch(() => null),
  ])
  const at = Date.now()
  const cores = cpu?.processors.map(({ usage: { idle, total } }) => ({ idle, total })) ?? null
  const m = measure(prev, s, at, memory, cores)
  const notify = version === revision && s.notifications && m.sample.level === 'high' && !m.notified
  m.notified ||= notify
  await chrome.storage.local.set({ monitor: m })
  await badge(m.sample)
  await history(s.history ? { type: 'sample', ...m.sample } : undefined)
  if (notify && version === revision) {
    try {
      if (
        (await chrome.permissions.contains({ permissions: ['notifications'] })) &&
        version === revision
      ) {
        await chrome.notifications.create({
          type: 'basic',
          iconUrl: 'icon128.png',
          title: 'Высокая нагрузка',
          message: 'Системные показатели выше порога · ' + m.sample.source,
        })
      }
    } catch {
      /* Permission can be revoked while the worker is awake. */
    }
  }
  if (version !== revision || !canAct(m, s, Date.now())) return
  const [first] = candidates(await tabs(), s, Date.now(), true)
  if (!first || version !== revision) return
  // Reserve the attempt before invoking Chrome so a worker restart cannot replay it.
  await chrome.storage.local.set({
    monitor: { ...m, attempts: m.attempts + 1, lastAttempt: Date.now() },
  })
  await discard([first], version, m)
}

export async function start(version = revision) {
  if (!(await chrome.alarms.get(alarm))) {
    await chrome.alarms.create(alarm, { periodInMinutes: policy.intervalMinutes })
  }
  await tabs()
  const prev = await monitor()
  if (
    !prev ||
    Date.now() - prev.sample.at >= policy.intervalMinutes * 60000 ||
    Date.now() < prev.sample.at
  )
    await poll(version)
  else await badge(prev.sample)
}

export async function handle(command: Command, version = revision): Promise<State> {
  let results: Result[] = []
  switch (command.type) {
    case 'state':
      break
    case 'clear':
      await chrome.storage.local.remove('history')
      break
    case 'save': {
      const updated = validateSettings(command.settings)
      const expected = validateSettings(command.expected)
      if (JSON.stringify(expected) !== JSON.stringify(await settings())) {
        throw new Error(
          'Настройки изменились в другом окне. Обновите страницу и повторите изменения.',
        )
      }
      const prev = await monitor()
      if (prev && (prev.thresholds[0] !== updated.ram || prev.thresholds[1] !== updated.cpu)) {
        const { at, capacity, available } = prev.sample
        const fresh = measure(
          prev,
          updated,
          at,
          capacity && available !== null ? { capacity, availableCapacity: available } : null,
          prev.cores,
          prev.sample,
        )
        await chrome.storage.local.set({ settings: updated, monitor: fresh })
        if (!stale(at, Date.now())) await badge(fresh.sample)
      } else await chrome.storage.local.set({ settings: updated })
      break
    }
    case 'exclude': {
      const s = await settings()
      await chrome.storage.local.set({
        settings: validateSettings({ ...s, exclusions: [...s.exclusions, command.domain] }),
      })
      break
    }
    case 'discard': {
      if (
        !Array.isArray(command.tabs) ||
        !command.tabs.every(
          (tab) =>
            tab && Number.isSafeInteger(tab.id) && tab.id >= 0 && typeof tab.url === 'string',
        )
      ) {
        throw new Error('Проверьте выбор вкладок.')
      }
      results = await discard(command.tabs, version)
      break
    }
    default:
      throw new Error('Неизвестная команда.')
  }
  const [s, all, prev, rows] = await Promise.all([settings(), tabs(), monitor(), history()])
  const now = Date.now()
  const sample = prev?.sample ?? measure(undefined, s, now, null, null).sample
  if (stale(sample.at, now)) {
    sample.status = 'stale'
    sample.level = 'unknown'
    sample.source = ''
    await badge(sample)
  }
  return {
    settings: s,
    sample,
    candidates: candidates(all, s, now),
    total: all.length,
    history: rows,
    results,
  }
}
