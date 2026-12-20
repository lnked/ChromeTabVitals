import type { Candidate, Settings } from './api'

type Tab = Partial<chrome.tabs.Tab>

function matches(host: string, rules: string[]) {
  return rules.some((domain) => host === domain || host.endsWith('.' + domain))
}

export function inspect(tab: Tab, s: Settings, now: number, automatic = false): Candidate | string {
  if (tab.id === undefined || tab.id < 0 || !tab.url || tab.incognito !== false)
    return 'Нет данных или приватное окно'
  if (tab.active !== false) return 'Активная вкладка'
  if (tab.splitViewId !== undefined && tab.splitViewId !== -1) return 'Разделённый экран'
  if (tab.pinned !== false) return 'Закреплена'
  if (tab.audible !== false) return 'Есть звук или статус неизвестен'
  if (tab.discarded !== false) return 'Уже выгружена'
  if (tab.status !== 'complete' || tab.pendingUrl) return 'Загружается'
  if (tab.autoDiscardable !== true) return 'Выгрузка запрещена'
  let page: URL
  try {
    page = new URL(tab.url)
  } catch {
    return 'Некорректный адрес'
  }
  if (!['http:', 'https:'].includes(page.protocol)) return 'Служебная страница'
  const domain = page.hostname.replace(/\.$/, '')
  if (!domain || domain.endsWith('.') || matches(domain, s.exclusions)) return 'В исключениях'
  if (automatic && (!s.auto || !matches(domain, s.allowed))) return 'Нет разрешения'
  if (!tab.lastAccessed || !Number.isFinite(tab.lastAccessed)) return 'Нет времени активности'
  const idleMinutes = Math.floor((now - tab.lastAccessed) / 60000)
  if (idleMinutes < s.idleMinutes) return 'Недавняя активность'
  return { id: tab.id, url: tab.url, domain, title: tab.title || domain, idleMinutes }
}

export function candidates(tabs: Tab[], s: Settings, now: number, automatic = false) {
  return tabs
    .map((tab) => inspect(tab, s, now, automatic))
    .filter((entry): entry is Candidate => typeof entry !== 'string')
    .sort((a, b) => b.idleMinutes - a.idleMinutes)
}
