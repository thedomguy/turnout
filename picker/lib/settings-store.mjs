/**
 * What the settings window reads from and writes to router.yaml and frecency.json. Edits go
 * through the yaml Document API so comments and untouched rules stay exactly as the user wrote them.
 */
import { isMap, isScalar, isSeq, parseDocument } from 'yaml'

/**
 * @typedef {{ id: number | null, match: string[], browser: string, profile: string }} Rule
 * id is the rule's index in the router.yaml text it was read from; null for a rule added since.
 * @typedef {{ defaultBrowser: string, denylist: string[], menuBarIcon: boolean, handlers: Rule[] }} Settings
 */

/**
 * @param {string} text router.yaml contents
 * @returns {Settings}
 */
export function readSettings(text) {
  const js = parseDocument(text || '').toJS() || {}
  const handlers = Array.isArray(js.handlers) ? js.handlers : []
  return {
    defaultBrowser: js.defaultBrowser ? String(js.defaultBrowser) : '',
    denylist: Array.isArray(js.denylist) ? js.denylist.map(String) : [],
    menuBarIcon: js.menuBarIcon !== false,
    handlers: handlers.map((h, i) => ({
      id: i,
      match: [].concat(h?.match ?? []).map(String),
      browser: h?.browser ? String(h.browser) : '',
      profile: h?.profile ? String(h.profile) : '',
    })),
  }
}

/**
 * Applies the window's edits to router.yaml text. Only keys present in changes are touched.
 * @param {string} text
 * @param {Partial<Settings>} changes
 * @returns {string}
 */
export function applySettings(text, changes) {
  const doc = parseDocument(text || '')
  if (!isMap(doc.contents)) doc.contents = doc.createNode({})

  if ('defaultBrowser' in changes) {
    if (changes.defaultBrowser) doc.set('defaultBrowser', changes.defaultBrowser)
    else doc.delete('defaultBrowser')
  }
  // Absent means on, so only an explicit "off" is written.
  if ('menuBarIcon' in changes) {
    if (changes.menuBarIcon) doc.delete('menuBarIcon')
    else doc.set('menuBarIcon', false)
  }
  if (changes.denylist) setDenylist(doc, changes.denylist)
  if (changes.handlers) setHandlers(doc, changes.handlers)
  return doc.toString()
}

/** Keeps the existing entries' nodes (and their comments), drops removed ones, appends new ones. */
function setDenylist(doc, names) {
  const seq = doc.get('denylist', true)
  if (!isSeq(seq)) {
    doc.set('denylist', doc.createNode(names))
    return
  }
  const wanted = new Map(names.map((n) => [n.toLowerCase(), n]))
  seq.items = seq.items.filter((item) => {
    const key = String(isScalar(item) ? item.value : item).toLowerCase()
    return wanted.delete(key)
  })
  for (const n of wanted.values()) seq.items.push(doc.createNode(n))
}

/**
 * Rebuilds the handlers list in the new order. A rule read from this text keeps its node, so its
 * comments survive, and only fields that changed are rewritten.
 * @param {import('yaml').Document} doc
 * @param {Rule[]} rules
 */
function setHandlers(doc, rules) {
  const seq = doc.get('handlers', true)
  const old = isSeq(seq) ? seq.items : []
  const items = rules.map((r) => {
    const node = r.id !== null && isMap(old[r.id]) ? old[r.id] : doc.createNode({})
    const cur = node.toJSON() || {}
    const match = r.match.length === 1 ? r.match[0] : r.match
    if (JSON.stringify([].concat(cur.match ?? [])) !== JSON.stringify(r.match)) {
      node.set('match', doc.createNode(match))
    }
    if (cur.browser !== r.browser) node.set('browser', r.browser)
    if (!r.profile) node.delete('profile')
    else if (cur.profile !== r.profile) node.set('profile', r.profile)
    return node
  })
  if (isSeq(seq)) seq.items = items
  else doc.set('handlers', doc.createNode(items))
}

/**
 * @typedef {{ version: number, domains: Record<string, Record<string, { hits: number, score: number, last_used?: string }>> }} Frecency
 */

/** Drops everything learned for domain. */
export function forgetDomain(/** @type {Frecency} */ data, /** @type {string} */ domain) {
  delete data.domains?.[domain]
  return data
}

/** Moves every pick of browser from onto browser to, adding to what to already has. */
export function moveBrowser(/** @type {Frecency} */ data, /** @type {string} */ from, /** @type {string} */ to) {
  if (!from || !to || from === to) return data
  for (const picks of Object.values(data.domains || {})) {
    const f = picks[from]
    if (!f) continue
    const t = picks[to] || { hits: 0, score: 0 }
    picks[to] = {
      hits: (t.hits || 0) + (f.hits || 0),
      score: (t.score || 0) + (f.score || 0),
      last_used: [t.last_used || '', f.last_used || ''].sort().pop() || undefined,
    }
    delete picks[from]
  }
  return data
}
