import { permitNotifications, onLocalChange } from './browser'
import { policy } from '../core/monitor'
import { request, defaults, validateSettings, type Settings, type State } from '../core/api'
import { get, el, icons, clock, message, percent } from './shared'
const input = (key: string) => get<HTMLInputElement>(key)
const form = get<HTMLFormElement>('prefs'),
  notice = get('notice')
const nums = ['ram', 'cpu', 'idleMinutes'] as const
const flags = ['auto', 'notifications', 'history'] as const
const domains = ['allowed', 'exclusions'] as const
let dirty = false
function populate(s: Settings) {
  for (const k of nums) input(k).value = String(s[k])
  for (const k of flags) input(k).checked = s[k]
  for (const k of domains) input(k).value = s[k].join('\n')
}
function values() {
  const s = { ...defaults }
  for (const k of nums) s[k] = input(k).valueAsNumber
  for (const k of flags) s[k] = input(k).checked
  for (const k of domains)
    s[k] = input(k)
      .value.split(/[\s,]+/)
      .filter(Boolean)
  if (s.auto && !s.allowed.length) throw Error('Для автовыгрузки укажите разрешённые сайты.')
  return validateSettings(s)
}
function graph(s: State) {
  const rows = s.history.filter((r) => r.type === 'sample')
  const ctx = get<HTMLCanvasElement>('chart').getContext('2d')!
  ctx.clearRect(0, 0, 1200, 340)
  ctx.font = '22px system-ui'
  ctx.fillStyle = '#606884'
  for (const n of [0, 25, 50, 75, 100]) {
    const y = 320 - 3 * n
    ctx.fillText(n + '%', 0, y + 7)
    ctx.fillRect(80, y, 1110, 0.5)
  }
  const start = rows[0]?.at,
    end = rows.at(-1)?.at
  get('range').textContent = start && end ? clock(start) + ' – ' + clock(end) : 'Пока нет замеров'
  for (const key of ['ram', 'cpu'] as const) {
    ctx.strokeStyle = ctx.fillStyle = key === 'ram' ? '#305cf6' : '#b54283'
    ctx.lineWidth = 4
    let prev = 0
    ctx.beginPath()
    for (const r of rows) {
      const n = r[key]
      if (n === null) {
        prev = 0
        continue
      }
      const x = 82 + (1100 * (r.at - start)) / Math.max(1, (end ?? start) - start),
        y = 320 - 3 * n
      if (prev && r.at - prev <= policy.maxGap) ctx.lineTo(x, y)
      else ctx.moveTo(x, y)
      ctx.fillRect(x - 2, y - 2, 4, 4)
      prev = r.at
    }
    ctx.stroke()
  }
  get('retention').textContent =
    (s.settings.history
      ? 'До ' + policy.historyLimit + ' записей за последние сутки.'
      : 'Запись отключена.') + ' Разрывы на графике означают пропуски замеров.'
  const events = get('events'),
    samples = get('samples')
  events.replaceChildren()
  samples.replaceChildren()
  for (const r of [...s.history].reverse()) {
    const line = el('div', '', 'entry')
    line.append(el('span', clock(r.at)))
    if (r.type === 'sample') {
      line.append(el('span', 'Память ' + percent(r.ram)), el('span', 'CPU ' + percent(r.cpu)))
      samples.append(line)
    } else {
      line.append(
        el('strong', r.type === 'auto' ? 'Авто' : 'Вручную'),
        el(
          'span',
          'Выгружено ' + r.success + ' · Пропущено ' + r.skipped + ' · Ошибок ' + r.failed,
        ),
      )
      events.append(line)
    }
  }
  for (const node of [events, samples])
    if (!node.children.length) node.append(el('p', 'Записей пока нет'))
}
let stale = false
let expected: Settings | undefined
async function show() {
  const log = location.hash === '#history'
  get('log').hidden = !log
  form.hidden = log
  document
    .querySelectorAll('a')
    .forEach((a) => a.classList.toggle('active', a.hash === (log ? '#history' : '#settings')))
  try {
    const s = await request({ type: 'state' })
    if (log) graph(s)
    else if (!dirty) {
      expected = s.settings
      populate(s.settings)
      stale = false
    }
  } catch (e) {
    notice.textContent = message(e)
  }
}
form.oninput = () => {
  dirty = true
  notice.textContent = 'Изменения не сохранены'
}
get('reset').onclick = () => {
  populate(defaults)
  dirty = true
  notice.textContent = 'Чтобы применить сброс, нажмите «Сохранить».'
}
form.onsubmit = async (e) => {
  e.preventDefault()
  try {
    const settings = values()
    if (settings.notifications && !(await permitNotifications())) {
      input('notifications').checked = false
      throw Error('Уведомления не разрешены. Сохраните остальные изменения ещё раз.')
    }
    if (!expected || stale)
      throw Error('Настройки изменились в другом окне. Обновите страницу перед сохранением.')
    form.inert = true
    const s = await request({ type: 'save', settings, expected })
    expected = s.settings
    dirty = false
    stale = false
    populate(s.settings)
    notice.textContent = 'Настройки сохранены'
  } catch (err) {
    notice.textContent = message(err)
  } finally {
    form.inert = false
  }
}
get('clear').onclick = async () => {
  if (!confirm('Удалить все замеры и события выгрузки?')) return
  try {
    graph(await request({ type: 'clear' }))
    notice.textContent = 'История очищена'
  } catch (e) {
    notice.textContent = message(e)
  }
}
onLocalChange((changes) => {
  if (changes.settings && !form.inert) {
    if (dirty) stale = true
    else void show()
  }
  if (changes.history && location.hash === '#history') void show()
})
window.onhashchange = () => {
  notice.textContent = ''
  void show()
}
icons()
void show()
