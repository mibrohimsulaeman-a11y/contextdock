import { readDocument, saveDocument, VaultError } from '../vault.js'

const slug = (value, fallback) => {
  const normalized=String(value||fallback).trim().replace(/[^a-zA-Z0-9_-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,80)
  if(!normalized)throw new VaultError('invalid_capture_name','Capture client/session name is required')
  return normalized
}
const digest = async text => {
  const bytes=new TextEncoder().encode(text)
  const out=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))
  return [...out.slice(0,12)].map(n=>n.toString(16).padStart(2,'0')).join('')
}
const bounded = (value,max) => String(value||'').slice(0,max)

export async function captureAgentMessages(env,{client='agent',sessionRef='general',messages=[]}={}) {
  if(!Array.isArray(messages)||messages.length<1||messages.length>30)throw new VaultError('invalid_capture_batch','Provide 1–30 messages')
  const safeClient=slug(client,'agent'),safeSession=slug(sessionRef,'general')
  const day=new Date().toISOString().slice(0,10)
  const dest='Agent Memory/'+safeClient+'/'+safeSession+'/'+day+'.md'
  const parsed=[]
  for(const item of messages){
    if(!['user','assistant','agent'].includes(item?.role)||typeof item.text!=='string'
      ||!item.text.trim()||item.text.length>20000)throw new VaultError('invalid_capture_message','Each message needs role and up to 20000 characters')
    const id=await digest(String(item.id||'')+'|'+item.role+'|'+item.text)
    const time=item.occurredAt&&Number.isFinite(Date.parse(item.occurredAt))?new Date(item.occurredAt).toISOString():new Date().toISOString()
    parsed.push({id,role:item.role,text:item.text,time})
  }
  for(let attempt=0;attempt<3;attempt++){
    let current=null
    try{current=await readDocument(env,dest)}
    catch(error){if(!(error instanceof VaultError)||error.code!=='not_found')throw error}
    const body=current?.content||[
      '---',
      'type: agent-conversation',
      'scope: personal',
      'source: outside-obsidian-agent',
      'client: '+safeClient,
      'session: '+safeSession,
      '---',
      '',
      '# Agent conversation: '+safeClient+' / '+safeSession,
      '',
    ].join('\n')
    let tail='',added=0
    for(const message of parsed){
      const marker='<!-- agent-capture:'+message.id+' -->'
      if(body.includes(marker)||tail.includes(marker))continue
      tail+=marker+'\n\n## '+message.role+' · '+message.time+'\n\n'+message.text.trim()+'\n\n'
      added++
    }
    if(!added){
      if(env.verifyVaultCapture && !(await env.verifyVaultCapture(dest,body))) {
        throw new VaultError('capture_not_persisted','Capture is not physically present in the Obsidian Vault')
      }
      return { path:dest,appended:0,version:current?.version||0,deduplicated:true }
    }
    if(body.length+tail.length>5_000_000)throw new VaultError('capture_note_full','This daily capture note is full')
    try{
      const result=await saveDocument(env,{path:dest,content:body+tail,encoding:'utf-8',
        baseVersion:current?.version||0,updatedBy:'agent-capture'})
      if(env.verifyVaultCapture && !(await env.verifyVaultCapture(dest,body+tail))) {
        throw new VaultError('capture_not_persisted','Capture was not physically persisted to the Obsidian Vault')
      }
      return {path:dest,appended:added,version:result.document.version,event:result.event}
    }catch(error){
      if(!(error instanceof VaultError)||error.code!=='revision_conflict'||attempt===2)throw error
    }
  }
  throw new VaultError('capture_retry_exhausted','Capture concurrency retry exhausted')
}
