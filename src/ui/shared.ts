import './style.css'
import { createIcons, Settings, History, Activity, Info, ShieldPlus, Trash2 } from 'lucide'
export const icons = () =>
  createIcons({ icons: { Settings, History, Activity, Info, ShieldPlus, Trash2 } })
export function get<T extends HTMLElement = HTMLElement>(id: string) {
  return document.getElementById(id) as T
}
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = '') {
  const e = document.createElement(tag)
  e.textContent = text
  e.className = cls
  return e
}
export const clock = (at: number) => new Date(at).toLocaleTimeString('ru-RU')
export const percent = (n: number | null) => (n === null ? '—' : Math.round(n) + '%')
export const message = (e: unknown) =>
  e instanceof Error ? e.message : 'Не удалось получить данные'
