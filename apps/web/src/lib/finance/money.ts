/** Financial report arithmetic: exact integer kopecks, never sum ruble floats.
 * Values outside the safe numeric JSON range fail closed instead of silently rounding.
 * Source amounts are already Decimal(15,2) (Prisma may normalize them to numbers).
 */
// The JSON decimal spelling is the monetary contract, not a binary multiply-back.
function decimalKopecks(n:number):bigint | null {
  const match=String(n).match(/^(-?)(\d+)(?:\.(\d{1,2}))?$/);
  if(!match)return null;
  const cents=BigInt(match[2])*100n+BigInt((match[3]??'').padEnd(2,'0'));
  return match[1]==='-'?-cents:cents;
}
export function toKopecks(value:unknown):bigint{
  if(value===null||value===undefined||typeof value==='boolean'||(typeof value==='string'&&!value.trim()))throw new Error('Invalid monetary value');
  const n=Number(value);
  const c=decimalKopecks(n);
  if(c===null||!Number.isSafeInteger(Number(c)))throw new Error('Monetary value must have at most two decimals and be within the safe range');
  return c;
}
export function fromKopecks(c:bigint):number{
  const integer=Number(c);
  const n=integer/100;
  if(!Number.isSafeInteger(integer)||decimalKopecks(n)!==c)throw new Error('Report amount exceeds exact numeric range');
  return n;
}
export function sumKopecks<T>(rows:readonly T[],value:(row:T)=>bigint):bigint{
  return rows.reduce((sum,row)=>sum+value(row),0n);
}
/** Round an integer ratio with the existing Math.round convention, including negative ties. */
export function roundRatio(scaled:bigint,denominator:bigint):number{
  if(denominator<=0n)return 0;
  const quotient=scaled/denominator;
  const remainder=scaled%denominator;
  const rounded=quotient+(remainder*2n>=denominator?1n:remainder*2n< -denominator?-1n:0n);
  const result=Number(rounded);
  if(!Number.isSafeInteger(result))throw new Error('Report percentage exceeds safe numeric range');
  return result;
}

export function percent(numerator:bigint,denominator:bigint):number{
  return roundRatio(numerator*100n,denominator);
}
