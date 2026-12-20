import type { Sample, Settings, HistoryEntry, Result } from './api'

export const policy = {
  intervalMinutes: 0.5,
  maxGap: 90000,
  sustain: 60000,
  recoveryPoints: 5,
  cooldown: 120000,
  maxAttempts: 3,
  historyAge: 86400000,
  historyLimit: 500,
}

type Counter = { idle: number; total: number }
type Memory = { capacity: number; availableCapacity: number }
interface Pressure {
  since: number
  high: boolean
}
export interface Monitor {
  sample: Sample
  cores: Counter[] | null
  ram: Pressure | null
  cpu: Pressure | null
  thresholds: [number, number]
  notified: boolean
  attempts: number
  lastAttempt: number | null
}

export function cpuUsage(before: Counter[] | null, after: Counter[] | null) {
  if (!before?.length || !after || before.length !== after.length) return null
  let idle = 0,
    total = 0
  for (const [i, core] of after.entries()) {
    const prev = before[i]!
    const dt = core.total - prev.total
    const di = core.idle - prev.idle
    if (!Number.isFinite(dt + di) || dt < 0 || di < 0 || di > dt) return null
    idle += di
    total += dt
  }
  return total > 0 ? ((total - idle) * 100) / total : null
}

function pressure(
  value: number | null,
  limit: number,
  prev: Pressure | null,
  at: number,
): Pressure | null {
  if (value === null || value < limit - policy.recoveryPoints) return null
  if (prev?.high) return prev
  if (value < limit) return null
  const since = prev?.since ?? at
  return { since, high: at - since >= policy.sustain }
}

export function stale(at: number, now: number) {
  return now < at || now - at > policy.maxGap
}

export function measure(
  prev: Monitor | undefined,
  s: Settings,
  at: number,
  memory: Memory | null,
  cores: Counter[] | null,
  reclassify?: Sample,
): Monitor {
  const gap = prev && stale(prev.sample.at, at)
  const ramValid =
    memory &&
    Number.isFinite(memory.capacity) &&
    memory.capacity > 0 &&
    memory.availableCapacity >= 0 &&
    memory.availableCapacity <= memory.capacity
  const ram =
    memory && ramValid
      ? (100 * (memory.capacity - memory.availableCapacity)) / memory.capacity
      : null
  const cpu = reclassify ? reclassify.cpu : cpuUsage(!gap && prev ? prev.cores : null, cores)
  const status = reclassify
    ? reclassify.status
    : ram === null || !cores?.length
      ? 'error'
      : !prev
        ? 'first'
        : gap || cpu === null
          ? 'gap'
          : 'ok'
  const r = pressure(ram, s.ram, !gap && prev?.thresholds[0] === s.ram ? prev.ram : null, at)
  const c = pressure(cpu, s.cpu, !gap && prev?.thresholds[1] === s.cpu ? prev.cpu : null, at)
  const high = r?.high || c?.high
  const level = high
    ? 'high'
    : r || c
      ? 'elevated'
      : ram === null || cpu === null
        ? 'unknown'
        : 'normal'
  const source = [r && 'RAM', c && 'CPU'].filter(Boolean).join(' + ')
  // Gaps stop confirmation, but cannot prove recovery or grant a fresh action budget.
  const recovered =
    !reclassify &&
    ram !== null &&
    ram < s.ram - policy.recoveryPoints &&
    cpu !== null &&
    cpu < s.cpu - policy.recoveryPoints
  return {
    sample: {
      at,
      ram,
      cpu,
      status,
      level,
      source,
      available: ramValid ? memory!.availableCapacity : null,
      capacity: ramValid ? memory!.capacity : null,
    },
    ram: r,
    cpu: c,
    cores,
    thresholds: [s.ram, s.cpu],
    notified: !recovered && !!prev?.notified,
    attempts: recovered ? 0 : (prev?.attempts ?? 0),
    lastAttempt: prev?.lastAttempt ?? null,
  }
}

export function canAct(m: Monitor, s: Settings, now: number) {
  return (
    s.auto &&
    !!m.ram?.high &&
    m.sample.status === 'ok' &&
    m.thresholds[0] === s.ram &&
    !stale(m.sample.at, now) &&
    m.attempts < policy.maxAttempts &&
    (m.lastAttempt === null || now - m.lastAttempt >= policy.cooldown)
  )
}

export function retain(entries: HistoryEntry[], now: number) {
  return entries
    .filter((e) => e.at <= now && now - e.at < policy.historyAge)
    .slice(-policy.historyLimit)
}

export function summary(type: 'manual' | 'auto', results: Result[], at: number): HistoryEntry {
  const counts = { type, at, success: 0, skipped: 0, failed: 0 }
  for (const item of results) counts[item.status]++
  return counts
}
