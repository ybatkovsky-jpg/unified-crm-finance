/** Financial report arithmetic: exact integer kopecks, never sum ruble floats.
 * Values outside the safe numeric JSON range fail closed instead of silently rounding.
 * Source amounts are already Decimal(15,2) (Prisma may normalize them to numbers).
 */
export function toKopecks(value:unknown):bigint{
  if(value===null||value===undefined||typeof value==='boolean'||(typeof value==='string'&&!value.trim()))throw new Error('Invalid monetary value');
  const n=Number(value);
  const c=Math.round(n*100);
  if(!Number.isFinite(n)||!Number.isSafeInteger(c)||n!==c/100)throw new Error('Monetary value must have at most two decimals and be within the safe range');
  return BigInt(c);
}
export function fromKopecks(c:bigint):number{
  const integer=Number(c);
  const n=integer/100;
  if(!Number.isSafeInteger(integer)||BigInt(Math.round(n*100))!==c)throw new Error('Report amount exceeds exact numeric range');
  return n;
}
export function sumKopecks<T>(rows:readonly T[],value:(row:T)=>bigint):bigint{
  return rows.reduce((sum,row)=>sum+value(row),0n);
}
export function percent(numerator:bigint,denominator:bigint):number{
  if(denominator<=0n)return 0;
  // Preserve the existing whole-percent Math.round convention, including negative ties.
  const scaled=numerator*100n;
  const quotient=scaled/denominator;
  const remainder=scaled%denominator;
  const rounded=quotient+(remainder*2n>=denominator?1n:remainder*2n< -denominator?-1n:0n);
  const result=Number(rounded);
  if(!Number.isSafeInteger(result))throw new Error('Report percentage exceeds safe numeric range');
  return result;
}
