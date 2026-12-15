export function isBrandImage(value:unknown):value is string {
  return typeof value==='string'&&['image/png','image/jpeg','image/gif','image/webp'].includes(value);
}
