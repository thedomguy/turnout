/** Settings window: browsers on/off and default, ordered rules with a URL tester, learned habits. */
const api = window.turnoutSettings

/** @type {{ id: number | null, match: string[], browser: string, profile: string }[]} */
let rules = []
/** @type {{ defaultBrowser: string, denylist: string[], menuBarIcon: boolean }} */
let settings = { defaultBrowser: '', denylist: [], menuBarIcon: true }
/** @type {{ name: string, icon: string }[]} */
let browsers = []
/** @type {{ domains: Record<string, Record<string, { hits: number, score: number, last_used?: string }>> }} */
let learned = { domains: {} }

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id))

/**
 * @param {string} tag
 * @param {Record<string, any>} [props]
 * @param {(Node | string | null | false)[]} children
 */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue
    if (k === 'class') el.className = v
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'value' || (k in el && typeof v !== 'string')) el[k] = v
    else el.setAttribute(k, v === true ? '' : v)
  }
  for (const c of children) if (c !== null && c !== false) el.append(c)
  return el
}

// ---- Status line ----

/** @type {ReturnType<typeof setTimeout> | undefined} */
let statusTimer
function showStatus(text, isError = false) {
  const el = $('status')
  clearTimeout(statusTimer)
  el.textContent = text
  el.className = `shrink-0 px-6 py-2 text-sm ${
    isError ? 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300' : 'text-neutral-500'
  }`
  if (!isError) statusTimer = setTimeout(() => el.classList.add('hidden'), 1500)
}

async function save(changes) {
  const r = await api.save(changes)
  if (r.error) {
    showStatus(r.error, true)
    if (r.reload) await load()
    return false
  }
  showStatus('Saved')
  return true
}

// ---- Tabs ----

for (const tab of document.querySelectorAll('[role=tab]')) {
  tab.addEventListener('click', () => {
    for (const t of document.querySelectorAll('[role=tab]')) {
      const on = t === tab
      t.setAttribute('aria-selected', String(on))
      $(`tab-${t.getAttribute('data-tab')}`).classList.toggle('hidden', !on)
    }
  })
}

// ---- Browsers ----

const isDenied = (name) => settings.denylist.some((d) => d.toLowerCase() === name.toLowerCase())

/** Browser names for a select: installed ones, plus extra (e.g. a configured one not installed). */
function browserOptions(select, current, { emptyLabel = '' } = {}) {
  select.replaceChildren()
  if (emptyLabel) select.append(h('option', { value: '' }, emptyLabel))
  const names = browsers.map((b) => b.name)
  if (current && !names.includes(current)) names.unshift(current)
  for (const n of names) select.append(h('option', { value: n }, n))
  select.value = current
}

function renderBrowsers() {
  browserOptions($('default-browser'), settings.defaultBrowser, { emptyLabel: 'Ask with the picker' })

  $('browser-list').replaceChildren(
    ...browsers.map((b) =>
      h(
        'li',
        {},
        h(
          'label',
          { class: 'flex items-center gap-3 px-3 py-2' },
          h('input', {
            type: 'checkbox',
            class: 'size-4',
            checked: !isDenied(b.name),
            onchange: (e) => setDenied(b.name, !e.target.checked),
          }),
          b.icon ? h('img', { src: b.icon, alt: '', class: 'no-drag size-6' }) : h('span', { class: 'size-6' }),
          h('span', { class: 'grow' }, b.name),
        ),
      ),
    ),
  )

  const installed = new Set(browsers.map((b) => b.name.toLowerCase()))
  const others = settings.denylist.filter((d) => !installed.has(d.toLowerCase()))
  $('other-denied').classList.toggle('hidden', others.length === 0)
  $('other-denied-list').replaceChildren(
    ...others.map((d) =>
      h(
        'li',
        { class: 'card flex items-center gap-1 py-0.5 pl-2 pr-0.5' },
        d,
        h('button', { type: 'button', class: 'icon-btn size-5', 'aria-label': `Remove ${d} from the denylist`, onclick: () => setDenied(d, false) }, '×'),
      ),
    ),
  )

  /** @type {HTMLInputElement} */ ($('menubar')).checked = settings.menuBarIcon
}

async function setDenied(name, denied) {
  const denylist = settings.denylist.filter((d) => d.toLowerCase() !== name.toLowerCase())
  if (denied) denylist.push(name)
  if (await save({ denylist })) settings.denylist = denylist
  renderBrowsers()
}

$('default-browser').addEventListener('change', async (e) => {
  const defaultBrowser = /** @type {HTMLSelectElement} */ (e.target).value
  if (await save({ defaultBrowser })) settings.defaultBrowser = defaultBrowser
  renderBrowsers()
  void runTest()
})

$('menubar').addEventListener('change', async (e) => {
  const menuBarIcon = /** @type {HTMLInputElement} */ (e.target).checked
  if (await save({ menuBarIcon })) settings.menuBarIcon = menuBarIcon
  renderBrowsers()
})

$('open-config').addEventListener('click', () => api.openConfig())

// ---- Rules ----

const isComplete = (r) => r.match.length > 0 && r.browser !== ''

/** @type {ReturnType<typeof setTimeout> | undefined} */
let rulesTimer
function saveRulesSoon(delay = 600) {
  clearTimeout(rulesTimer)
  rulesTimer = setTimeout(saveRules, delay)
}

/** Saves the complete rules in order; an incomplete one stays here until it has a pattern and a browser. */
async function saveRules() {
  clearTimeout(rulesTimer)
  const complete = rules.filter(isComplete)
  const ok = await save({ handlers: complete.map(({ id, match, browser, profile }) => ({ id, match, browser, profile })) })
  if (!ok) return
  // ids now point at each rule's place in the saved file.
  complete.forEach((r, i) => (r.id = i))
  for (const r of rules) if (!isComplete(r)) r.id = null
  void runTest()
}

function renderRules() {
  $('rules').replaceChildren(...rules.map(ruleCard))
}

function ruleCard(rule, i) {
  const warning = h('p', { class: `text-amber-700 dark:text-amber-400 ${isComplete(rule) ? 'hidden' : ''}` }, 'Not saved until it has a pattern and a browser.')
  const update = () => warning.classList.toggle('hidden', isComplete(rule))

  const browser = h('select', {
    class: 'field w-full',
    onchange: (e) => {
      rule.browser = e.target.value
      update()
      saveRulesSoon(0)
    },
  })
  browserOptions(browser, rule.browser, { emptyLabel: rule.browser ? '' : 'Choose a browser' })

  const move = (to) => {
    rules.splice(to, 0, ...rules.splice(i, 1))
    renderRules()
    saveRulesSoon(0)
  }

  return h(
    'li',
    { class: 'card flex gap-3 p-3' },
    h('span', { class: 'w-5 pt-6 text-right tabular-nums text-neutral-400' }, String(i + 1)),
    h(
      'div',
      { class: 'grid grow grid-cols-2 gap-x-3 gap-y-2' },
      h(
        'label',
        { class: 'col-span-2 space-y-1' },
        h('span', { class: 'hint block' }, 'Patterns, one per line'),
        h('textarea', {
          class: 'field w-full resize-y font-mono',
          rows: Math.max(1, rule.match.length),
          value: rule.match.join('\n'),
          spellcheck: false,
          oninput: (e) => {
            rule.match = e.target.value.split('\n').map((l) => l.trim()).filter(Boolean)
            update()
            saveRulesSoon()
          },
        }),
      ),
      h('label', { class: 'space-y-1' }, h('span', { class: 'hint block' }, 'Browser'), browser),
      h(
        'label',
        { class: 'space-y-1' },
        h('span', { class: 'hint block' }, 'Profile'),
        h('input', {
          type: 'text',
          class: 'field w-full',
          placeholder: 'Optional',
          value: rule.profile,
          oninput: (e) => {
            rule.profile = e.target.value.trim()
            saveRulesSoon()
          },
        }),
      ),
      h('div', { class: 'col-span-2' }, warning),
    ),
    h(
      'div',
      { class: 'flex flex-col gap-1 pt-5' },
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Move up', disabled: i === 0, onclick: () => move(i - 1) }, '↑'),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Move down', disabled: i === rules.length - 1, onclick: () => move(i + 1) }, '↓'),
      h(
        'button',
        {
          type: 'button',
          class: 'icon-btn hover:text-red-600',
          'aria-label': 'Delete rule',
          onclick: () => {
            rules.splice(i, 1)
            renderRules()
            saveRulesSoon(0)
          },
        },
        '✕',
      ),
    ),
  )
}

$('add-rule').addEventListener('click', () => {
  rules.push({ id: null, match: [], browser: '', profile: '' })
  renderRules()
  /** @type {HTMLTextAreaElement | null} */ ($('rules').lastElementChild?.querySelector('textarea'))?.focus()
})

/** @type {ReturnType<typeof setTimeout> | undefined} */
let testTimer
$('test-url').addEventListener('input', () => {
  clearTimeout(testTimer)
  testTimer = setTimeout(runTest, 300)
})

/** Asks the router itself where the URL would go under the saved config. */
async function runTest() {
  const out = $('test-result')
  let url = /** @type {HTMLInputElement} */ ($('test-url')).value.trim()
  if (!url) {
    out.textContent = ''
    return
  }
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = `https://${url}`
  const r = await api.describe(url)
  out.replaceChildren()
  if (r.error) {
    out.append(h('span', { class: 'text-red-600 dark:text-red-400' }, r.error))
  } else if (r.picker) {
    out.append('Shows the picker: ', r.reason)
  } else {
    out.append('Opens in ', h('strong', { class: 'text-neutral-900 dark:text-white' }, r.browser), r.profile ? ` (${r.profile})` : '', `: ${r.reason}`)
  }
}

// ---- Learned ----

function renderLearned() {
  const filter = /** @type {HTMLInputElement} */ ($('learned-filter')).value.trim().toLowerCase()
  const rows = Object.entries(learned.domains || {})
    .map(([site, picks]) => {
      const list = Object.entries(picks).sort((a, b) => b[1].hits - a[1].hits)
      const last = list.map(([, p]) => p.last_used || '').sort().pop() || ''
      return { site, list, last }
    })
    .filter((r) => !filter || r.site.includes(filter) || r.list.some(([b]) => b.toLowerCase().includes(filter)))
    .sort((a, b) => b.last.localeCompare(a.last))

  $('learned').replaceChildren(
    ...rows.map((r) =>
      h(
        'tr',
        {},
        h('td', { class: 'px-3 py-2 font-mono' }, r.site),
        h('td', { class: 'px-3 py-2' }, r.list.map(([b, p]) => `${b} ${p.hits}`).join(' · ')),
        h('td', { class: 'px-3 py-2 text-neutral-500' }, r.last ? new Date(r.last).toLocaleDateString() : ''),
        h(
          'td',
          { class: 'px-3 py-2 text-right' },
          h('button', { type: 'button', class: 'btn', onclick: async () => setLearned(await api.learned({ forget: r.site })) }, 'Forget'),
        ),
      ),
    ),
  )
  $('learned-empty').classList.toggle('hidden', Object.keys(learned.domains || {}).length > 0)

  const inData = [...new Set(Object.values(learned.domains || {}).flatMap((p) => Object.keys(p)))].sort()
  const from = /** @type {HTMLSelectElement} */ ($('move-from'))
  const prevFrom = from.value
  from.replaceChildren(...inData.map((n) => h('option', { value: n }, n)))
  if (inData.includes(prevFrom)) from.value = prevFrom
  const to = /** @type {HTMLSelectElement} */ ($('move-to'))
  const prevTo = to.value
  browserOptions(to, '', {})
  if (prevTo) to.value = prevTo
  /** @type {HTMLButtonElement} */ ($('move')).disabled = inData.length === 0
}

function setLearned(data) {
  learned = data
  renderLearned()
  showStatus('Saved')
}

$('learned-filter').addEventListener('input', renderLearned)
$('move').addEventListener('click', async () => {
  const from = /** @type {HTMLSelectElement} */ ($('move-from')).value
  const to = /** @type {HTMLSelectElement} */ ($('move-to')).value
  if (from && to && from !== to) setLearned(await api.learned({ move: { from, to } }))
})

// ---- Load ----

async function load() {
  const data = await api.load()
  settings = data.settings
  rules = data.settings.handlers
  browsers = data.browsers
  learned = data.learned
  renderBrowsers()
  renderRules()
  renderLearned()
}

api.onChanged(async () => {
  await load()
  showStatus('router.yaml changed on disk; reloaded')
})

void load()
