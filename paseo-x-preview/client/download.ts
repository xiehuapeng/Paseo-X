// Web and Electron can save locally. Native clients use the host's Files menu.
type Browser = {
  atob(encoded:string):string;
  Blob:new (parts:Uint8Array[])=>object;
  URL:{createObjectURL(value:object):string;revokeObjectURL(url:string):void};
  document?:{createElement(name:"a"):{download:string;href:string;click():void}};
};
export async function save(name:string,size:number,read:(offset:number,length:number)=>Promise<string>,
  progress:(percent:number)=>void) {
  const browser=globalThis as unknown as Browser;
  if(!browser.document || size>64*1024*1024)return false;
  const parts:Uint8Array[]=[];
  const block=512*1024;
  for(let offset=0;offset<size;offset+=block){
    const length=Math.min(size-offset,block);
    const data=browser.atob(await read(offset,length));
    if(data.length!==length)throw Error("文件已变化");
    parts.push(Uint8Array.from(data,c=>c.charCodeAt(0)));
    progress(Math.round((offset+length)*100/size));
  }
  const link=browser.document.createElement("a");
  link.download=name;
  link.href=browser.URL.createObjectURL(new browser.Blob(parts));
  link.click();
  setTimeout(()=>browser.URL.revokeObjectURL(link.href),60000);
  return true;
}
