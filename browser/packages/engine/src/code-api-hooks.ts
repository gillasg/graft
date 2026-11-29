// Capability and document hooks: events, downloads, lifts and the page's own functions.
// Evaluated in the same sandbox realm as code-api.ts.
export const browserCapabilityApi = `
function __event(target, event, options = {}) {
  var started = __call({op:'event',target,action:'subscribe',event,...(options.frameId ? {frameId:options.frameId,frameKey:options.frameKey} : {})});
  var id, ready = started.then(result=>{id=result.data.subscriptionId;return id;});
  var cancelled = false, consumed;
  async function dispose() {cancelled=true;await ready;return __call({op:'event',target,action:'dispose',subscriptionId:id});}
  async function consume() {
    await ready;
    var deadline=Date.now()+(options.timeoutMs ?? 10000);
    try {
      while(!cancelled && Date.now()<deadline) {
        var result=await __call({op:'event',target,action:'poll',subscriptionId:id,timeoutMs:Math.min(1000,deadline-Date.now())});
        if(result.data.dropped)console.warn('Event buffer dropped '+result.data.dropped+' entries; narrow the event and verify the outcome');
        for(var item of result.data.events) if(!options.predicate || options.predicate(item.params)) return item;
      }
      throw Error(cancelled ? 'Event subscription disposed' : 'TIMEOUT: browser event not observed');
    } finally {await dispose().catch(()=>{});}
  }
  return Object.freeze({ready,dispose,then:(resolve,reject)=>(consumed??=consume()).then(resolve,reject)});
}
// Picks one frame of page.frames(): an exact frameKey or frameId (or the frame itself) first, so
// two frames on one URL stay apart; then an index, a name, 'srcdoc' for about:srcdoc frames
// (which have no URL of their own), and last a URL substring, the first match as before.
function __matchFrame(list, match) {
  if (typeof match === 'number') return list[match];
  var spec = typeof match === 'string' ? {any: match} : match || {};
  var key = spec.frameKey ?? spec.any, id = spec.frameId ?? spec.any;
  var hit = (key !== undefined && list.find((f) => f.frameKey === key)) || (id !== undefined && list.find((f) => f.frameId === id));
  if (hit || spec.frameKey !== undefined || spec.frameId !== undefined) return hit || undefined;
  if (spec.any !== undefined) {
    var named = list.find((f) => String(f.name || '') === spec.any);
    if (named) return named;
    if (/^(about:)?srcdoc$/i.test(spec.any)) spec = {url: 'about:srcdoc', srcdoc: true};
    else return list.find((f) => String(f.url || '').includes(spec.any));
  }
  var found = list.filter((f) => (!spec.name || String(f.name || '') === spec.name) && (!spec.url || String(f.url || '').includes(spec.url)));
  if (!spec.name && !spec.url) return spec.index !== undefined ? list[spec.index] : undefined;
  if (spec.index !== undefined) return found[spec.index] || (found.length ? undefined : list[spec.index]);
  if (spec.srcdoc && found.length > 1) throw Error('FRAME_AMBIGUOUS: ' + found.length + ' about:srcdoc frames; pass one frameKey from page.frames() (' + found.map((f) => f.frameKey).join(', ') + ') or {url: "about:srcdoc", index}');
  return found[0];
}
// A frame's url and name read both ways: f.url as text (f.url.includes('x'), \`\${f.url}\`, JSON)
// and Playwright's f.url() call. Calling a plain string threw "f.url is not a function".
function __textOrCall(value) {
  var text = String(value ?? '');
  var read = () => text;
  for (var method of ['includes', 'startsWith', 'endsWith', 'indexOf', 'match', 'split', 'slice', 'replace', 'toLowerCase', 'toUpperCase', 'trim', 'search', 'at'])
    ((m) => { read[m] = (...args) => text[m](...args); })(method);
  Object.defineProperty(read, 'length', {value: text.length});
  read.toString = read.valueOf = read.toJSON = () => text;
  read[Symbol.toPrimitive] = () => text;
  return read;
}
function __framePage(target, info) {
  var scoped={frameId:info.frameId,frameKey:info.frameKey};
  var call=async(action,fields={})=>(await __step({op:'frames',target,action,...scoped,...fields})).data;
  return Object.freeze({...info,url:__textOrCall(info.url),name:__textOrCall(info.name),
    evaluate:(fn,arg)=>call('evaluate',{expression:__expression(fn,arg)}),
    cdp:(method,params={})=>call('cdp',{method,params}),
    snapshot:()=>call('snapshot'),
    click:element=>call('click',typeof element==='number'?{backendNodeId:element}:{selector:element}),
    fill:(element,value)=>call('fill',{...(typeof element==='number'?{backendNodeId:element}:{selector:element}),value}),
    locator:selector=>Object.freeze({click:()=>call('click',{selector}),fill:value=>call('fill',{selector,value})}),
    getByRole:(role,options={})=>Object.freeze({click:async()=>{var state=await call('snapshot');var nodes=state.nodes.filter(n=>n.role===role && (options.name===undefined || n.name===options.name));if(nodes.length!==1)throw Error('Expected exactly one frame control');return call('click',{backendNodeId:nodes[0].backendNodeId});},fill:async value=>{var state=await call('snapshot');var nodes=state.nodes.filter(n=>n.role===role && (options.name===undefined || n.name===options.name));if(nodes.length!==1)throw Error('Expected exactly one frame control');return call('fill',{backendNodeId:nodes[0].backendNodeId,value});}}),
    upload:(selector,files)=>__step({op:'upload',target,selector,files,...scoped}),
    press:(keys)=>__step({op:'keys',target,keys,...scoped}),
    waitForEvent:(event,options={})=>__event(target,event,{...options,...scoped}),
  });
}
// page.frames() and page.network.list() are async; Playwright's frames() is not. A call without
// await (page.frames().find(...), .map(...)) still answers with a promise of the array method's
// result, and a for...of over it says to await it, instead of "is not a function".
function __listPromise(promise, name) {
  for (var method of ['find', 'filter', 'map', 'forEach', 'some', 'every', 'findIndex', 'includes', 'slice', 'at', 'flatMap', 'reduce', 'join'])
    ((m) => { promise[m] = (...args) => promise.then((list) => list[m](...args)); })(method);
  promise[Symbol.iterator] = () => { throw Error('CODE_ERROR: ' + name + '() returns a promise of an array: for (const item of await ' + name + '())'); };
  return promise;
}
// network.stop() hands back what it recorded as an array, so (await page.network.stop()).map works.
async function __networkStop(target) {
  var list = await __call({network:'list', target}).catch(() => []);
  var entries = Array.isArray(list) ? list : (list && Array.isArray(list.entries) ? list.entries : []);
  var reply = await __call({network:'stop', target});
  if (reply && typeof reply === 'object' && !Array.isArray(reply))
    for (var key of Object.keys(reply)) if (!(key in entries)) Object.defineProperty(entries, key, {value: reply[key], enumerable: false});
  return entries;
}
function __expression(fn,arg) { if (fn && typeof fn==='object') throw Error('INVALID_INPUT: pass a function or a condition string. An object is not page code.'); return typeof fn==='function' ? '('+fn.toString()+')('+(JSON.stringify(arg) ?? '')+')' : fn; }
// Written in 1M-character pieces (whole base64 quads, whole surrogate pairs), so a large file
// never becomes one oversized message.
async function artifact(name,data) {
  if (typeof Blob!=='undefined' && data instanceof Blob) data=new Uint8Array(await data.arrayBuffer());
  // Anything that isn't bytes (objects, arrays of rows) is saved as JSON.
  else if (data && typeof data==='object' && !ArrayBuffer.isView(data) && !(data instanceof ArrayBuffer) && !(Array.isArray(data) && data.every(n=>typeof n==='number'))) data=JSON.stringify(data,null,2);
  var base64=typeof data!=='string', value=base64?__encodeBytes(data):data, size=1000000, at=0, result;
  do {
    var end=Math.min(value.length,at+size);
    var last=value.charCodeAt(end-1);
    if(!base64 && end<value.length && last>=0xD800 && last<=0xDBFF) end--;
    result=await __call({workspace:at?'append':'artifact',name,value:value.slice(at,end),base64});
    at=end;
  } while(at<value.length);
  return {...result,bytes:base64?Math.floor(value.length*3/4)-(value.endsWith('==')?2:value.endsWith('=')?1:0):new TextEncoder().encode(value).length};
}
// {partial: true} keeps a partial answer under partial/: it is what a stopped or budget-limited run delivers from.
var __checkpointName=(name,options)=>options&&options.partial?'partial/'+String(name):name;
var checkpoint=(name,value,options={})=>__call({workspace:'checkpoint',name:__checkpointName(name,options),value});
var loadCheckpoint=(name,options={})=>__call({workspace:'load',name:__checkpointName(name,options)});
var saveHelper=(name,fn)=>__call({workspace:'helper',name,value:typeof fn==='function'?'('+fn.toString()+')':fn});
var loadHelper=async name=>eval(await __call({workspace:'loadHelper',name}));
var showImage=async name=>{await __call({workspace:'image',name});return {displayed:true,path:name};};
var __hasDelivered=false,__deliveryValue;
var finish_from_js=({expression})=>{__deliveryValue=eval(expression);__hasDelivered=true;return {delivered:true};};
var reconnect=()=>browser.page(__lastTarget).reconnect();
`;
export const browserDocumentApi = `
function __pageFunctions() {
  var out = [];
  for (var key of Object.getOwnPropertyNames(window)) {
    try {
      var value = window[key];
      if (typeof value === 'function' && key !== 'window' && key.indexOf('__') !== 0)
        out.push({name: key, arity: value.length});
    } catch (error) {}
  }
  return out.sort((left, right) => left.name.localeCompare(right.name));
}
async function __readPdfText(options = {}) {
  var root=window;
  if(options.selector) {
    var selected=document.querySelector(options.selector);
    if(!selected)throw Error('PDF_TEXT_UNAVAILABLE: viewer selector was not found');
    root=selected.contentWindow || window;
  }
  var queue=[root],seen=new Set(),documents=[],layers=[];
  while(queue.length && seen.size<64) {
    var w=queue.shift(); if(seen.has(w))continue; seen.add(w);
    try {
      var d=w.document;
      var pdf=w.PDFViewerApplication?.pdfDocument;
      if(!pdf && w.PDFVar?._transport?.loadingTask?.promise) pdf=await w.PDFVar._transport.loadingTask.promise;
      if(pdf && typeof pdf.getPage==='function')documents.push({pdf,url:w.location.href});
      else {
        var rendered=[...d.querySelectorAll('.textLayer')].map(e=>e.innerText || e.textContent || '').filter(Boolean);
        if(rendered.length)layers.push({url:w.location.href,pages:rendered});
      }
      for(var f of d.querySelectorAll('iframe,frame'))if(f.contentWindow)queue.push(f.contentWindow);
    } catch(error) { if(!/SecurityError|cross-origin|Blocked a frame/i.test(String(error)))throw error; }
  }
  if(documents.length>1)throw Error('AMBIGUOUS_PDF: choose a viewer iframe with {selector}');
  if(!documents.length) {
    if(layers.length===1)return {source:'rendered-text',url:layers[0].url,pages:layers[0].pages.map((text,i)=>({page:i+1,text})),partial:true,warning:'Only rendered text layers were available; page numbers may not match the document. Use screenshots for missing pages.'};
    throw Error('PDF_TEXT_UNAVAILABLE: no readable PDF.js document found. Use frame handles for cross-origin content or screenshots for image-only PDFs.');
  }
  var viewer=documents[0],total=viewer.pdf.numPages;
  var from=Math.max(1,options.from || 1),to=Math.min(total,options.to || total,from+99);
  var budget=Math.min(800000,Math.max(1000,options.maxChars || 200000)),pages=[],clipped=false;
  for(var i=from;i<=to;i++) {
    var content=await (await viewer.pdf.getPage(i)).getTextContent();
    var text=content.items.map(item=>item.str+(item.hasEOL?'\\n':' ')).join('').trim();
    var take=text.slice(0,budget);pages.push({page:i,text:take,truncated:take.length!==text.length});budget-=take.length;
    if(take.length!==text.length || budget<=0){clipped=i<total || take.length!==text.length;break;}
  }
  return {source:'pdfjs',url:viewer.url,totalPages:total,pages,partial:clipped || from!==1 || to!==total,
    ...(pages.every(p=>!p.text)?{warning:'No text extracted; this may be an image-only PDF. Use screenshots.'}:{})};
}
`;
