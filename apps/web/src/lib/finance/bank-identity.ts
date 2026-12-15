import { createHash } from 'node:crypto'
import { bankKopecks } from './bank-money'
import type { ParsedBankTransaction } from './statement-parser'

export type IdentityRow = {
  transactionDate: Date; amount: unknown; direction: string; externalId: string|null;
  counterpartyAccount: string|null; counterpartyInn: string|null; counterpartyName: string|null;
  paymentPurpose: string|null
}
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
export function parsedIdentity(row:ParsedBankTransaction):IdentityRow {
  return {...row,transactionDate:row.date,externalId:row.documentNumber}
}
/** Preserve the already deployed import externalId convention, including numeric spelling. */
export function bankExternalId(account:string|null,row:IdentityRow):string|null {
  if(!account || !row.externalId || !(row.counterpartyAccount || row.counterpartyInn || row.counterpartyName))return null
  return hash([account,row.externalId,row.direction,row.transactionDate.toISOString(),String(row.amount),row.counterpartyAccount||row.counterpartyInn||row.counterpartyName])
}
/** Full-row fingerprint is not proof of identity without account/document/counterparty. */
export function bankRowFingerprint(row:IdentityRow):string {
  return hash([row.transactionDate.toISOString(),bankKopecks(row.amount).toString(),row.direction,row.externalId,row.counterpartyAccount,row.counterpartyInn,row.counterpartyName,row.paymentPurpose])
}
export function bankRowsOverlap(aAccount:string|null,a:IdentityRow,bAccount:string|null,b:IdentityRow):boolean {
  if(aAccount && bAccount && aAccount!==bAccount)return false
  const ak=bankExternalId(aAccount,a),bk=bankExternalId(bAccount,b)
  if(ak&&bk)return ak===bk
  // Exact weak evidence only; never guess across altered/missing fields.
  return bankRowFingerprint(a)===bankRowFingerprint(b)
}
export function sameIdentifiedStatement(account:string|null,rows:IdentityRow[],otherAccount:string|null,otherRows:IdentityRow[]):boolean {
  if(!account||account!==otherAccount||rows.length!==otherRows.length)return false
  const keys=(rs:IdentityRow[])=>rs.map(r=>bankExternalId(account,r))
  const a=keys(rows),b=keys(otherRows)
  // Include full fingerprint, so changed purpose or other evidence isn't silently merged.
  return a.every(Boolean)&&b.every(Boolean)&&JSON.stringify(rows.map(r=>bankRowFingerprint(r)).sort())===JSON.stringify(otherRows.map(r=>bankRowFingerprint(r)).sort())
}
