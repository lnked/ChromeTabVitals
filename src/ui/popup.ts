import { openSettings, openHistory, favicon } from './browser'
import { request, type State, type Candidate, type Sample, type Command } from '../core/api'
import { get, el, icons, clock, percent, message } from './shared'

const all = get<HTMLInputElement>('all'),
  action = get<HTMLButtonElement>('discard')
const dialog = get<HTMLDialogElement>('confirm'),
  list = get('list'),
  notice = get('notice')
const selected = new Map<number, Candidate>()
const plural = new Intl.PluralRules('ru')
const tabs = (n: number, acc = false) =>
  n +
  ' ' +
  (({ one: acc ? 'вкладку' : 'вкладка', few: 'вкладки' } as Record<string, string>)[
    plural.select(n)
  ] ?? 'вкладок')
const size = (n: number) => (n / 2 ** 30).toLocaleString('ru', { maximumFractionDigits: 1 })
let busy = false
let candidates: Candidate[] = []
get('settings').onclick = openSettings
get('history').onclick = openHistory
function metrics(s: Sample) {
  const missing = s.status === 'stale'
  const label = {
    first: 'Первый замер',
    stale: 'Данные устарели',
    error: 'Ошибка измерения',
    gap: 'Замеры возобновлены',
    ok: 'Обновлено',
  }
  get('time').textContent = label[s.status] + ' · ' + clock(s.at)
  get('monitor').className = missing ? 'unknown' : s.level
  get('level').textContent = {
    unknown: 'Ожидаем данные',
    normal: 'Нагрузка в норме',
    elevated: 'Нагрузка повышена',
    high:
      s.source === 'RAM'
        ? 'Мало свободной памяти'
        : s.source === 'CPU'
          ? 'Высокая нагрузка на CPU'
          : 'Высокая нагрузка',
  }[s.level]
  get('ram').textContent = missing ? '—' : percent(s.ram)
  get('cpu').textContent = missing ? '—' : percent(s.cpu)
  get('free').textContent =
    !missing && s.available !== null && s.capacity
      ? 'Свободно ' + size(s.available) + ' из ' + size(s.capacity) + ' ГБ'
      : ''
}
function sync() {
  const n = selected.size
  all.checked = n > 0 && n === candidates.length
  all.indeterminate = n > 0 && !all.checked
  all.disabled = busy || !candidates.length
  action.disabled = busy || !n
  action.textContent = busy ? 'Обновляем…' : n ? 'Выгрузить ' + tabs(n, true) : 'Выгрузить вкладки'
  for (const box of list.querySelectorAll<HTMLInputElement>('input'))
    box.checked = selected.has(Number(box.value))
}
function ask(question: string, warning: string, yes: string, command: Command) {
  if (busy || dialog.open) return
  get('question').textContent = question
  get('warning').textContent = warning
  get('yes').textContent = yes
  dialog.returnValue = ''
  dialog.onclose = () => {
    if (dialog.returnValue === 'yes') void load(command)
  }
  dialog.showModal()
}
function row(c: Candidate) {
  const wrap = el('div', '', 'row'),
    label = el('label'),
    img = el('img')
  img.src = favicon(c.url)
  img.alt = ''
  const title = el('span', '', 'title')
  title.append(el('strong', c.title), el('small', c.domain))
  title.title = c.title
  const check = el('input')
  check.type = 'checkbox'
  check.value = String(c.id)
  check.onchange = () => {
    if (check.checked) selected.set(c.id, c)
    else selected.delete(c.id)
    sync()
  }
  const t = c.idleMinutes
  label.append(
    img,
    title,
    el('small', t >= 60 ? Math.floor(t / 60) + ' ч ' + (t % 60) + ' мин' : t + ' мин'),
    check,
  )
  const exclude = el('button')
  exclude.title = 'Исключить ' + c.domain
  exclude.setAttribute('aria-label', exclude.title)
  const icon = el('i')
  icon.dataset.lucide = 'shield-plus'
  exclude.append(icon)
  exclude.onclick = () =>
    ask(
      exclude.title + '?',
      'Домен и его поддомены будут защищены от ручной и автоматической выгрузки.',
      'Исключить',
      { type: 'exclude', domain: c.domain },
    )
  wrap.append(label, exclude)
  return wrap
}
function render(s: State) {
  metrics(s.sample)
  get('total').textContent = 'Открыто ' + tabs(s.total)
  get('count').textContent = String(s.candidates.length)
  candidates = s.candidates
  for (const [id, c] of selected)
    if (!candidates.some((v) => v.id === id && v.url === c.url)) selected.delete(id)
  const groups = new Map<string, Candidate[]>()
  for (const c of candidates) {
    if (!groups.has(c.domain)) groups.set(c.domain, [])
    groups.get(c.domain)!.push(c)
  }
  const position = list.scrollTop
  const focused = document.activeElement
  const focusKey =
    focused instanceof HTMLInputElement && list.contains(focused) ? focused.value : null
  list.replaceChildren()
  for (const [domain, group] of groups) {
    if (group.length > 1) list.append(el('div', domain + ' · ' + group.length, 'group'))
    list.append(...group.map(row))
  }
  if (!candidates.length) {
    list.append(
      el('strong', 'Нет вкладок для выгрузки'),
      el(
        'p',
        'Защищённые и активные вкладки скрыты. Минимальное время бездействия — ' +
          s.settings.idleMinutes +
          ' мин.',
      ),
    )
  }
  list.scrollTop = position
  if (focusKey)
    list
      .querySelector<HTMLInputElement>('input[value="' + focusKey + '"]')
      ?.focus({ preventScroll: true })
  icons()
}
async function load(command: Command) {
  if (busy || dialog.open) return
  busy = true
  sync()
  list.inert = true
  try {
    const s = await request(command)
    if (command.type === 'discard') {
      selected.clear()
      const count = (status: string) => s.results.filter((r) => r.status === status).length
      const summary =
        'Выгружено ' +
        count('success') +
        ' · Пропущено ' +
        count('skipped') +
        ' · Ошибок ' +
        count('failed')
      notice.textContent = summary
      const errors = s.results.filter((r) => r.status !== 'success')
      if (errors.length) {
        const details = el('details')
        details.append(el('summary', summary))
        for (const r of errors)
          details.append(
            el('p', (command.tabs.find((t) => t.id === r.id)?.title ?? r.id) + ' — ' + r.reason),
          )
        notice.replaceChildren(details)
      }
    } else if (command.type === 'exclude')
      notice.textContent = command.domain + ' добавлен в исключения'
    render(s)
  } catch (e) {
    notice.textContent = message(e)
  } finally {
    busy = false
    list.inert = false
    sync()
  }
}
all.onchange = () => {
  selected.clear()
  if (all.checked) for (const c of candidates) selected.set(c.id, c)
  sync()
}
action.onclick = () =>
  ask(
    'Выгрузить ' + tabs(selected.size, true) + '?',
    'При возвращении страницы загрузятся заново. Несохранённые данные могут быть потеряны, а звонки — прерваны.',
    'Выгрузить',
    { type: 'discard', tabs: [...selected.values()] },
  )
icons()
void load({ type: 'state' })
setInterval(() => {
  if (!busy && !dialog.open)
    request({ type: 'state' })
      .then((s) => {
        if (busy || dialog.open) return
        render(s)
        sync()
      })
      .catch((e) => {
        notice.textContent = message(e)
      })
}, 15000)
