// Runner5-only forced doctor failure. This file is copied beside the real CLI
// as qa-doctor.mjs inside an isolated QA install; it is never in the payload.
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {runCli} from './cli.mjs'
const qa=process.env.HABIFF_RUME_QA
if(!qa||readFileSync(join(qa,'.rume-qa'),'utf8').trim()!=='synthetic')throw new Error('isolated QA boundary required')
const marker=join(qa,'qa-update-doctor')
let code
if(process.argv[2] === 'doctor' && process.argv.includes('--json')&&!process.env.RUME_QA_DOCTOR_USED){
  process.env.RUME_QA_DOCTOR_USED='1'
  writeFileSync(marker,'one forced doctor failure')
  console.log(JSON.stringify({ok:false,checks:[{name:'QA forced doctor',ok:false}]}))
  code=1
}else{
  writeFileSync(marker,'doctor retry passed')
  code=await runCli()
}
process.exitCode=Number.isInteger(code)?code:0
