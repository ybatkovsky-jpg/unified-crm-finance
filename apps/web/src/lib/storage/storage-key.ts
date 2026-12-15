/** Storage path components supplied by callers must never be paths. */
export function validStorageSegment(value:unknown):value is string {
  return typeof value==='string' && /^[a-zA-Z0-9_-][a-zA-Z0-9_.:-]{0,199}$/.test(value);
}
export function validStorageKey(value:unknown):value is string {
  return typeof value==='string' && value.length<=1000 && !/[\\\x00-\x1f\x7f]/.test(value)
    && value.split('/').every(part=>part.length>0&&part!=='.'&&part!=='..'&&!part.includes(':'));
}
