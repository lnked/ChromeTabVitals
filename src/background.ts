import { activate, created, removed } from './core/activity'
import { alarm, handle, invalidate, poll, start, revision } from './core/browser'

let queue = Promise.resolve()
function enqueue(task: (version: number) => Promise<void>) {
  const version = revision
  queue = queue
    .then(() => task(version))
    .catch(() => console.warn('ChromeTabVitals · Не удалось обновить состояние'))
}

chrome.tabs.onActivated.addListener((info) => {
  invalidate()
  enqueue(() => activate(info))
})
chrome.tabs.onCreated.addListener((tab) => enqueue(() => created(tab)))
chrome.tabs.onRemoved.addListener((id, info) => enqueue(() => removed(id, info)))
chrome.runtime.onInstalled.addListener(() => enqueue(start))
chrome.runtime.onStartup.addListener(() => enqueue(start))
chrome.alarms.onAlarm.addListener((event) => {
  if (event.name === alarm) enqueue(poll)
})
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL('/')))
    return false
  if (message?.type === 'save' || message?.type === 'exclude') invalidate()
  enqueue(async (version) => {
    try {
      reply(await handle(message, version))
    } catch (error) {
      reply({ error: error instanceof Error ? error.message : 'Команда не выполнена.' })
    }
  })
  return true
})
