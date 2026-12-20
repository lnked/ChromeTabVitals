export const openSettings = () => chrome.runtime.openOptionsPage()
export const openHistory = () =>
  chrome.tabs.create({ url: chrome.runtime.getURL('options.html#history') })
export const favicon = (url: string) =>
  chrome.runtime.getURL('_favicon/?size=32&pageUrl=' + encodeURIComponent(url))
export const permitNotifications = () =>
  chrome.permissions.request({ permissions: ['notifications'] })
export function onLocalChange(
  listener: (changes: Record<string, chrome.storage.StorageChange>) => void,
) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local') listener(changes)
  })
}
