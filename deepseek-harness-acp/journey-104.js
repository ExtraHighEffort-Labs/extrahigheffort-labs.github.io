(()=>{
// This file runs only on the configured marketing site. The staging tool supplies public labels.
function trackDistribution(config){
 'use strict'
 const allowed=()=>location.protocol==='https:'&&location.hostname===config.host&&!navigator.globalPrivacyControl&&navigator.doNotTrack!=='1'
 if(!allowed()||!globalThis.crypto?.getRandomValues||typeof fetch!=='function')return
 if(document.prerendering){
  document.addEventListener('prerenderingchange',()=>trackDistribution(config),{once:true})
  return
 }
 const p=config.products.find(item=>location.pathname.startsWith(item.path))
 const product=p?.id||'landing',key='web-stats:journey'
 const random=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join('')
 let tab
 const transfers=new Map()
 function journey(){
  if(!config.estimates)return
  const now=Date.now()
  if(!tab)try{tab=JSON.parse(sessionStorage.getItem(key))}catch{}
  if(!tab||!/^[a-f0-9]{32}$/.test(tab.id)||!(tab.until>now&&tab.until<=now+1800000)){
   tab={id:random(),until:now+1800000}
   try{sessionStorage.setItem(key,JSON.stringify(tab))}catch{}
  }
  return tab.id
 }
 const params=new URLSearchParams(location.search)
 const label=(name,options)=>{const v=params.get('utm_'+name)?.toLowerCase();return options.includes(v)?v:undefined}
 let source=label('source',Object.keys(config.sources))
 let medium=label('medium',['organic','social','paid','cpc','referral','email'])
 const campaign=label('campaign',config.campaigns)
 if(!source&&document.referrer)try{
  const host=new URL(document.referrer).hostname
  if(host!==config.host){
   source=Object.keys(config.sources).find(k=>config.sources[k].some(h=>host===h||host.endsWith('.'+h)))||'other'
   medium??='referral'
  }
 }catch{}
 async function send(action,extra){
  if(!allowed())return false
  const body=JSON.stringify({action,product,source,medium,campaign,journey:journey(),...extra})
  try{
   const response=await fetch(config.origin+'/events',{body,method:'POST',credentials:'omit',referrerPolicy:'no-referrer',
    keepalive:true,redirect:'error',headers:{'Content-Type':'text/plain'}})
   return response.status===204
  }catch{return false}
 }
 send('view')
 // Only the first interaction with the demo on this page. Never read the control's contents.
 let engaged=false
 function demo(e){
  if(p&&!engaged&&e.isTrusted&&(location.pathname.startsWith(p.path+'demo/')||
   e.target.closest('#demo,.demo,#interactive,[data-ws-demo],a[href*="demo/"]'))){
   engaged=true;send('demo')
  }
 }
 document.addEventListener('change',demo,true)
 document.addEventListener('click',e=>{
  demo(e)
  const a=e.target.closest('a[href]')
  if(!e.isTrusted||!a||!p||!allowed()||a.hasAttribute('data-ws-direct'))return
  const url=new URL(a.href),prefix='/'+p.repo+'/releases/'
  if(url.origin!=='https://github.com'||!url.pathname.startsWith(prefix))return
  const [type,version,name,extra]=url.pathname.slice(prefix.length).split('/')
  if(type!=='download'){
   if(a.matches('.button,[data-download],[data-wheel],[data-z-file="setup"],[data-z-file="zip"],[data-ws-download]'))send('click')
   return
  }
  if(extra||!version||!name||!/^v?[\d][\w.+-]*$/.test(version)||p.tag&&version!==p.tag||
    !p.assets.some(s=>s.file.replace('{version}',version.replace(/^v/,''))===name))return
  if(!config.delivery||e.defaultPrevented||e.metaKey||e.ctrlKey||e.altKey||e.shiftKey||e.button!==0||a.target==='_blank'){
   send('click');return
  }
  // Preserve the original anchor and modifier keys. Only an acknowledged click uses the relay.
  e.preventDefault()
  const prior=transfers.get(name)
  const ticket=!config.estimates&&prior?.until>Date.now()?prior.ticket:random()
  if(!config.estimates&&ticket!==prior?.ticket)transfers.set(name,{ticket,until:Date.now()+1800000})
  const dest=config.origin+'/files/'+product+'/'+version+'/'+name+'?t='+ticket
  Promise.race([send('click',{version,name,ticket}),new Promise(resolve=>setTimeout(()=>resolve(false),1200))])
   .then(ok=>location.assign(ok?dest:url.href))
 },true)
 // The setup widget marks success only after clipboard.writeText resolves.
 new MutationObserver(records=>{
  if(records.some(r=>r.target.matches('[data-agent-setup] .agent-copy[data-copied],[data-ws-copy][data-copied]')))send('copy')
 }).observe(document.documentElement,{subtree:true,attributes:true,attributeFilter:['data-copied']})
}

if(location.pathname==="/deepseek-harness-acp/" || location.pathname==="/deepseek-harness-acp/index.html")trackDistribution({"host":"extrahigheffort-labs.github.io","origin":"https://downloads.kamol.dev","sources":{"x":["x.com","twitter.com","t.co"],"instagram":["instagram.com"],"reddit":["reddit.com","redd.it"],"discord":["discord.com","discord.gg"],"hackernews":["news.ycombinator.com"],"github":["github.com"],"google":["google.com"],"bing":["bing.com"],"newsletter":[],"other":[]},"products":[{"id":"deepseek-harness-acp","path":"/deepseek-harness-acp/","name":"DeepSeek Harness ACP","repo":"ExtraHighEffort-Labs/deepseek-harness-acp","assets":[{"file":"deepseek-harness-acp-{version}.tgz","os":"Universal"}],"tag":"v0.0.104"}],"campaigns":["launch","newsletter","winter"],"estimates":true,"delivery":false})
})()
