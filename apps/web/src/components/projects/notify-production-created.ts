export async function notifyCreated<T>(value: T, refresh?: (data: T) => unknown) {
  try {
    await refresh?.(value)
  } catch {
    console.error("Наряд создан. Не удалось обновить список.")
  }
}
