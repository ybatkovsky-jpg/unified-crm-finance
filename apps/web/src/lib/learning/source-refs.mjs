/** @param {unknown} value
 * @returns {value is {path: string, sha256: string | null}[]}
 */
export function validSourceRefs(value) {
  if (!Array.isArray(value) || value.length > 20) return false
  const paths = new Set()
  for (const ref of value) {
    if (!ref || typeof ref !== 'object' || Array.isArray(ref) || Object.keys(ref).length !== 2) return false
    const { path, sha256 } = ref
    if (typeof path !== 'string' || /[\\:\x00-\x1f]/.test(path) ||
        path.split('/').some(part => !part.trim() || part === '.' || part === '..') ||
        paths.has(path)) return false
    if (sha256 !== null && (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256))) return false
    paths.add(path)
  }
  return true
}
