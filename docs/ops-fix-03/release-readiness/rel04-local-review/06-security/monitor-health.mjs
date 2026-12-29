process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const url = process.argv[2];
const out = process.argv[3];
const fs = await import('node:fs');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let seenUp = false;
const log = (m) => fs.appendFileSync(out, new Date().toISOString() + ' ' + m + '\n');
log('START ' + url);
const deadline = Date.now() + 180000;
while (Date.now() < deadline) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(2000) });
    if (r.status === 200) { if (!seenUp) log('UP'); seenUp = true; }
    else if (seenUp) { log('DOWN status=' + r.status); process.exit(0); }
  } catch (e) {
    if (seenUp) { log('DOWN error=' + (e instanceof Error ? e.name : 'error')); process.exit(0); }
  }
  await sleep(1000);
}
log('TIMEOUT');
process.exit(2);
