/** Convert database BigInt values to decimal strings without loss of precision. */
export function exactJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (_key, item) =>
    typeof item === 'bigint' ? item.toString() : item,
  ))
}
