// Diagnostic collection, not an approval to use vulnerable packages.
import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const [out]=process.argv.slice(2)
assert.ok(out)
const lockBytes=fs.readFileSync('package-lock.json')
const lock=JSON.parse(lockBytes), manifest=JSON.parse(fs.readFileSync('package.json'))
const readReport=file=>{
 const raw=JSON.parse(fs.readFileSync(path.join(out,file),'utf8'))
 assert.equal(raw.auditReportVersion,2,file)
 assert.ok(raw.metadata?.vulnerabilities&&raw.vulnerabilities&&!raw.error,file+' must be a successful registry response')
 return raw
}
const all=readReport('npm-audit-all.json'), prod=readReport('npm-audit-prod.json')
const entries=Object.entries(all.vulnerabilities).map(([name,v])=>{
 const nodes=v.nodes.map(n=>({path:n,version:lock.packages[n]?.version??null,devOnly:lock.packages[n]?.dev===true,optional:lock.packages[n]?.optional===true}))
 const direct=Object.hasOwn(manifest.dependencies??{},name)?'dependency':Object.hasOwn(manifest.devDependencies??{},name)?'devDependency':'transitive'
 return {name,severity:v.severity,direct,isDirect:v.isDirect,declaredProdAudit:Object.hasOwn(prod.vulnerabilities,name),range:v.range,nodes,
   advisories:v.via.filter(x=>typeof x==='object').map(x=>({source:x.source,title:x.title,url:x.url,severity:x.severity,range:x.range,cwe:x.cwe,cvss:x.cvss})),
   viaPackages:v.via.filter(x=>typeof x==='string'),effects:v.effects,fixAvailable:v.fixAvailable,
   applicability:'not yet assessed; production Docker image retains all installed node_modules, including devDependencies'}
})
const summary={sha:process.env.GITHUB_SHA,lockSha256:createHash('sha256').update(lockBytes).digest('hex'),lockfileVersion:lock.lockfileVersion,all:all.metadata.vulnerabilities,omitDev:prod.metadata.vulnerabilities,entries}
fs.writeFileSync(path.join(out,'classification.json'),JSON.stringify(summary,null,2))
console.log('P0-03 audit counts',JSON.stringify({all:summary.all,omitDev:summary.omitDev,lockSha256:summary.lockSha256}))
for(const e of entries)console.log('P0-03 package',JSON.stringify(e))
