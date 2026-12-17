'use strict';
const fs=require('node:fs');
const path=require('node:path');

function cleanChoice(o){
  if(Array.isArray(o.options))return {group:o.group,name:o.name,options:o.options.map(cleanChoice)};
  return {value:o.value,name:o.name};
}

function clean(provider,result){
  if(provider==='agydesktop' && result.models?.availableModels?.length){
    const {currentModelId,availableModels}=result.models;
    return {models:{currentModelId,availableModels:availableModels.map(({modelId,name})=>({modelId,name}))}};
  }
  if(provider!=='dsh')return;
  const configOptions=(result.configOptions||[])
    .filter(o=>o.type==='select' && ['model','thought_level'].includes(o.category))
    .map(({id,name,type,category,currentValue,options})=>({
      id,name,type,category,currentValue,options:options.map(cleanChoice)
    }));
  const selector=configOptions.find(x=>x.category==='model');
  if(!selector?.options.length)return;
  const patch=fs.readFileSync(path.join(__dirname,'dsh-model.yml'),'utf8');
  const group=patch.match(/^\s*provider:\s*([\w.-]+)/m)?.[1];
  const model=patch.match(/^\s*model:\s*([\w.-]+)/m)?.[1];
  const preferred=JSON.stringify([group,model]);
  const choices=selector.options.flatMap(o=>o.options||[o]);
  if(choices.some(o=>o.value===preferred))selector.currentValue=preferred;
  return {configOptions};
}

function forProvider(provider){
  const file=path.join(__dirname,provider+'.models.json');
  function load(){
    return fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{};
  }
  function observe(result){
    try{
      const next=clean(provider,result);
      if(!next)return;
      const prev=load();
      if(next.models && next.models.availableModels.some(m=>m.modelId===prev.models?.currentModelId))
        next.models.currentModelId=prev.models.currentModelId;
      const data=JSON.stringify(next);
      if(data===JSON.stringify(prev))return;
      const stage=file+'.'+process.pid+'.tmp';
      fs.writeFileSync(stage,data,'utf8');
      fs.renameSync(stage,file);
    }catch{
      process.stderr.write('Could not update local ACP model catalog\n');
    }
  }
  return {load,observe};
}
module.exports={forProvider};
