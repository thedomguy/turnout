import assert from 'node:assert/strict'
import test from 'node:test'

import { applySettings, forgetDomain, moveBrowser, readSettings } from '../lib/settings-store.mjs'

const CONFIG = `# My policy
defaultBrowser: Search

handlers:
  - match: localhost
    browser: Dia
  - match:
      - github\\.com/thedomguy
      - cursor\\.com
    browser: Zen
  - match: dev.azure\\.com/IOM
    browser: Firefox
    profile: Work - Prima   # Firefox profile name

# Hide apps
denylist:
  - Figma
  - Arc

frecency:
  minHits: 2
`

test('reads rules, denylist and default browser', () => {
  const s = readSettings(CONFIG)
  assert.equal(s.defaultBrowser, 'Search')
  assert.deepEqual(s.denylist, ['Figma', 'Arc'])
  assert.equal(s.menuBarIcon, true)
  assert.deepEqual(s.handlers[1], { id: 1, match: ['github\\.com/thedomguy', 'cursor\\.com'], browser: 'Zen', profile: '' })
  assert.equal(s.handlers[2].profile, 'Work - Prima')
})

test('reordering and editing rules keeps comments and untouched text', () => {
  const s = readSettings(CONFIG)
  const [a, b, c] = s.handlers
  const out = applySettings(CONFIG, { handlers: [c, { ...a, browser: 'Brave Browser' }, b] })
  assert.match(out, /^# My policy/)
  assert.match(out, /profile: Work - Prima +# Firefox profile name/)
  assert.match(out, /# Hide apps/)
  assert.match(out, /minHits: 2/)
  const back = readSettings(out).handlers
  assert.deepEqual(back.map((r) => r.browser), ['Firefox', 'Brave Browser', 'Zen'])
  assert.deepEqual(back[2].match, ['github\\.com/thedomguy', 'cursor\\.com'])
})

test('adds and removes rules, and drops an emptied profile', () => {
  const s = readSettings(CONFIG)
  const out = applySettings(CONFIG, {
    handlers: [{ ...s.handlers[2], profile: '' }, { id: null, match: ['example\\.org'], browser: 'Safari', profile: '' }],
  })
  const back = readSettings(out).handlers
  assert.equal(back.length, 2)
  assert.equal(back[0].profile, '')
  assert.deepEqual(back[1], { id: 1, match: ['example\\.org'], browser: 'Safari', profile: '' })
})

test('toggles denylist entries without touching the rest', () => {
  const out = applySettings(CONFIG, { denylist: ['Figma', 'Brave Browser'] })
  assert.deepEqual(readSettings(out).denylist, ['Figma', 'Brave Browser'])
  assert.match(out, /# Hide apps\ndenylist:/)
})

test('an empty default browser means the picker; menu bar icon off is explicit', () => {
  const out = applySettings(CONFIG, { defaultBrowser: '', menuBarIcon: false })
  assert.doesNotMatch(out, /defaultBrowser/)
  assert.match(out, /menuBarIcon: false/)
  assert.doesNotMatch(applySettings(out, { menuBarIcon: true }), /menuBarIcon/)
})

test('creates a config from nothing', () => {
  const out = applySettings('', { defaultBrowser: 'Safari', denylist: ['Arc'] })
  assert.deepEqual(readSettings(out), { defaultBrowser: 'Safari', denylist: ['Arc'], menuBarIcon: true, handlers: [] })
})

test('moves one browser’s picks to another and forgets a domain', () => {
  const data = {
    version: 1,
    domains: {
      'microsoft.com': { Arc: { hits: 6, score: 6, last_used: '2026-12-03' }, Dia: { hits: 1, score: 1, last_used: '2026-12-01' } },
      'example.org': { Arc: { hits: 2, score: 2, last_used: '2026-11-01' } },
      'github.com': { Zen: { hits: 3, score: 3 } },
    },
  }
  moveBrowser(data, 'Arc', 'Dia')
  assert.deepEqual(data.domains['microsoft.com'], { Dia: { hits: 7, score: 7, last_used: '2026-12-03' } })
  assert.deepEqual(data.domains['example.org'], { Dia: { hits: 2, score: 2, last_used: '2026-11-01' } })
  forgetDomain(data, 'github.com')
  assert.deepEqual(Object.keys(data.domains), ['microsoft.com', 'example.org'])
})
