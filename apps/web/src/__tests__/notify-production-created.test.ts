import { expect, it, vi } from "vitest"
import { notifyCreated } from "@/components/projects/notify-production-created"

it("B1-17 isolates synchronous and asynchronous UI failures after commit", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  try {
    for (const callback of [() => { throw Error("sync") }, async () => { throw Error("async") }]) {
      const once = vi.fn((_receipt: string) => callback())
      await expect(notifyCreated("receipt", once)).resolves.toBeUndefined()
      expect(once).toHaveBeenCalledTimes(1)
      expect(once).toHaveBeenCalledWith("receipt")
    }
    expect(log).toHaveBeenCalledTimes(2)
  } finally { log.mockRestore() }
})
