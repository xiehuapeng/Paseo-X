// Windows 0.22.1: let the existing timeline owner catch up without replacing the tab.
const {Script}=require('node:vm');
const renderer=require('./desktop-paste.cjs');

function subscribeHistory(client,owner) {
  if(!client.getLastServerInfoMessage()?.features?.pluginSubscriptions) return;
  const feed=client.observePluginRpc("paseo-agent-sidebar","sidebar.history",{});
  let stopped=false, initial=true, lastManual;
  feed.subscribe({
    snapshot:()=>{},
    update(message) {
      if(stopped || message.type!=="plugin.rpc.event") return;
      const {activity,manual}=message.payload.event;
      owner.refreshNativeHistory(activity,!initial && !!manual && manual!==lastManual);
      initial=false;
      lastManual=manual;
    },
  });
  // Older hosts may have no sidebar plugin. Ordinary timeline observation stays independent.
  void feed.ready.catch(()=>{});
  return ()=>{stopped=true;void feed.release().catch(()=>{});};
}

function refreshOpened(ids,activity,manual,ports,attempts,pending,plan,start) {
  for(const id of ids) {
    const target=activity[id];
    if(!target) continue;
    const from=ports.readCursor(id);
    if(!manual && from && from.epoch===target.epoch && from.endSeq>=target.seq) continue;
    const request=plan(undefined,from);
    // Resume can discard an overflowing page in favour of the tail. Fill a known gap in order.
    if(from && from.epoch===target.epoch) request.kind="gap";
    // If an older request is already in flight, the owner drains this after applying that page.
    if(attempts.get(id)?.status==="running") pending.set(id,request);
    else start(id,{request,supersede:true});
  }
}

function transform(source) {
  function replace(match,body) {
    if(source.split(match).length!==2)throw Error("Unexpected timeline build");
    source=source.replace(match,()=>body.replace(/\r\n/g,"\n"));
  }
  // createViewedTimelineSync: desired, ports, catchUps, pendingCatchUps, planCatchUpRequest, startCatchUp.
  replace('retryVisibleAgentTimeline:t=>{if(!U||!F(t)||h.has(t))return;',
    'refreshNativeHistory:(activity,manual)=>('+refreshOpened+')(b,activity,manual,t,s,l,T,se),'+
    'retryVisibleAgentTimeline:t=>{if(!U||!F(t)||h.has(t))return;');
  // SessionContext creates one owner per connected host. Dispose the feed with that owner.
  replace('F.current?.setConnected(S)},[S])',
    'F.current?.setConnected(S);if(S&&F.current)return ('+subscribeHistory+')(c,F.current)},[S,c,s,w,E,l])');
  new Script(source);
  return Buffer.from(source);
}

const layer={transform,accepted:[renderer.original,'5c28760cc86fd297a181cb493615edf06e494c84c37027fe8fd54a4e56e29efb']};
function run(action,resources,backup) {
  return renderer.run(action,resources,backup,layer);
}
if(require.main===module) console.log(run(...process.argv.slice(2)));
module.exports={transform,subscribeHistory,refreshOpened,run};
