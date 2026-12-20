// Chrome's lastAccessed marks activation, not departure. Session storage survives
// worker suspension and contains only tab/window IDs and timestamps.
const idleKey = (id: number) => 'idle:' + id
const activeKey = (windowId: number) => 'active:' + windowId

export async function activate({ tabId, windowId }: chrome.tabs.OnActivatedInfo) {
  const key = activeKey(windowId)
  const previous = (await chrome.storage.session.get(key))[key]
  const changes: Record<string, number> = { [key]: tabId, [idleKey(tabId)]: 0 }
  if (typeof previous === 'number' && previous !== tabId) changes[idleKey(previous)] = Date.now()
  await chrome.storage.session.set(changes)
}

export async function created(tab: chrome.tabs.Tab) {
  if (tab.id !== undefined && !tab.active)
    await chrome.storage.session.set({ [idleKey(tab.id)]: Date.now() })
}

export async function removed(id: number, info: chrome.tabs.OnRemovedInfo) {
  const keys = [idleKey(id)]
  if (info.isWindowClosing) keys.push(activeKey(info.windowId))
  await chrome.storage.session.remove(keys)
}

function observed(tab: chrome.tabs.Tab, since: unknown, now: number) {
  // Unknown durations start at zero. Never give credit for unobserved time.
  const start = typeof since === 'number' && since > 0 && since <= now ? since : now
  return { ...tab, lastAccessed: Math.max(tab.lastAccessed || 0, start) }
}

export async function tabs() {
  const [all, session] = await Promise.all([
    chrome.tabs.query({ windowType: 'normal' }),
    chrome.storage.session.get(null),
  ])
  const changes: Record<string, number> = {}
  const now = Date.now()
  const result = all.map((tab) => {
    if (tab.id === undefined) return tab
    const key = idleKey(tab.id)
    const since = session[key]
    if (tab.active) {
      if (session[activeKey(tab.windowId)] !== tab.id) changes[activeKey(tab.windowId)] = tab.id
      if (since !== 0) changes[key] = 0
    } else if (typeof since !== 'number' || since <= 0 || since > now) changes[key] = now
    return observed(tab, since, now)
  })
  if (Object.keys(changes).length) await chrome.storage.session.set(changes)
  return result
}

export async function latestTab(id: number) {
  const key = idleKey(id)
  const [tab, session] = await Promise.all([chrome.tabs.get(id), chrome.storage.session.get(key)])
  return observed(tab, session[key], Date.now())
}
