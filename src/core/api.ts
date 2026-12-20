export interface Settings {
  ram: number
  cpu: number
  idleMinutes: number
  notifications: boolean
  auto: boolean
  history: boolean
  exclusions: string[]
  allowed: string[]
}

export const defaults: Settings = {
  ram: 90,
  cpu: 85,
  idleMinutes: 30,
  notifications: false,
  auto: false,
  history: true,
  exclusions: [],
  allowed: [],
}

export function domainName(input: string): string {
  const name = input.trim().toLowerCase().replace(/\.$/, '')
  if (/^[\p{L}\p{M}\p{N}.-]+$/u.test(name)) {
    try {
      const host = new URL('https://' + name).hostname
      if (
        host.length <= 253 &&
        host.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
      )
        return host
    } catch {
      /* Invalid host */
    }
  }
  throw new Error('Укажите домен без протокола, пути и порта.')
}

function domains(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new Error('Проверьте список доменов.')
  }
  return [...new Set(value.map(domainName))]
}

export function validateSettings(value: unknown): Settings {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Некорректные настройки.')
  }
  const s = { ...defaults, ...value }
  if (![s.ram, s.cpu].every((n) => Number.isInteger(n) && n >= 10 && n <= 100)) {
    throw new Error('Порог должен быть целым числом от 10 до 100%.')
  }
  if (!Number.isInteger(s.idleMinutes) || s.idleMinutes < 0 || s.idleMinutes > 10080) {
    throw new Error('Время бездействия должно быть целым числом от 0 до 10080 минут.')
  }
  if (![s.notifications, s.auto, s.history].every((v) => typeof v === 'boolean')) {
    throw new Error('Проверьте переключатели настроек.')
  }
  return {
    ram: s.ram,
    cpu: s.cpu,
    idleMinutes: s.idleMinutes,
    notifications: s.notifications,
    auto: s.auto,
    history: s.history,
    exclusions: domains(s.exclusions),
    allowed: domains(s.allowed),
  }
}

export interface Candidate {
  id: number
  url: string
  title: string
  domain: string
  idleMinutes: number
}
export interface Sample {
  at: number
  ram: number | null
  cpu: number | null
  available: number | null
  capacity: number | null
  level: 'normal' | 'elevated' | 'high' | 'unknown'
  source: string
  status: 'ok' | 'first' | 'error' | 'stale' | 'gap'
}
export interface Result {
  id: number
  status: 'success' | 'skipped' | 'failed'
  reason: string
}
export type HistoryEntry =
  | ({ type: 'sample' } & Sample)
  | { type: 'manual' | 'auto'; at: number; success: number; skipped: number; failed: number }
export interface State {
  settings: Settings
  sample: Sample
  candidates: Candidate[]
  total: number
  history: HistoryEntry[]
  results: Result[]
}
export type Command =
  | { type: 'state' | 'clear' }
  | { type: 'save'; settings: Settings; expected: Settings }
  | { type: 'exclude'; domain: string }
  | { type: 'discard'; tabs: Candidate[] }

export async function request(command: Command): Promise<State> {
  const reply: State | { error: string } = await chrome.runtime.sendMessage(command)
  if ('error' in reply) throw new Error(reply.error)
  return reply
}
