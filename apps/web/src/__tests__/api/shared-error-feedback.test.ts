import { describe, expect, it } from "vitest"
import { ApiClientError, parseApiError } from "@/lib/api/shared"

describe("shared API error feedback", () => {
  it("explains revoked sessions even when the response has no message", async () => {
    await expect(parseApiError(Response.json({error:"Unauthorized"},{status:401})))
      .rejects.toMatchObject({name:"ApiClientError",statusCode:401,message:"Сессия истекла или права доступа изменились. Войдите в систему повторно."})
  })
  it("provides a visible forbidden fallback", async () => {
    await expect(parseApiError(Response.json({error:"Forbidden"},{status:403})))
      .rejects.toMatchObject({statusCode:403,message:"Недостаточно полномочий для выполнения операции."})
  })
  it("preserves an explicit domain error", async () => {
    await expect(parseApiError(Response.json({error:"Conflict",message:"Недостаточно резерва."},{status:409})))
      .rejects.toMatchObject({statusCode:409,message:"Недостаточно резерва."})
  })
  it("falls back to error code when message is blank", () => {
    expect(new ApiClientError(409,"Conflict"," ").message).toBe("Conflict")
  })
  it("handles null and malformed response bodies", async () => {
    await expect(parseApiError(Response.json(null,{status:500})))
      .rejects.toMatchObject({statusCode:500,message:"Ошибка запроса (HTTP 500)."})
    await expect(parseApiError(new Response("not JSON",{status:502,statusText:"Bad Gateway"})))
      .rejects.toMatchObject({statusCode:502,message:"Bad Gateway"})
  })
})
