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
  if(!account || !row.externalId)return null
  return hash([account,row.externalId,row.direction,row.transactionDate.toISOString(),String(row.amount),row.counterpartyAccount||row.counterpartyInn||row.counterpartyName])
}
export function strongBankKey(account:string|null,row:IdentityRow):string|null {
  return row.counterpartyAccount||row.counterpartyInn||row.counterpartyName?bankExternalId(account,row):null
}
// Same document evidence with a changed amount is a conflict, not a new identity
// and not sufficient evidence for automatically merging records.
function documentEvidenceKey(account:string|null,row:IdentityRow):string|null {
  const counterparty=row.counterpartyAccount||row.counterpartyInn||row.counterpartyName
  return account&&row.externalId&&counterparty?hash([account,row.externalId,row.direction,row.transactionDate.toISOString(),counterparty]):null
}
/** Full-row fingerprint is not proof of identity without account/document/counterparty. */
export function bankRowFingerprint(row:IdentityRow):string {
  return hash([row.transactionDate.toISOString(),bankKopecks(row.amount).toString(),row.direction,row.externalId,row.counterpartyAccount,row.counterpartyInn,row.counterpartyName,row.paymentPurpose])
}
export function bankRowsOverlap(aAccount:string|null,a:IdentityRow,bAccount:string|null,b:IdentityRow):boolean {
  if(aAccount && bAccount && aAccount!==bAccount)return false
  const ak=strongBankKey(aAccount,a),bk=strongBankKey(bAccount,b)
  if(ak&&bk)return ak===bk||documentEvidenceKey(aAccount,a)===documentEvidenceKey(bAccount,b)
  // Exact weak evidence only; never guess across altered/missing fields.
  return bankRowFingerprint(a)===bankRowFingerprint(b)
}
export function sameIdentifiedStatement(account:string|null,rows:IdentityRow[],otherAccount:string|null,otherRows:IdentityRow[]):boolean {
  if(!account||account!==otherAccount||rows.length!==otherRows.length)return false
  const keys=(rs:IdentityRow[])=>rs.map(r=>strongBankKey(account,r))
  const a=keys(rows),b=keys(otherRows)
  // Include full fingerprint, so changed purpose or other evidence isn't silently merged.
  return a.every(Boolean)&&b.every(Boolean)&&JSON.stringify(rows.map(r=>bankRowFingerprint(r)).sort())===JSON.stringify(otherRows.map(r=>bankRowFingerprint(r)).sort())
}

// Index by exact evidence, avoiding quadratic scans in long statements.
export function bankOverlapIndex(rows:readonly {account:string|null;row:IdentityRow}[]) {
  const keys=new Set<string>(), documents=new Set<string>(), weakByAccount=new Set<string>(), weakAny=new Set<string>(), allByAccount=new Set<string>(), allAny=new Set<string>();
  const add=(account:string|null,row:IdentityRow)=>{
    const strong=strongBankKey(account,row), fingerprint=bankRowFingerprint(row);
    if(strong){keys.add(strong);documents.add(documentEvidenceKey(account,row)!);}
    else {weakAny.add(fingerprint);weakByAccount.add(JSON.stringify([account,fingerprint]));}
    allAny.add(fingerprint);allByAccount.add(JSON.stringify([account,fingerprint]));
  };
  const has=(account:string|null,row:IdentityRow)=>{
    const strong=strongBankKey(account,row),fingerprint=bankRowFingerprint(row);
    if(strong&&(keys.has(strong)||documents.has(documentEvidenceKey(account,row)!)))return true;
    const any=strong?weakAny:allAny, byAccount=strong?weakByAccount:allByAccount;
    return account===null?any.has(fingerprint):byAccount.has(JSON.stringify([account,fingerprint]))||byAccount.has(JSON.stringify([null,fingerprint]));
  };
  rows.forEach(({account,row})=>add(account,row));
  return {add,has};
}
