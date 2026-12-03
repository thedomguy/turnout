/**
 * Whether name is on router.yaml's denylist: the whole app name, case-insensitive, so "Arc"
 * hides Arc but not Search. Mirrors RouterConfig.Denylisted in the router.
 * @param {string} name
 * @param {string[]} denylist
 */
export function denylisted(name, denylist) {
  const lower = name.toLowerCase()
  return denylist.some((d) => String(d).trim().toLowerCase() === lower)
}
