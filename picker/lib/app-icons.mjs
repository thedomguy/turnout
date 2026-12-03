/**
 * macOS app icons via `file-icon` (same stack as Browserosaurus `get-app-icons.ts`).
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const execFileP = promisify(execFile)

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const binary = path.join(__dirname, '..', 'node_modules', 'file-icon', 'file-icon')
const ICON_SIZE = 64

/**
 * Writes each app's icon into dir/<index>.png with one file-icon process. file-icon stops at the
 * first app it can't find, so the caller retries whatever is missing one by one.
 * @param {string[]} names
 * @param {string} dir
 */
async function writeIcons(names, dir, offset = 0) {
  const arg = names.map((appOrPID, i) => ({
    appOrPID,
    size: ICON_SIZE,
    destination: path.join(dir, `${offset + i}.png`),
  }))
  await execFileP(binary, [JSON.stringify(arg)]).catch(() => {})
}

/**
 * @param {string[]} names app display names, e.g. "Safari" (file-icon's appOrPID)
 * @returns {Promise<Record<string, string>>} data URIs for the apps whose icon was found
 */
export async function getIconsForApps(names) {
  /** @type {Record<string, string>} */
  const icons = {}
  if (names.length === 0) return icons
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'turnout-icons-'))
  const read = async (i) => {
    try {
      icons[names[i]] = `data:image/png;base64,${(await fs.readFile(path.join(dir, `${i}.png`))).toString('base64')}`
    } catch {
      return i
    }
    return -1
  }
  try {
    await writeIcons(names, dir)
    const missing = (await Promise.all(names.map((_, i) => read(i)))).filter((i) => i >= 0)
    await Promise.all(missing.map((i) => writeIcons([names[i]], dir, i).then(() => read(i))))
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
  return icons
}
