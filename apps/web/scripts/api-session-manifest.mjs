// Generate a test manifest from every current App Router API route.
import {readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,sep} from 'node:path';
import assert from 'node:assert/strict';
const root='apps/web/src/app/api';
const publicRoutes=new Set(['/api/health','/api/auth/login','/api/auth/logout']);
function files(dir){
  return readdirSync(dir,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?files(join(dir,entry.name)):entry.name==='route.ts'?[join(dir,entry.name)]:[]);
}
const routes=files(root).map(file=>{
  const path='/api/'+relative(root,file).split(sep).slice(0,-1).map(s=>s.startsWith('[')?'e01-auth-probe':s).join('/');
  const source=readFileSync(file,'utf8');
  const methods=[...new Set([...source.matchAll(/export\s+(?:async\s+function|function|const|let|var)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)].map(m=>m[1]))];
  // Even a re-exported route must traverse the proxy; GET is a conservative fallback.
  return {path,methods:methods.length?methods:['GET'],fallback:methods.length===0};
}).sort((a,b)=>a.path.localeCompare(b.path));
assert.ok(routes.length>=149,'Route inventory unexpectedly shrank');
for(const path of publicRoutes)assert.ok(routes.some(route=>route.path===path),'Missing known public route: '+path);
const protectedRoutes=routes.filter(route=>!publicRoutes.has(route.path));
writeFileSync(process.argv[2],JSON.stringify(protectedRoutes));
console.log('E01 API inventory: '+routes.length+' routes, '+protectedRoutes.length+' protected, '+protectedRoutes.reduce((n,r)=>n+r.methods.length,0)+' method probes; '+protectedRoutes.filter(r=>r.fallback).length+' fallback probes.');
