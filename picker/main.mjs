import { app, BrowserWindow, ipcMain, screen } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import os from 'node:os'
import net from 'node:net'
import { execFile } from 'node:child_process'
import yaml from 'js-yaml'

import { APPS_CONFIG } from './config/browser-apps.js'
import { getInstalledBrowserNames } from './lib/installed-browsers.mjs'
import { getIconsForApps } from './lib/app-icons.mjs'
import { denylisted } from './lib/denylist.mjs'
import { applySettings, forgetDomain, moveBrowser, readSettings } from './lib/settings-store.mjs'
import {
  DEFAULT_PICKER_HEIGHT,
  loadBrowserosaurusPrefs,
} from './lib/browserosaurus-prefs.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/** @type {BrowserWindow | null} */
let win = null
let pendingTargetUrl = ''

function routerConfigPath() {
  return path.join(os.homedir(), '.config', 'turnout', 'router.yaml')
}

function frecencyPath() {
  return path.join(os.homedir(), '.config', 'turnout', 'frecency.json')
}

function loadDenylist() {
  try {
    const raw = fs.readFileSync(routerConfigPath(), 'utf8')
    const doc = yaml.load(raw)
    if (doc && Array.isArray(doc.denylist)) return doc.denylist.map(String)
  } catch {
    /* missing config */
  }
  return []
}

function openBrowserApp(appName, url, isAlt, isShift) {
  const cfg = APPS_CONFIG[appName] || {}
  const convertedUrl = typeof cfg.convertUrl === 'function' ? cfg.convertUrl(url) : url
  const args = ['-a', appName]
  if (isAlt) args.push('--background')
  if (isShift && cfg.privateArg) {
    args.push('--new', '--args', cfg.privateArg)
  }
  args.push(convertedUrl)
  execFile('open', args, (err) => {
    if (err) console.error('open', err)
  })
}

/** @type {typeof import('tldts') | undefined} */
let tldts

/** tldts holds the whole public suffix list in memory, so it loads on the first pick only. */
async function etldPlusOne(urlStr) {
  tldts ??= await import('tldts')
  const d = tldts.getDomain(urlStr, { detectIp: false, mixedInputs: false })
  return d || ''
}

async function recordFrecency(urlStr, browserName) {
  const domain = await etldPlusOne(urlStr)
  if (!domain || !browserName) return

  const p = frecencyPath()
  let data = { version: 1, domains: {} }
  try {
    const raw = fs.readFileSync(p, 'utf8')
    data = JSON.parse(raw)
  } catch {
    /* new file */
  }
  if (!data.domains) data.domains = {}
  if (!data.domains[domain]) data.domains[domain] = {}
  const cur = data.domains[domain][browserName] || { hits: 0, score: 0 }
  cur.hits += 1
  cur.score += 1
  cur.last_used = new Date().toISOString()
  data.domains[domain][browserName] = cur
  data.version = 1

  const dir = path.dirname(p)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = `${p}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
  fs.renameSync(tmp, p)
}

function windowTitleForUrl(urlStr) {
  try {
    const u = new URL(urlStr)
    const h = u.hostname.replace(/^www\./i, '')
    return h ? `Turnout — ${h}` : 'Turnout'
  } catch {
    return 'Turnout'
  }
}

function placeWindowNearCursor(w) {
  if (!w) return
  const displayBounds = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds
  const displayEnd = {
    x: displayBounds.x + displayBounds.width,
    y: displayBounds.y + displayBounds.height,
  }
  const mousePoint = screen.getCursorScreenPoint()
  const b = w.getBounds()
  const nudge = { x: -125, y: -30 }
  let x = mousePoint.x + nudge.x
  let y = mousePoint.y + nudge.y
  if (x + b.width > displayEnd.x) x = displayEnd.x - b.width
  if (y + b.height > displayEnd.y) y = displayEnd.y - b.height
  w.setPosition(Math.round(x), Math.round(y), false)
}


/** @type {{ browsers: { name: string, hotCode: string | null }[], icons: Record<string, string> }} */
let browserCache = { browsers: [], icons: {} }
/** @type {Promise<void> | null} */
let refreshing = null
/** @type {Promise<void> | null} Settles once the current refresh has the browser list (icons may still be loading). */
let listing = null
let lastRefresh = 0
let rendererHasBrowsers = false
let pageLoaded = false
let quitting = false

// A rescan runs after a show, at most this often: enough to pick up a newly installed browser.
const REFRESH_INTERVAL_MS = 30_000

function browserCachePath() {
  return path.join(app.getPath('userData'), 'browsers.json')
}

/** The last browser list and icons, so a cold start shows the picker without `find` or file-icon. */
function loadBrowserCache() {
  try {
    const c = JSON.parse(fs.readFileSync(browserCachePath(), 'utf8'))
    if (Array.isArray(c.browsers) && c.icons && typeof c.icons === 'object') browserCache = c
  } catch {
    /* first run */
  }
}

function saveBrowserCache() {
  const p = browserCachePath()
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(`${p}.tmp`, JSON.stringify(browserCache), 'utf8')
    fs.renameSync(`${p}.tmp`, p)
  } catch (e) {
    console.error('save browser cache', e)
  }
}

function setBrowsers(next) {
  const changed = JSON.stringify(next) !== JSON.stringify(browserCache)
  if (changed) {
    browserCache = next
    saveBrowserCache()
  }
  if (changed || !rendererHasBrowsers) sendBrowsers()
}

/**
 * Rebuild the browser list (installed apps, denylist, Browserosaurus order/hotkeys), publish it,
 * then fetch icons: all of them with allIcons (once per launch, so app updates show), otherwise
 * only for browsers not cached yet. Runs at startup and in the background after a show, so
 * showing the picker never waits on `find` or file-icon.
 */
function refreshBrowsers({ allIcons = false } = {}) {
  if (refreshing) return refreshing
  lastRefresh = Date.now()
  let listed
  listing = new Promise((resolve) => {
    listed = resolve
  })
  refreshing = (async () => {
    try {
      const denylist = loadDenylist()
      const installed = (await getInstalledBrowserNames()).filter((n) => !denylisted(n, denylist))
      const { apps } = loadBrowserosaurusPrefs({ installedNames: installed })
      const names = apps.map((a) => a.name)
      /** @type {Record<string, string>} */
      const icons = {}
      for (const n of names) if (browserCache.icons[n]) icons[n] = browserCache.icons[n]
      setBrowsers({ browsers: apps, icons })
      listed()
      const fetch = allIcons ? names : names.filter((n) => !icons[n])
      if (fetch.length > 0) setBrowsers({ browsers: apps, icons: { ...icons, ...(await getIconsForApps(fetch)) } })
    } catch (e) {
      console.error('refresh browsers', e)
    } finally {
      listed()
      refreshing = null
      listing = null
    }
  })()
  return refreshing
}

function initialPickerHeight() {
  return loadBrowserosaurusPrefs({ installedNames: [] }).height || DEFAULT_PICKER_HEIGHT
}

/** The list and icons go to the renderer only when they change; a show sends just the URL. */
function sendBrowsers() {
  if (!win || !pageLoaded) return
  rendererHasBrowsers = true
  win.webContents.send('picker-browsers', browserCache)
}

/** Created once at startup and kept hidden between links (like Browserosaurus). */
function createWindow() {
  /** @type {Electron.BrowserWindowConstructorOptions} */
  const opts = {
    width: 250,
    height: initialPickerHeight(),
    minWidth: 250,
    maxWidth: 250,
    minHeight: 112,
    show: false,
    title: 'Turnout',
    frame: true,
    fullscreenable: false,
    maximizable: false,
    minimizable: false,
    movable: false,
    resizable: true,
    alwaysOnTop: true,
    hasShadow: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // Keep the hidden window's renderer responsive so it can render before being shown.
      backgroundThrottling: false,
      spellcheck: false,
    },
  }

  if (process.platform === 'darwin') {
    Object.assign(opts, {
      // A non-activating NSPanel (like Spotlight/Raycast): tiling window managers leave it alone
      // without any per-WM config, and the app you clicked from stays frontmost until the
      // chosen browser activates.
      type: 'panel',
      titleBarStyle: 'hidden',
      transparent: true,
      vibrancy: 'popover',
      visualEffectState: 'active',
    })
  }

  win = new BrowserWindow(opts)

  if (process.platform === 'darwin') {
    win.setWindowButtonVisibility(false)
    // The packaged app is already LSUIElement; without skipTransformProcessType Electron flips the
    // process to a foreground app and back, which flashes the Dock and can bounce focus.
    win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: app.isPackaged,
    })
  }

  win.on('blur', () => {
    win?.hide()
  })

  win.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    win?.hide()
  })

  win.webContents.on('did-finish-load', () => {
    pageLoaded = true
    // Lay out the list while hidden, so the first show only swaps in the URL.
    if (browserCache.browsers.length > 0 || !listing) sendBrowsers()
    if (pendingTargetUrl) void showPicker(pendingTargetUrl)
  })

  win.loadFile(path.join(__dirname, 'index.html'))
}

let showWhenRendered = false
/** @type {NodeJS.Timeout | undefined} */
let showFallback

/** Push the URL; the window appears once the renderer has put it in the (already drawn) list. */
async function showPicker(targetUrl) {
  pendingTargetUrl = targetUrl
  if (!win || !pageLoaded) return
  // Only a first run, with no saved browser list, waits for the scan.
  if (browserCache.browsers.length === 0 && listing) await listing
  if (!rendererHasBrowsers) sendBrowsers()
  win.setTitle(windowTitleForUrl(targetUrl))
  showWhenRendered = true
  win.webContents.send('picker-show', { url: targetUrl })
  clearTimeout(showFallback)
  showFallback = setTimeout(revealPicker, 150)
}

function revealPicker() {
  clearTimeout(showFallback)
  if (!win || !showWhenRendered) return
  showWhenRendered = false
  placeWindowNearCursor(win)
  win.show()
  win.focus()
  if (Date.now() - lastRefresh > REFRESH_INTERVAL_MS) void refreshBrowsers()
}

ipcMain.on('picker-rendered', revealPicker)

ipcMain.on('pick-browser', (_e, { name, url, background, isAlt, isShift }) => {
  if (typeof url === 'string' && url.length > 0 && typeof name === 'string') {
    openBrowserApp(name, url, Boolean(isAlt) || Boolean(background), Boolean(isShift))
    recordFrecency(url, name).catch((e) => console.error('record frecency', e))
  }
  win?.hide()
})

ipcMain.on('cancel-picker', () => {
  win?.hide()
})

function handleTurnoutUrl(raw) {
  try {
    const u = new URL(raw)
    if (u.protocol !== 'turnout:') return false
    if (u.hostname === 'settings') {
      openSettings()
      return true
    }
    if (u.hostname !== 'pick') return false
    const enc = u.searchParams.get('u')
    if (!enc) return false
    const decoded = Buffer.from(decodeURIComponent(enc), 'base64url').toString('utf8')
    if (!/^(https?|file):\/\//.test(decoded)) return false
    void showPicker(decoded)
    return true
  } catch (e) {
    console.error('turnout url', e)
    return false
  }
}

/** @type {BrowserWindow | null} */
let settingsWin = null
/** router.yaml as the settings window last loaded or saved it. */
let settingsText = ''

/** A normal, activating window (unlike the picker panel), opened from the menu bar icon. */
function openSettings() {
  if (!app.isReady()) {
    app.whenReady().then(openSettings)
    return
  }
  if (settingsWin) {
    settingsWin.show()
    settingsWin.focus()
    app.focus({ steal: true })
    return
  }
  settingsWin = new BrowserWindow({
    width: 780,
    height: 620,
    minWidth: 620,
    minHeight: 440,
    show: false,
    title: 'Turnout Settings',
    fullscreenable: false,
    webPreferences: {
      preload: path.join(__dirname, 'settings-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  })
  settingsWin.once('ready-to-show', () => {
    settingsWin?.show()
    app.focus({ steal: true })
  })
  settingsWin.on('closed', () => {
    settingsWin = null
  })
  settingsWin.loadFile(path.join(__dirname, 'settings.html'))
}

function readConfigText() {
  try {
    return fs.readFileSync(routerConfigPath(), 'utf8')
  } catch {
    return ''
  }
}

function writeAtomic(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(`${p}.tmp`, text, 'utf8')
  fs.renameSync(`${p}.tmp`, p)
}

function readFrecency() {
  try {
    const data = JSON.parse(fs.readFileSync(frecencyPath(), 'utf8'))
    if (data && typeof data.domains === 'object') return data
  } catch {
    /* none learned yet */
  }
  return { version: 1, domains: {} }
}

/**
 * The router binary in this Turnout.app (Contents/Helpers/Turnout Picker.app/Contents/MacOS → Contents/MacOS),
 * else the installed one (dev checkout).
 */
function routerBinary() {
  const embedded = path.join(path.dirname(process.execPath), '..', '..', '..', '..', 'MacOS', 'Turnout')
  return fs.existsSync(embedded) ? embedded : '/Applications/Turnout.app/Contents/MacOS/Turnout'
}

/** Runs a router tool command (--check-config, --describe) so checks use the router's own Go code. */
function runRouterTool(args, input = '') {
  return new Promise((resolve) => {
    const child = execFile(routerBinary(), args, { timeout: 5000 }, (err, stdout) => {
      try {
        resolve(JSON.parse(stdout))
      } catch {
        resolve({ error: err ? `Couldn't run the Turnout router: ${err.message}` : 'Unexpected router output' })
      }
    })
    child.stdin?.end(input)
  })
}

async function settingsBrowsers() {
  const names = await getInstalledBrowserNames()
  const missing = names.filter((n) => !browserCache.icons[n])
  const fetched = missing.length > 0 ? await getIconsForApps(missing) : {}
  return names.map((name) => ({ name, icon: browserCache.icons[name] || fetched[name] || '' }))
}

ipcMain.handle('settings:load', async () => {
  settingsText = readConfigText()
  return {
    settings: readSettings(settingsText),
    browsers: await settingsBrowsers(),
    learned: readFrecency(),
  }
})

ipcMain.handle('settings:save', async (_e, changes) => {
  const disk = readConfigText()
  if (disk !== settingsText) return { error: 'router.yaml changed on disk. Reloaded it; make the change again.', reload: true }
  const next = applySettings(disk, changes)
  if (next === disk) return { ok: true }
  const check = await runRouterTool(['--check-config'], next)
  if (check.error) return { error: check.error }
  writeAtomic(routerConfigPath(), next)
  settingsText = next
  return { ok: true }
})

ipcMain.handle('settings:describe', (_e, url) => runRouterTool(['--describe', String(url)]))

ipcMain.handle('settings:learned', (_e, op) => {
  const data = readFrecency()
  if (op?.forget) forgetDomain(data, String(op.forget))
  if (op?.move) moveBrowser(data, String(op.move.from), String(op.move.to))
  writeAtomic(frecencyPath(), JSON.stringify(data, null, 2))
  return data
})

ipcMain.on('settings:open-config', () => {
  execFile('open', ['-t', routerConfigPath()], (err) => {
    if (err) console.error('open router.yaml', err)
  })
})

/** Tells an open settings window that router.yaml changed outside it (an editor, a sync). */
function notifySettingsOfConfigChange() {
  if (settingsWin && readConfigText() !== settingsText) settingsWin.webContents.send('settings:changed')
}

function pickerSocketPath() {
  return path.join(os.homedir(), '.config', 'turnout', 'picker.sock')
}

/**
 * The router writes turnout://pick URLs here, one per line. Without it, every Option-click would
 * start a second Electron process (~0.2-0.5 s, ~110 MB) just to lose the single-instance lock and
 * forward its argv.
 */
function listenForRouter() {
  const sock = pickerSocketPath()
  try {
    fs.mkdirSync(path.dirname(sock), { recursive: true })
    fs.rmSync(sock, { force: true }) // left behind by a picker that didn't quit cleanly
  } catch (e) {
    console.error('picker socket', e)
    return
  }
  const server = net.createServer((conn) => {
    let buf = ''
    conn.setEncoding('utf8')
    conn.on('data', (chunk) => {
      buf += chunk
      let nl
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (line) handleTurnoutUrl(line)
      }
      if (buf.length > 64 * 1024) conn.destroy()
    })
    conn.on('error', () => {})
  })
  server.on('error', (e) => console.error('picker socket', e))
  server.listen(sock, () => {
    try {
      fs.chmodSync(sock, 0o600)
    } catch {
      /* best effort */
    }
  })
  app.on('will-quit', () => {
    server.close()
    fs.rmSync(sock, { force: true })
  })
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  listenForRouter()
  loadBrowserCache()

  app.on('second-instance', (_ev, argv) => {
    const url = argv.find((a) => typeof a === 'string' && a.startsWith('turnout://'))
    if (url) handleTurnoutUrl(url)
  })

  // A cold launch via `open … turnout://…` delivers open-url before the app is ready;
  // showPicker just records the URL until the window has loaded.
  app.on('open-url', (event, url) => {
    event.preventDefault()
    handleTurnoutUrl(url)
  })

  app.on('before-quit', () => {
    quitting = true
  })

  app.whenReady().then(() => {
    // The picker ships inside Turnout.app; the router execs it with a turnout://pick URL in argv,
    // so it doesn't register the scheme. The router starts at login and pre-warms it (no argv).
    void refreshBrowsers({ allIcons: true })
    // A denylist edit shows on the next pick, not one rescan later. Polling a stat survives
    // editors that save by replacing the file.
    fs.watchFile(routerConfigPath(), { interval: 2000 }, () => {
      void (refreshing ?? Promise.resolve()).then(() => refreshBrowsers())
      notifySettingsOfConfigChange()
    })
    createWindow()

    const urlArg = process.argv.find((a) => typeof a === 'string' && a.startsWith('turnout://'))
    if (urlArg) {
      handleTurnoutUrl(urlArg)
      return
    }

    const devUrl = process.env.TURNOUT_DEV_URL
    if (devUrl) void showPicker(devUrl)
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
