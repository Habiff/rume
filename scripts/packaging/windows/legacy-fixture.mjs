// Genuine 0.2.0 app source, rebuilt in the isolated preview wrapper, not a relabelled candidate.
import {execFileSync} from 'node:child_process'
import {join} from 'node:path'
import {copyFileSync,mkdirSync,readFileSync} from 'node:fs'
import {DIST,ROOT} from '../common.mjs'
import assert from 'node:assert/strict'
const old=join(DIST,'old-source')
const git=(...args)=>execFileSync('git',['-C',old,...args],{encoding:'utf8'}).trim()
assert.equal(git('rev-parse','HEAD^{tree}'),'dcc29081f38be805badd0afa72c6844e22bc3656')
assert.equal(git('rev-parse','HEAD:packages/rume'),'562cf2a9d3bf4eff4a3abd7b0d37e115da01dd8b')
console.log('legacy source',git('rev-parse','HEAD'),git('rev-parse','HEAD^{tree}'))
const stage=join(DIST,'legacy-stage')
mkdirSync(join(stage,'runtime'),{recursive:true})
const archive=join(DIST,'legacy.zip')
git('archive','--format=zip','--prefix=app/',`--output=${archive}`,'HEAD:packages/rume')
execFileSync('python',['-m','zipfile','-e',archive,stage])
assert.equal(JSON.parse(readFileSync(join(stage,'app','package.json'))).version,'0.2.0')
copyFileSync(process.execPath,join(stage,'runtime','node.exe'))
const project=join(ROOT,'scripts','packaging','windows','setup')
const publish=(dir,...args)=>execFileSync('dotnet',['publish',project,'-c','Release','-r','win-x64','--self-contained','true','-o',dir,...args],{stdio:'inherit'})
publish(join(DIST,'legacy-launcher'),'-p:AssemblyName=Rume')
copyFileSync(join(DIST,'legacy-launcher','Rume.exe'),join(stage,'Rume.exe'))
const zip=join(DIST,'legacy-payload.zip')
execFileSync('python',['-m','zipfile','-c',zip,...['app','runtime','Rume.exe'].map(name=>join(stage,name))])
publish(join(DIST,'legacy-setup'),'-p:AssemblyName=LegacyFixture',`-p:Payload=${zip}`)
