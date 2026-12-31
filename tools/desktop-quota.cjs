// Windows 0.22.1. Install after the optional paste and history overlays.
const {Script}=require('node:vm');
const renderer=require('./desktop-paste.cjs');

const accepted=[
  renderer.original,
  '5c28760cc86fd297a181cb493615edf06e494c84c37027fe8fd54a4e56e29efb', // paste
  '6f969e6cd48ade5906cb18a6bec0ab7da4c9ea7c11ce15caa91f41f01ff47b35', // history
  'dd14fd1b6fcf53845eac4d4cb3855127331f17219df84efa8c6ef0c272a65784', // both
];

// Injected into the usage queries module. y resolves the selected host's client.
async function requestAgyQuota(serverId,action) {
  try {
    await y(serverId).invokePluginRpc('paseo-agent-sidebar','sidebar.quota.view',{action});
    return true;
  } catch {
    // Hosts without the sidebar still support the ordinary usage requests.
    return false;
  }
}

function usePanelQuota(queryClient,serverId,enabled,reports) {
  const id=reports?.find(entry=>entry.sourceId==='agy-desktop-usage')?.id;
  t.useEffect(()=>{
    if(!enabled || !id) return;
    let stopped=false;
    async function update() {
      if(!await requestAgyQuota(serverId,'panel') || stopped) return;
      const report=await R(serverId,id,true);
      if(stopped || !report) return;
      const key=l(serverId);
      // Preserve the other providers' poll deadlines and any newer manual refresh.
      queryClient.setQueryData(key,current=>r(d[5]).applyPushedReport(current,report),
        {updatedAt:queryClient.getQueryState(key)?.dataUpdatedAt});
    }
    void update().catch(()=>{});
    return ()=>{stopped=true;};
  },[queryClient,serverId,enabled,id]);
}

function transform(source) {
  function replace(match,body) {
    if(source.split(match).length!==2) throw Error('Unexpected usage queries build');
    source=source.replace(match,()=>body.replace(/\r\n/g,'\n'));
  }
  // The pin poller shares listReports, but only the opened panel uses useHostUsage.
  replace('const b=(0,r(d[11]).useFetchQuery)(S);let I,Q,F;U(t,c&&y&&o.enabled)',
    'const b=(0,r(d[11]).useFetchQuery)(S);usePanelQuota(u,t,R,b.data);let I,Q,F;U(t,c&&y&&o.enabled)');
  // Refresh all and Refresh card are separate mutations. Leave their ordinary requests intact.
  replace('async function q(t,s){await t.fetchQuery({queryKey:l(s),',
    requestAgyQuota+'\n'+usePanelQuota+'\n'+
    'async function q(t,s){await requestAgyQuota(s,"agy");await t.fetchQuery({queryKey:l(s),');
  replace('S=s=>R(t,s.id,!0,n),o[7]=n',
    'S=async s=>{if(s.sourceId==="agy-desktop-usage")await requestAgyQuota(t,"agy");return R(t,s.id,!0,n)},o[7]=n');
  new Script(source);
  return Buffer.from(source);
}

function run(action,resources,backup) {
  return renderer.run(action,resources,backup,{transform,accepted});
}
if(require.main===module) console.log(run(...process.argv.slice(2)));
module.exports={transform,run,accepted};
