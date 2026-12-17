// CI loopback HTTP only; deliberately inspect Secure cookie manually.
import assert from 'node:assert/strict'
const [port,mode]=process.argv.slice(2)
assert.ok(process.env.GITHUB_ACTIONS==='true'&&process.env.CRM_UPGRADE_TEST==='1')
assert.ok(['3041','3042'].includes(port)&&['candidate','legacy'].includes(mode))
const base='http://127.0.0.1:'+port
const get=async(path,headers={})=>fetch(base+path,{headers,redirect:'manual'})
if(mode==='candidate'){
 for(const [route,status] of [['/login',200],['/api/health',200],['/api/auth/me',401]]){
  const res=await get(route)
  assert.equal(res.status,status,route)
  assert.equal(res.headers.has('x-powered-by'),false,route)
  const csp=res.headers.get('content-security-policy')
  assert.ok(csp&&csp.includes("script-src 'self' 'unsafe-inline';")&&!csp.includes('unsafe-eval'),route)
  assert.ok(csp.includes("object-src 'none'")&&csp.includes("frame-ancestors 'none'"))
  assert.equal(res.headers.get('x-content-type-options'),'nosniff')
  assert.equal(res.headers.get('x-frame-options'),'DENY')
 }
}
const login=await fetch(base+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:process.env.CRM_BOOTSTRAP_ADMIN_EMAIL,password:process.env.CRM_BOOTSTRAP_ADMIN_PASSWORD})})
assert.equal(login.status,200,'synthetic login')
const raw=login.headers.getSetCookie().find(s=>s.startsWith('pro_session='))
assert.ok(raw,'session cookie missing')
if(mode==='candidate'){
 assert.match(raw,/(?:^|;\s*)Secure(?:;|$)/i)
 assert.match(raw,/(?:^|;\s*)HttpOnly(?:;|$)/i)
 assert.match(raw,/(?:^|;\s*)SameSite=Lax(?:;|$)/i)
 assert.match(raw,/(?:^|;\s*)Path=\/(?:;|$)/i)
 assert.doesNotMatch(raw,/(?:^|;\s*)Domain=/i)
}
const headers={cookie:raw.split(';')[0]}
assert.equal((await get('/api/auth/me',headers)).status,200)
const p=await get('/api/projects/upgrade-ci-project',headers)
assert.equal(p.status,200)
const body=await p.json()
assert.equal(body.data.id,'upgrade-ci-project')
assert.equal(Number(body.data.contractAmount),1000)
if(mode==='candidate'){
 const logout=await fetch(base+'/api/auth/logout',{method:'POST',headers})
 assert.equal(logout.status,200)
 assert.ok(logout.headers.getSetCookie().some(s=>s.startsWith('pro_session=')&&(/Max-Age=0/i.test(s)||/Expires=Thu, 01 Jan 1970/i.test(s))))
 assert.equal((await get('/api/auth/me',headers)).status,401,'revoked token')
}
console.log(JSON.stringify({mode,health:'checked by runner',login:true,projectPreserved:true,secureCookie:mode==='candidate'?'response flags verified on CI HTTP; no HTTPS browser/edge claim':'not assessed',logoutRevocation:mode==='candidate',headers:mode==='candidate'?'actual response checked; HSTS edge deferred':'not assessed'}))
