import {fileHistoryDirection,isZenShortcut} from './keyboard-shortcuts.mjs';
import {normalizeInputTransaction,normalizeClipboardInput} from './editor-input.mjs';
import {matchOverview} from './match-overview.mjs';
import {threadOverview} from './thread-overview.mjs';
import {mountOutlineResize} from './outline-resize.mjs';
import {quickFileMatches} from './file-search.mjs';
import {mountBreadcrumbs} from './breadcrumbs.mjs';
import {mountExplorer} from './explorer.mjs';
import {mountExplorerSplit} from './explorer-split.mjs';
import {markerOffset,mountMarkerTree} from './marker-tree.mjs';
import {linkFileReferences,mountFileMentions} from './file-references.mjs';
import {resizedImageSource,imageCaption} from './image-size.mjs';
import {confirmAction,requestText} from './dialogs.mjs';
import {createImageTools,imageRanges,imageID,imageLink,imagePath} from './markdown-images.mjs';
import {mountPDF} from './pdf-reader.mjs';
import {createDiscussionView} from './discussion-view.mjs';
import {createDiscussionRetention} from './discussion-lifetime.mjs';
import {createReviewSync,prepareWorkMode} from './review-sync.mjs';
import {codePointsToEditorUnits as toUnits,editorUnitsToRawUnits as toRawUnits,rawUnitsToCodePoints,replacementFor} from './coordinates.mjs';
import {sourceSpans,resolveSourcePassage} from './passages.mjs';
import {createThreadNavigator} from './thread-navigation.mjs';
import {createNavigationController,createRequestGate,createFrameNavigator} from './navigation.mjs';
import {createDocumentSession,createSurfaceSession} from './document-session.mjs';
import {compareThreadPosition,createAppStore,selectVisibleThreads,selectThreadSequence,stepThread} from './app-state.mjs';
import {apply as applyReview,accepted as acceptedReview,ranges as reviewRanges,label as reviewLabel,pointLength} from './review-model.mjs';
import {reviewTracking,reviewEffect,remoteReview,operationsFor} from './review-editor.mjs';
import {prepareHTMLPreview,sourceOffsets} from './html-source.mjs';
import {createComposers} from './composer.mjs';
import {cardReference,mountTasks} from './tasks.mjs';
import {mountHistory} from './history.mjs';
import {formatJSON} from './json-format.mjs';
import {mountMappedMarkdown,renderMarkdown} from './markdown-render.mjs';
import {markdownMathRanges} from './markdown-source.mjs';
import {markdownLinks} from './markdown-links.mjs';
import {markdownListLines} from './markdown-lists.mjs';
import {markerRanges} from './markdown-markers.mjs';
import {linkThreadReferences} from './thread-references.mjs';
import {textSelection,updateNativeTextSelection} from './text-selection.mjs';
import {createThreadSpotlight} from './thread-spotlight.mjs';
import {createThreadPreviews,threadMarkPositions} from './thread-previews.mjs';
import {createThreadSearchView} from './thread-search-view.mjs';
import {mountMarkdownContents} from './markdown-contents.mjs';
import {createFileHistory,mountFileHistory} from './file-history.mjs';
import {createGitDialog} from './git-dialog.mjs';
import {documentSearch,documentSearchShortcut} from './document-search.mjs';
import {basicSetup} from 'codemirror';
import {EditorState, StateEffect, StateField, Compartment, Text, RangeSet, Transaction} from '@codemirror/state';
import {EditorView, Decoration, ViewPlugin, keymap, WidgetType, gutter, GutterMarker} from '@codemirror/view';
import {Chunk,diff} from '@codemirror/merge';
import {TaskList, Table} from '@lezer/markdown';
import {undo, redo, indentWithTab, isolateHistory} from '@codemirror/commands';
import {markdown} from '@codemirror/lang-markdown';
import {python} from '@codemirror/lang-python';
import {html} from '@codemirror/lang-html';
import {json} from '@codemirror/lang-json';
import {syntaxTree, syntaxHighlighting, HighlightStyle, ensureSyntaxTree, foldable, foldEffect, foldedRanges, unfoldEffect, unfoldAll} from '@codemirror/language';
import {codeLanguage,shellLanguage} from './code-languages.mjs';
import {mountPythonOutline} from './python-outline.mjs';
import {pythonIndentation} from './python-indentation.mjs';
import {pythonScopeView} from './python-scope.mjs';
import {pythonNavigation,pythonPosition,definitionOffset,chooseDefinition} from './python-navigation.mjs';
import {tags,highlightTree,classHighlighter} from '@lezer/highlight';
import * as THREE from 'three';
import {STLLoader} from 'three/addons/loaders/STLLoader.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {SVGRenderer} from 'three/addons/renderers/SVGRenderer.js';

const $ = selector => document.querySelector(selector);
const token = $('meta[name=looking-glass-token]').content;
const root = $('.root-label').textContent;
const authorKey='looking-glass-author:'+root;
let authorName=localStorage.getItem(authorKey)?.trim()||'User';
const appStore=createAppStore({zen:localStorage.getItem('looking-glass-zen')==='true',reviewPreference:localStorage.getItem('looking-glass-review-mode:'+root)==='true',scope:localStorage.getItem('looking-glass-thread-scope:'+root)||'file',isUnread:isThreadUnread});
const threadPreviews=createThreadPreviews($('#threads'),$('#surface'),readThreadPreviewPositions);
const threadSpotlight=createThreadSpotlight($('.discussion-sidebar'),()=>appStore.state);
function clearSpotlight(){appStore.dispatch({type:'SPOTLIGHT_CLEARED'});}
function clearThreadFocus(){appStore.dispatch({type:'FOCUS_CLEARED'});}
const threadSearch=createThreadSearchView($('.discussion-sidebar'),{onInput:()=>{cancelSidebarNavigation();if(contextVisit)guard(returnFromOriginal)();appStore.dispatch({type:'FILTERS_CHANGED',filters:{searchQuery:$('#thread-search').value}});clearSpotlight();},onOpen:guard(focusThreadCard),onRefresh:filterThreads,loadIndex:async (etag,review)=>{
  const response=await fetch('/api/thread-search-index'+(review?'?review='+review:''),{headers:{'X-Looking-Glass-Token':token,...(etag?{'If-None-Match':etag}:{})}});
  if(!response.ok&&response.status!==304)throw new Error('Unable to search other discussions.');
  return {data:response.status===304?null:await response.json(),etag:response.headers.get('ETag')};
}});
const composers=createComposers({token,api,onError:message=>notify(message,true)});
const tabs = new Map();

let changingWorkMode=false;
let approvalTarget=null;
const TASKS='looking-glass://tasks';
const HISTORY='looking-glass://history',ORIGINAL='looking-glass://thread/';
let contextVisit=null;
let restoreReady=Promise.resolve();
async function readTab(path){
  if(path===TASKS)return {content:'',version:null,kind:'tasks'};
  if(path===HISTORY)return {content:'',version:null,kind:'history'};
  if(path.startsWith(ORIGINAL)){
    const match=path.slice(ORIGINAL.length).match(/^(\d+)\/original(?:\/(\d+))?$/);if(!match)throw new Error('Invalid context tab.');
    const file=await api('threads/'+match[1]+(match[2]?'/messages/'+match[2]:'')+'/original');
    const thread=appStore.state.threads.find(t=>t.id===Number(match[1]));
    return {content:file.content,version:file.origin.snapshot_hash,sourcePath:file.path,origin:file.origin,kind:'original',threadId:Number(match[1]),messageId:match[2]?Number(match[2]):null,resolvedAtOpen:!!thread?.resolved,contextMessages:thread?.messages.map(m=>m.id),contextReview:thread?.review_context||thread?.review_id||discussionReview()};
  }
  const info=await api('stat?'+new URLSearchParams({path}));
  if(info.too_large)return {...info,content:'',kind:'oversized'};
  if(ext(path)==='pdf')return api('pdf?'+new URLSearchParams({path}));
  return ext(path)==='stl'||isImage(path)?{content:'',version:null}:api('file?'+new URLSearchParams({path}));
}
function openOriginal(id,message){return openFile(ORIGINAL+id+'/original'+(message?'/'+message:''));}
async function returnFromOriginal(){
  if(!contextVisit)return;
  if(contextVisit.path)await openFile(contextVisit.path);
  else await closeTab(appStore.state.displayedDocument,true);
}
function discussionPath(e=entry(),path=appStore.state.displayedDocument){return e?.kind==='original'?e.sourcePath:e?.kind==='tasks'?null:e?.kind==='history'?e.history?.target?.path||null:e?.kind==='oversized'?null:path;}
function discussionReview(e=entry()){return e?.kind==='original'?e.contextReview:e?.workMode==='review'?e.review?.id:null;}
let expandedFolders=new Set();try{expandedFolders=new Set(JSON.parse(localStorage.getItem('looking-glass-folders:'+root)||'[]'));}catch{}
let zenCollapsed=false;
const zenExpandedThreads=new Set();
let collapsedThreads=new Set();try{collapsedThreads=new Set(JSON.parse(localStorage.getItem('looking-glass-collapsed-threads:'+root)||'[]'));}catch{}
function rememberCollapsed(){localStorage.setItem('looking-glass-collapsed-threads:'+root,JSON.stringify([...collapsedThreads]));}
let quickPaths=[],quickMatches=[],quickIndex=0,quickRequest=0;
let view = null, cleanup = () => {}, pending = null;
let polling = false, saving = false, refreshNumber = 0, fileMutation = null;
let selectingText = false, selectionFrame = 0, postingComment = false;
let pressedPassage=null,passageActivation=0;
let passagePosition=null;
let jsonlSearch = null;
let renderedPreview=null,renderedSelection=null,renderedJump=null;
let contentsController=null;
let outlineController=null,historyControls=null;
const markdownViews=new Set();
function markdownSelection(){for(const rendered of markdownViews){if(rendered.host.isConnected){const selection=rendered.selection();if(selection)return selection;}}return null;}
function markdownSpans(){const e=entry();return view?view.state.field(spanField):e?(e.dirty&&e.state?e.state.field(spanField):spansFor(appStore.state.threads,e.content)).map(span=>({...span,from:toRawUnits(e.content,span.from),to:toRawUnits(e.content,span.to)})):[];}
function currentReviewRanges(normalized=false){const e=entry();return e?.review&&e.workMode==='review'?reviewRanges(e.reviewSegments||e.review.segments,normalized):[];}
function refreshMarkdownHighlights(){imageTools.refresh();if(entry()?.kind==='original')return;const spans=markdownSpans();for(const rendered of markdownViews){if(rendered.host.isConnected)rendered.highlight(spans,appStore.state.focusedThread);else markdownViews.delete(rendered);}}


function readThreadPreviewPositions(threads){
  const ids=new Set(threads.filter(t=>t?.path===appStore.state.displayedDocument&&t.anchor_status==='attached').map(t=>t.id));
  if(renderedPreview){
    const layout=renderedPreview.threadPreviewLayout;
    if(!layout)return null;
    const points=new Map([...layout.points].filter(([id])=>ids.has(id)));
    return {...layout,points,top:renderedPreview.frame.getBoundingClientRect().top,scroller:null};
  }
  const surface=$('#surface'),scroller=view?.scrollDOM||surface;
  const top=scroller.getBoundingClientRect().top,scrollTop=scroller.scrollTop,origin=top-scrollTop;
  const points=threadMarkPositions(surface,ids,origin);
  if(view){
    for(const {id,from} of view.state.field(spanField)){
      if(!ids.has(id)||points.has(id)&&from>=view.viewport.from&&from<=view.viewport.to)continue;
      const line=view.lineBlockAt(from);
      const coordinates=view.coordsAtPos(from);
      const center=coordinates?(coordinates.top+coordinates.bottom)/2:
        view.documentTop+line.top+Math.min(line.height,view.defaultLineHeight)/2;
      points.set(id,center-origin);
    }
  }
  return {scroller,top,scrollTop,height:scroller.clientHeight,scrollHeight:scroller.scrollHeight,points};
}

function previewMessage(type,data={}){const preview=renderedPreview;if(preview?.ready)preview.frame.contentWindow.postMessage({lookingGlass:preview.channel,type,...data},'*');}
let alignHTMLThreadPreviews=false;
function configureHTMLThreadPreviews(){
  const report=renderedPreview;
  if(!report?.ready||report.measureThreadPreviews===alignHTMLThreadPreviews)return;
  report.measureThreadPreviews=alignHTMLThreadPreviews;
  report.threadPreviewLayout=null;
  previewMessage('measure-thread-previews',{enabled:alignHTMLThreadPreviews});
}
function previewThreads(){
  const e=entry();if(!renderedPreview||!e)return;
  const draft=e.dirty?new Map((e.state?.field(spanField)||[]).map(span=>[span.id,{from:toRawUnits(e.content,span.from),to:toRawUnits(e.content,span.to)}])):null;
  const offsets=sourceOffsets(e.content,appStore.state.threads.filter(t=>t.path===appStore.state.displayedDocument&&t.anchor_kind==='source').flatMap(t=>[t.start,t.end]));
  previewMessage('review',{changes:currentReviewRanges()});
  previewMessage('threads',{threads:appStore.state.threads.filter(t=>t.path===appStore.state.displayedDocument&&(t.anchor_kind==='rendered'||t.anchor_kind==='source'&&t.anchor_status==='attached'&&(!draft||draft.has(t.id)))).map(t=>({id:t.id,render_anchor:t.render_anchor,resolved:t.resolved,source:t.anchor_kind==='source'?(draft?.get(t.id)||{from:offsets.get(t.start),to:offsets.get(t.end)}):null})),active:appStore.state.focusedThread});
}
async function captureHTMLSelection(){
  const preview=renderedPreview;if(!preview?.ready)return;
  const requestId=crypto.randomUUID();preview.requests??=new Map();
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{preview.requests.delete(requestId);reject(new Error('The HTML preview did not respond. Select the passage again.'));},2000);
    preview.requests.set(requestId,()=>{clearTimeout(timer);resolve();});previewMessage('capture',{requestId});
  });
  if(renderedPreview!==preview)throw new Error('The document changed. Select the passage again.');
}
async function suspendHTMLPreview(){
  const preview=renderedPreview;if(!preview?.ready)return;
  const requestId=crypto.randomUUID();preview.requests??=new Map();
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{preview.requests.delete(requestId);reject(new Error('The HTML preview did not respond. Try opening the report again.'));},2000);
    preview.requests.set(requestId,()=>{clearTimeout(timer);resolve();});previewMessage('suspend',{requestId});
  });
  const surface=tabs.get(preview.path)?.htmlSurface;
  if(surface?.preview===preview&&renderedPreview===preview){surface.selection=renderedSelection;surface.jump=renderedJump;}
}
function htmlSelection(){
  const source=renderedSelection?.source,text=entry()?.content;
  if(!source||typeof text!=='string'||!Number.isInteger(source.from)||!Number.isInteger(source.to)||source.from<0||source.to<=source.from||source.to>text.length)return null;
  return {start:rawUnitsToCodePoints(text,source.from),end:rawUnitsToCodePoints(text,source.to)};
}
let fontStep = Math.max(-4,Math.min(12,Number(localStorage.getItem('looking-glass-font-step'))||0));
function applyFontSize(){document.documentElement.style.setProperty('--document-font-size',(14+fontStep)+'px');document.documentElement.style.setProperty('--prose-font-size',(18+fontStep)+'px');document.documentElement.style.setProperty('--document-font-step',fontStep+'px');view?.requestMeasure();}
const themeSlot = new Compartment(), liveSlot = new Compartment(), gitSlot=new Compartment(),workLockSlot=new Compartment();
const selectionSettled = StateEffect.define();
const baselineEffect=StateEffect.define();
const diffConfig={scanLimit:1000,timeout:50};
const gitField=StateField.define({
  create:()=>({base:null,chunks:[]}),
  update(value,tr){
    for(const effect of tr.effects)if(effect.is(baselineEffect)){
      const base=effect.value===null?null:Text.of(effect.value.replace(/\r\n/g,'\n').split('\n'));
      if(base===value.base||(base&&value.base&&base.eq(value.base)))return value;
      return {base,chunks:base?Chunk.build(base,tr.state.doc,diffConfig):[]};
    }
    return tr.docChanged&&value.base?{base:value.base,chunks:Chunk.updateB(value.chunks,value.base,tr.state.doc,tr.changes,diffConfig)}:value;
  }
});
class GitMarker extends GutterMarker {
  constructor(kind,removed=false){super();this.kind=kind;this.removed=removed;}
  eq(other){return this.kind===other.kind&&this.removed===other.removed;}
  toDOM(){const el=document.createElement('span');el.className='git-marker '+this.kind+(this.removed?' removed':'');el.title=(this.kind==='added'?'Added line':this.kind==='changed'?'Changed line':'Removed lines')+(this.removed&&this.kind?' · Removed lines':'')+' since last commit';el.setAttribute('aria-label',el.title);return el;}
}
const gitGutter=gutter({class:'git-gutter',renderEmptyElements:true,initialSpacer:()=>new GitMarker(''),markers(v){
  const {base,chunks}=v.state.field(gitField),doc=v.state.doc,markers=new Map();if(!base)return RangeSet.empty;
  const put=(pos,kind,removed=false)=>{const existing=markers.get(pos);markers.set(pos,new GitMarker(kind||existing?.kind||'',removed||existing?.removed||false));};
  for(const chunk of chunks){
    const first=doc.lineAt(Math.min(chunk.fromB,doc.length));
    if(chunk.fromB===chunk.toB){put(first.from,'',true);continue;}
    const last=doc.lineAt(Math.min(chunk.toB-1,doc.length));
    const oldCount=chunk.fromA===chunk.toA?0:base.lineAt(Math.min(chunk.toA-1,base.length)).number-base.lineAt(chunk.fromA).number+1;
    for(let number=first.number;number<=last.number;number++)put(doc.line(number).from,number-first.number<oldCount?'changed':'added');
    if(oldCount>last.number-first.number+1)put(last.from,'',true);
  }
  return RangeSet.of([...markers].sort((a,b)=>a[0]-b[0]).map(([pos,marker])=>marker.range(pos)));
},lineMarkerChange:u=>u.docChanged||u.transactions.some(t=>t.effects.some(e=>e.is(baselineEffect)))});
const spansEffect = StateEffect.define();
const spanField = StateField.define({
  create: () => [],
  update(spans, tr) {
    if(tr.docChanged)spans = spans.map(s => ({...s, from:tr.changes.mapPos(s.from,1), to:tr.changes.mapPos(s.to,-1)})).filter(s => s.from < s.to);
    for(const effect of tr.effects) if(effect.is(spansEffect)) spans = effect.value;
    return spans;
  },
  provide: field => EditorView.decorations.from(field, spans => Decoration.set(spans.map(s => Decoration.mark({class:'passage-highlight' + (s.resolved?' resolved-passage':''), attributes:{'data-anchor':String(s.id)}}).range(s.from,s.to)),true))
});
const discussionOverview=threadOverview(spanField,guard(id=>jump(id,null,true)));
// Focus has its own small decoration set; selecting a discussion does not
// invalidate every passage mark in a heavily annotated document.
const threadFocusEffect=StateEffect.define();
const threadFocusField=StateField.define({
  create:()=>({id:null,marks:Decoration.none}),
  update(value,tr){
    const effect=tr.effects.find(e=>e.is(threadFocusEffect));
    const id=effect?effect.value:value.id;
    if(!effect&&!tr.docChanged&&tr.startState.field(spanField)===tr.state.field(spanField))return value;
    const spans=tr.state.field(spanField).filter(s=>s.id===id&&!s.resolved);
    return {id,marks:Decoration.set(spans.map(s=>Decoration.mark({class:'focused-highlight'}).range(s.from,s.to)),true)};
  },
  provide:field=>EditorView.decorations.from(field,value=>value.marks)
});
const colors = HighlightStyle.define([
  {tag:tags.keyword,color:'#ad5ded'}, {tag:tags.string,color:'#4a9c80'},
  {tag:tags.number,color:'#c68b45'}, {tag:tags.comment,color:'#858392',fontStyle:'italic'},
  {tag:[tags.propertyName,tags.atom],color:'#639bb5'}, {tag:tags.function(tags.variableName),color:'#8b72dc'}
]);
const theme = () => EditorView.theme({
  '&':{height:'100%',color:'var(--text)',backgroundColor:'var(--paper)'},
  '.cm-scroller':{fontFamily:'var(--mono)',fontSize:'var(--document-font-size)',lineHeight:'1.7'},
  '.cm-content':{padding:'32px 0'},
  '.cm-line':{padding:'0 28px'},
  '.cm-gutters':{backgroundColor:'var(--paper)',color:'var(--muted)',border:'none',fontFamily:'var(--mono)',fontSize:'12px',fontVariantNumeric:'tabular-nums'},
  '.cm-activeLine, .cm-activeLineGutter':{backgroundColor:'var(--active-line)'},
  '.cm-cursor':{borderLeftColor:'var(--purple)'},
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground':{backgroundColor:'var(--selection)'},
  '.cm-selectionMatch':{backgroundColor:'var(--occurrence-bg)',color:'var(--occurrence-text)',boxShadow:'inset 0 -1px var(--occurrence-edge)',borderRadius:'2px'},
  '.cm-selectionMatch span':{color:'inherit'},
  '.cm-searchMatch .cm-selectionMatch':{backgroundColor:'transparent',boxShadow:'none',color:'inherit'},
  '.cm-searchMatch':{backgroundColor:'var(--selection)',outline:'1px solid var(--purple)'},
  '.cm-panels':{backgroundColor:'var(--panel)',color:'var(--text)'},
  '.cm-panel input, .cm-panel button':{color:'var(--text)',background:'var(--paper)'}
},{dark:document.documentElement.dataset.theme === 'dark'});

const blockSourceEffect=StateEffect.define();
const blockEditing=StateField.define({create:()=>null,update(value,tr){
  if(value)value={...value,from:tr.changes.mapPos(value.from),to:tr.changes.mapPos(value.to)};
  for(const effect of tr.effects)if(effect.is(blockSourceEffect))value=effect.value;
  return value;
}});
class MarkdownTable extends WidgetType {
  constructor(source,from,spans,review=[]){super();this.source=source;this.from=from;this.spans=spans;this.focused=appStore.state.focusedThread;this.review=review.filter(r=>r.from<=from+source.length&&r.to>=from);}
  eq(other){return this.source===other.source&&this.from===other.from&&this.focused===other.focused&&JSON.stringify(this.spans)===JSON.stringify(other.spans)&&JSON.stringify(this.review)===JSON.stringify(other.review);}
  updateDOM(el,_view,previous){
    if(this.source!==previous.source||this.from!==previous.from)return false;
    // Annotation updates must keep the DOM holding a native cell selection.
    // The mapped renderer defers highlight changes while that selection is live.
    el._markdown.setReview(this.review);el._markdown.highlight(this.spans,this.focused);return true;
  }
  toDOM(v){
    const el=document.createElement('div');el.className='md-table';
    const edit=document.createElement('button');edit.className='markdown-source-edit';edit.textContent='Edit source';edit.setAttribute('aria-label','Edit table source');
    edit.onclick=()=>{v.dispatch({effects:blockSourceEffect.of({from:this.from,to:this.from+this.source.length,kind:'table'}),selection:{anchor:this.from}});v.focus();};
    const table=document.createElement('div');el.append(edit,table);
    const rendered=mountMappedMarkdown(table,this.source,this.from,highlightMarkdown);rendered.setReview(this.review);rendered.highlight(this.spans,this.focused);markdownViews.add(rendered);el._markdown=rendered;
    return el;
  }
  destroy(el){markdownViews.delete(el._markdown);}
  ignoreEvent(){return true;}
}
class MarkdownSourceControl extends WidgetType {
  constructor(kind='table'){super();this.kind=kind;}
  eq(other){return this.kind===other.kind;}
  toDOM(v){const el=document.createElement('div');el.className='markdown-source-controls';const done=document.createElement('button');done.textContent='Done editing '+this.kind;done.onclick=()=>{v.dispatch({effects:blockSourceEffect.of(null)});v.focus();};el.append(done);return el;}
  ignoreEvent(){return true;}
}
class MarkdownMath extends MarkdownTable {
  constructor(source,from,spans,review=[],block=false,formula=null){super(source,from,spans,review);this.block=block;this.formula=formula;}
  eq(other){return this.block===other.block&&this.formula?.text===other.formula?.text&&super.eq(other);}
  updateDOM(el,v,previous){return this.block===previous.block&&this.formula?.text===previous.formula?.text&&super.updateDOM(el,v,previous);}
  toDOM(v){
    const el=document.createElement(this.block?'div':'span');el.className='md-formula'+(this.block?'':' md-formula-inline');el.tabIndex=0;
    const edit=()=>{v.dispatch({effects:blockSourceEffect.of({from:this.from,to:this.from+this.source.length,kind:'math'}),selection:{anchor:this.from}});v.focus();};
    if(this.block){const button=document.createElement('button');button.className='markdown-source-edit';button.title='Edit math source';button.setAttribute('aria-label','Edit math source');button.innerHTML='<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 4 4 4M4 12l9-9a2.1 2.1 0 0 1 3 3l-9 9-4 1z"/></svg>';button.onclick=edit;el.append(button);}
    else{el.title='Double-click or press Enter to edit math source';el.setAttribute('role','group');el.setAttribute('aria-label','Math formula; press Enter to edit source');el.ondblclick=edit;el.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();edit();}};}
    const body=document.createElement(this.block?'div':'span');el.append(body);
    const rendered=mountMappedMarkdown(body,this.source,this.from,()=>{},this.formula);rendered.setReview(this.review);rendered.highlight(this.spans,this.focused);markdownViews.add(rendered);el._markdown=rendered;
    return el;
  }
}
let diagramsModule=null;
function renderMermaid(host,source){
  host.dataset.diagramSource=source;host.classList.add('mermaid-diagram');host.setAttribute('role','img');host.setAttribute('aria-label','Mermaid diagram');host.textContent='Rendering diagram…';
  (diagramsModule??=import('/static/mermaid.js')).then(module=>module.renderDiagram(host,source)).catch(error=>{if(!host.isConnected)return;host.classList.add('diagram-error');host.removeAttribute('role');host.textContent='Unable to render diagram: '+error.message;const raw=document.createElement('pre');raw.textContent=source;host.append(raw);});
}
class MermaidDiagram extends WidgetType {
  constructor(source,from,to){super();this.source=source;this.from=from;this.to=to;this.theme=document.documentElement.dataset.theme;}
  eq(other){return this.source===other.source&&this.from===other.from&&this.to===other.to&&this.theme===other.theme;}
  toDOM(v){const el=document.createElement('div');el.className='md-diagram';const edit=document.createElement('button');edit.className='markdown-source-edit';edit.textContent='Edit source';edit.setAttribute('aria-label','Edit diagram source');edit.onclick=()=>{v.dispatch({effects:blockSourceEffect.of({from:this.from,to:this.to,kind:'diagram'}),selection:{anchor:this.from}});v.focus();};const diagram=document.createElement('div');el.append(edit,diagram);queueMicrotask(()=>renderMermaid(diagram,this.source));return el;}
  ignoreEvent(){return true;}
}
function markdownDiagrams(preview){for(const code of preview.querySelectorAll('pre code.language-mermaid')){const source=code.textContent;renderMermaid(code.parentElement,source);}}
function tableDecorations(state){
  const ranges=[],images=[],editing=state.field(blockEditing),spans=state.field(spanField),e=entry(),review=e?.reviewField&&state.field(e.reviewField,false)?reviewRanges(state.field(e.reviewField).segments,true):[];
  const math=markdownMathRanges(state.doc.toString()),occupied=[],mathGaps=new Set();
  if(editing)ranges.push(Decoration.widget({block:true,side:-1,widget:new MarkdownSourceControl(editing.kind||'table')}).range(state.doc.lineAt(Math.min(editing.from,state.doc.length)).from));
  syntaxTree(state).iterate({enter(node){
    if(math.some(m=>m.from<=node.from&&m.to>=node.to))return false;
    const diagram=node.name==='FencedCode'&&/^(`{3,}|~{3,})\s*mermaid\s*$/i.test(state.doc.lineAt(node.from).text.trim());
    if(node.name!=='Table'&&!diagram)return;
    occupied.push({from:node.from,to:node.to});
    if(editing&&editing.from<=node.to&&editing.to>=node.from)return false;
    if(diagram){const first=state.doc.lineAt(node.from),last=state.doc.lineAt(node.to);const closed=/^(`{3,}|~{3,})\s*$/.test(last.text.trim());const source=state.doc.sliceString(Math.min(first.to+1,state.doc.length),closed?last.from:node.to);ranges.push(Decoration.replace({block:true,widget:new MermaidDiagram(source,node.from,node.to)}).range(node.from,node.to));return false;}
    ranges.push(Decoration.replace({block:true,widget:new MarkdownTable(state.doc.sliceString(node.from,node.to),node.from,spans.filter(s=>s.from<node.to&&s.to>node.from),review)}).range(node.from,node.to));return false;
  }});
  for(const image of imageRanges(state.doc.toString())){
    if(occupied.some(r=>r.from<image.to&&r.to>image.from)||editing&&editing.from<=image.to&&editing.to>=image.from)continue;
    const line=state.doc.lineAt(image.from),block=line.from===image.from&&line.to===image.to;
    const replacement=Decoration.replace({block,widget:new MarkdownImage(state.doc.sliceString(image.from,image.to),image.href,image.alt)}).range(image.from,image.to);
    ranges.push(replacement);
    images.push(replacement);
  }
  for(const formula of math){
    if(occupied.some(r=>r.from<formula.to&&r.to>formula.from)||editing&&editing.from<=formula.to&&editing.to>=formula.from)continue;
    const source=state.doc.sliceString(formula.from,formula.to),block=source.includes('\n')||formula.display&&state.doc.lineAt(formula.from).from===formula.from&&state.doc.lineAt(formula.to).to===formula.to;
    ranges.push(Decoration.replace({block,widget:new MarkdownMath(source,formula.from,spans.filter(s=>s.from<formula.to&&s.to>formula.from),review,block,formula)}).range(formula.from,formula.to));
    if(block)for(const number of [state.doc.lineAt(formula.from).number-1,state.doc.lineAt(formula.to).number+1]){
      if(number<1||number>state.doc.lines)continue;
      const line=state.doc.line(number);if(!line.text.trim())mathGaps.add(line.from);
    }
  }
  for(const from of mathGaps)ranges.push(Decoration.line({class:'md-math-gap'}).range(from));
  return {decorations:Decoration.set(ranges,true),images:Decoration.set(images,true)};
}
const liveBlocks=StateField.define({
  create:tableDecorations,
  update:(_value,tr)=>tableDecorations(tr.state),
  provide:field=>EditorView.decorations.from(field,value=>value.decorations)
});
const liveTables=[
  blockEditing,liveBlocks,EditorView.atomicRanges.of(v=>v.state.field(liveBlocks).images),
  EditorView.editorAttributes.compute([liveBlocks,'selection'],state=>{
    const {head,empty}=state.selection.main;
    let atImage=false;
    if(empty)state.field(liveBlocks).images.between(head,head,()=>{atImage=true;});
    return atImage?{class:'cm-image-caret-hidden'}:{};
  })
];
class MarkdownRule extends WidgetType {
  toDOM(){const el=document.createElement('hr');el.className='md-rule';return el;}
}
class Bullet extends WidgetType {
  constructor(depth){super();this.depth=depth;}
  eq(other){return this.depth===other.depth;}
  toDOM(){const el=document.createElement('span');el.className='md-list-marker';el.textContent=this.depth===1?'•':this.depth===2?'◦':'▪';return el;}
}
class TaskCheckbox extends WidgetType {
  constructor(checked,from){super();this.checked=checked;this.from=from;}
  eq(other){return other.checked===this.checked&&other.from===this.from;}
  toDOM(v){const checkbox=document.createElement('input');checkbox.type='checkbox';checkbox.className='md-task-checkbox';checkbox.checked=this.checked;checkbox.setAttribute('aria-label',this.checked?'Mark task incomplete':'Mark task complete');checkbox.onmousedown=event=>event.preventDefault();checkbox.onchange=()=>{v.dispatch({changes:{from:this.from+1,to:this.from+2,insert:checkbox.checked?'x':' '}});v.focus();};return checkbox;}
  ignoreEvent(){return true;}
}
const markerMarks=new Map(['P0','P1','P2','P3','TODO'].map(kind=>[
  kind,Decoration.mark({class:'md-marker',attributes:{'data-kind':kind}})
]));
const markerSourceNodes=new Set(['FencedCode','CodeBlock','URL','LinkLabel','HTMLTag','HTMLBlock','CommentBlock']);
function liveDecorations(v, activeRange) {
  const ranges=[], doc=v.state.doc, links=markdownLinks(syntaxTree(v.state),doc);
  const math=markdownMathRanges(doc.toString()),images=imageRanges(doc.toString()),editing=v.state.field(blockEditing);
  const {from:activeFrom,to:activeTo}=activeRange;
  const tree=syntaxTree(v.state);
  for(const {from,to} of v.visibleRanges)for(const match of markerRanges(doc.sliceString(from,to))){
    const start=from+match.from,end=from+match.to;
    if(math.some(range=>range.from<=start&&end<=range.to)||images.some(range=>range.from<=start&&end<=range.to))continue;
    let node=tree.resolveInner(start,1);
    while(node&&!markerSourceNodes.has(node.name))node=node.parent;
    if(!node)ranges.push(markerMarks.get(match.kind).range(start,end));
  }
  for(const line of markdownListLines(syntaxTree(v.state),doc)){
    ranges.push(Decoration.line({class:'md-list-line',attributes:{'data-list-depth':String(line.depth),style:`--md-list-depth:${line.depth};--md-list-marker-width:${line.width}em`}}).range(line.from));
    if(line.indentTo>line.from)ranges.push(Decoration.replace({}).range(line.from,line.indentTo));
    if(line.markerFrom!==null){
      ranges.push(Decoration.line({class:'md-list-first'}).range(line.from));
      const active=doc.lineAt(line.from).to>=activeFrom&&line.from<=activeTo;
      ranges.push((line.bullet&&!active?Decoration.replace({widget:new Bullet(line.depth)}):Decoration.mark({class:'md-list-marker'})).range(line.markerFrom,line.markerTo));
    }
  }
  tree.iterate({
    enter(node){
      const name=node.name, a=node.from, b=node.to;
      if(images.some(image=>image.from<=a&&image.to>=b))return false;
      if(math.some(m=>m.from<=a&&m.to>=b&&!(editing&&editing.from<=m.to&&editing.to>=m.from)))return false;
      if(name==='Table'||name==='FencedCode'&&/^(`{3,}|~{3,})\s*mermaid\s*$/i.test(doc.lineAt(a).text.trim()))return false;
      if(b<=a) return;
      const line=doc.lineAt(a), isActive=line.from<=activeTo && line.to>=activeFrom;
      if(/^ATXHeading[1-6]$/.test(name)) ranges.push(Decoration.line({class:'md-heading md-h'+name.slice(-1)}).range(line.from));
      if(name==='FencedCode'){
        const last=doc.lineAt(b);
        for(let number=line.number;number<=last.number;number++){
          const classes=[number===line.number||number===last.number?'md-code-fence':'md-code-block'];
          if(number===line.number)classes.push('md-code-start');
          if(number===last.number)classes.push('md-code-end');
          ranges.push(Decoration.line({class:classes.join(' ')}).range(doc.line(number).from));
        }
      }
      if(name==='Blockquote')for(let number=line.number;number<=doc.lineAt(b).number;number++)ranges.push(Decoration.line({class:'md-quote'}).range(doc.line(number).from));
      if(name==='StrongEmphasis') ranges.push(Decoration.mark({class:'md-strong'}).range(a,b));
      if(name==='Emphasis') ranges.push(Decoration.mark({class:'md-emphasis'}).range(a,b));
      if(name==='InlineCode') ranges.push(Decoration.mark({class:'md-code'}).range(a,b));
      if(name==='Link'){
        if(!links.has(a)){ranges.push(Decoration.mark({class:'md-literal-brackets'}).range(a,b));return false;}
        ranges.push(Decoration.mark({class:'md-link'}).range(a,b));
      }
      if(isActive) return;
      if(name==='HorizontalRule'){ranges.push(Decoration.replace({widget:new MarkdownRule()}).range(a,b));return false;}
      if(['HeaderMark','EmphasisMark','CodeMark','CodeInfo','QuoteMark','LinkMark'].includes(name) && doc.lineAt(b).number===line.number)
        ranges.push(Decoration.replace({}).range(a,b));
      if(name==='URL' && doc.lineAt(b).number===line.number) ranges.push(Decoration.replace({}).range(a,b));
      if(name==='TaskMarker')ranges.push(Decoration.replace({widget:new TaskCheckbox(doc.sliceString(a+1,a+2).toLowerCase()==='x',a)}).range(a,b));
      if(name==='ListMark'&&/^\s*\[[ xX]\]\s/.test(doc.sliceString(b,line.to)))ranges.push(Decoration.replace({}).range(a,b));
    }
  });
  return Decoration.set(ranges,true);
}
const liveMarkdown = ViewPlugin.fromClass(class {
  constructor(v){const line=v.state.doc.lineAt(v.state.selection.main.head);this.activeRange={from:line.from,to:line.to};this.decorations=liveDecorations(v,this.activeRange);}
  update(u){
    if(u.docChanged)this.activeRange={from:u.changes.mapPos(this.activeRange.from),to:u.changes.mapPos(this.activeRange.to)};
    // Revealing syntax during a drag moves the text under the pointer. Only
    // expose a new active line once a collapsed caret has settled.
    const expose=!selectingText&&!passagePosition&&u.state.selection.main.empty&&(u.selectionSet||u.transactions.some(t=>t.effects.some(e=>e.is(selectionSettled))));
    if(expose){const line=u.state.doc.lineAt(u.state.selection.main.head);this.activeRange={from:line.from,to:line.to};}
    if(u.docChanged||expose||u.viewportChanged)this.decorations=liveDecorations(u.view,this.activeRange);
  }
},{decorations:v=>v.decorations});

function notify(message,error=false) {$('#notice').textContent=message;$('#notice').classList.toggle('error',error);}
async function api(route,method='GET',data) {
  const headers = {'X-Looking-Glass-Token': token};
  const multipart = data instanceof FormData;
  if (!multipart) headers['Content-Type'] = 'application/json';
  const result = await fetch('/api/' + route, {method, headers, body: multipart ? data : JSON.stringify(data)});
  if(result.status===304)return null;
  const payload=await result.json();
  if(!result.ok){const e=new Error(payload.error||'Request failed');e.status=result.status;throw e;}
  return payload;
}
async function fetchAttachment(route) {
  const response = await fetch('/api/' + route, {headers: {'X-Looking-Glass-Token': token}});
  if (!response.ok) throw new Error((await response.json()).error);
  return response.blob();
}
async function binary(path){const r=await fetch('/api/binary?'+new URLSearchParams({path}),{headers:{'X-Looking-Glass-Token':token}});if(!r.ok)throw new Error((await r.json()).error);return r.arrayBuffer();}
function guard(fn){return (...args)=>Promise.resolve().then(()=>fn(...args)).catch(e=>notify(e.message,true));}
const selectionPoints=(state,units)=>rawUnitsToCodePoints(state.sliceDoc(0,units));
const ext=path=>path.split('.').pop().toLowerCase();
const absoluteFilePath=/^(?:[A-Za-z]:[\\/]|\/)/;
const isImage=path=>['png','jpg','jpeg','svg'].includes(ext(path));
function entry(){return appStore.state.displayedDocument?tabs.get(appStore.state.displayedDocument):null;}
function remember(){localStorage.setItem('looking-glass-tabs:'+root,JSON.stringify({active:entry()?.kind==='original'?contextVisit?.path:appStore.state.displayedDocument,tabs:[...tabs.values()].filter(e=>e.kind!=='original').map(e=>({path:e.path,pinned:e.pinned,mode:e.mode,kind:e.kind,...(e.kind==='history'?{history:{target:e.history?.target,selection:e.history?.selection}}:{})}))}));}
function syncState(){const e=entry();if(e&&view){e.state=view.state;e.content=view.state.sliceDoc();e.scrollSnapshot=view.scrollSnapshot();}}
function spansFor(threads,text){return sourceSpans(threads,text,appStore.state.displayedDocument,entry()?.version);}

function removedSelection(){
  if(entry()?.workMode!=='review')return null;
  const selection=window.getSelection();if(!selection?.rangeCount||selection.isCollapsed)return null;
  const range=selection.getRangeAt(0),parent=node=>node.nodeType===Node.TEXT_NODE?node.parentElement:node;
  const ghost=parent(range.startContainer)?.closest('.review-deletion');
  if(!ghost||parent(range.endContainer)?.closest('.review-deletion')!==ghost||!$('#surface').contains(ghost))return null;
  const prefix=range.cloneRange();prefix.selectNodeContents(ghost);prefix.setEnd(range.startContainer,range.startOffset);
  const start=Array.from(prefix.toString()).length,end=start+Array.from(range.toString()).length;
  return {removed_anchor:{edit_id:Number(ghost.dataset.reviewDeletion),text:ghost.textContent,start,end},quote:range.toString(),rect:range.getBoundingClientRect()};
}
function selectionLocation(){
  if(entry()?.kind)return null;
  const pdf=ext(entry()?.path||'')==='pdf'?cleanup.selection?.():null;if(pdf)return {coords:pdf.rect,bounds:$('#surface').getBoundingClientRect(),from:0,to:0};
  const removed=removedSelection();if(removed)return {coords:removed.rect,bounds:$('#surface').getBoundingClientRect(),from:0,to:0};
  if(renderedPreview&&renderedSelection){const frame=renderedPreview.frame.getBoundingClientRect(),rect=renderedSelection.rect;const coords={left:frame.left+rect.left,right:frame.left+rect.right,top:frame.top+rect.top,bottom:frame.top+rect.bottom};if(coords.bottom<frame.top||coords.top>frame.bottom)return null;return {coords,bounds:frame,from:0,to:0};}
  const md=markdownSelection();if(md){const bounds=$('#surface').getBoundingClientRect();return {coords:md.rect,bounds,from:md.from,to:md.to};}
  if(!view||view.state.selection.main.empty)return null;
  const {head,from,to}=view.state.selection.main;
  const coords=view.coordsAtPos(head,head===to?-1:1),bounds=view.scrollDOM.getBoundingClientRect();
  if(!coords||coords.bottom<bounds.top||coords.top>bounds.bottom||coords.left<bounds.left||coords.left>bounds.right)return null;
  return {coords,bounds,from,to};
}
function placeNearSelection(element,location){
  const {coords,bounds}=location,width=element.offsetWidth,height=element.offsetHeight;
  const left=Math.max(8,Math.min(coords.left,Math.min(bounds.right,innerWidth)-width-8));
  let top=coords.bottom+8;
  if(top+height>Math.min(bounds.bottom,innerHeight)-8)top=coords.top-height-8;
  element.style.left=left+'px';element.style.top=Math.max(8,Math.min(top,innerHeight-height-8))+'px';
}
function scheduleSelectionTools(){
  cancelAnimationFrame(selectionFrame);
  selectionFrame=requestAnimationFrame(()=>{
    const button=$('#selection-tools');
    const location=selectionLocation();
    button.hidden=!location||selectingText||$('#comment-dialog').open||!!document.activeElement?.closest('#discussion-sidebar');
    if(!button.hidden){
      const span=markdownSpans().find(s=>s.from<location.to&&s.to>location.from);
      const show=$('#selection-thread');show.hidden=!span;show.dataset.thread=span?.id||'';
      placeNearSelection(button,location);
    }
  });
}
function closeComment(){if($('#comment-dialog').open)$('#comment-dialog').close();}

function renderTabs(){
  $('#tabs').replaceChildren();
  [...tabs.values()].sort((a,b)=>Number(b.pinned)-Number(a.pinned)).forEach(e=>{
    const tab=document.createElement('div');tab.className='tab'+(e.path===appStore.state.displayedDocument?' selected':'');tab.dataset.path=e.path;
    const open=document.createElement('button');open.className='tab-name';open.title=e.path;open.textContent=(e.pinned?'⌖ ':'')+(e.kind==='tasks'?'Tasks':e.kind==='history'?'Commit history':e.kind==='original'?'Original · '+e.sourcePath.split('/').pop():e.path.split('/').pop())+(e.dirty&&e.workMode!=='review'?' •':'');open.onclick=guard(()=>openFile(e.path));
    const pin=document.createElement('button');pin.className='tab-control';pin.title=e.pinned?'Unpin tab':'Pin tab';pin.setAttribute('aria-label',pin.title);pin.textContent=e.pinned?'◆':'◇';pin.onclick=()=>{e.pinned=!e.pinned;renderTabs();remember();};
    const close=document.createElement('button');close.className='tab-control';close.title='Close tab';close.setAttribute('aria-label','Close '+e.path);close.textContent='×';close.onclick=guard(()=>closeTab(e.path));
    tab.append(open,...(e.kind==='original'?[]:[pin]),close);
    tab.oncontextmenu=ev=>{ev.preventDefault();showTabMenu(e,ev.clientX,ev.clientY);};
    $('#tabs').append(tab);
  });
  $$('.file-entry').forEach(b=>b.classList.toggle('selected',b.dataset.path===appStore.state.displayedDocument));
}
function revealFile(path){const file=$$('.file-entry').find(b=>b.dataset.path===path);for(let folder=file?.closest('.file-folder');folder;folder=folder.parentElement.closest('.file-folder'))folder.open=true;}
const $$=selector=>[...document.querySelectorAll(selector)];
function showTabMenu(e,x,y){
  $('.tab-menu')?.remove();const menu=document.createElement('div');menu.className='tab-menu';menu.style.left=x+'px';menu.style.top=y+'px';
  const others=document.createElement('button');others.textContent='Close other tabs';others.onclick=guard(async()=>{menu.remove();for(const name of [...tabs.keys()])if(name!==e.path&&!tabs.get(name).pinned)await closeTab(name);});menu.append(others);document.body.append(menu);setTimeout(()=>document.addEventListener('click',()=>menu.remove(),{once:true}),0);
}
async function closeTab(path,returning=false,{keepOpen=false}={}){
  if(fileMutation){const session=tabs.get(path);await fileMutation;path=session?.path||path;}
  if(!tabs.has(path))return;
  if(tabs.get(path).kind==='original'&&!returning){await returnFromOriginal();return;}
  if(contextVisit?.path===path&&entry()?.kind==='original'){await returnFromOriginal();await closeTab(path);return;}
  const e=tabs.get(path);if(e.workMode==='review')await flushReview(e);if(e.dirty&&!await confirmAction({title:'Discard unsaved edits?',message:path,confirmLabel:'Discard edits',symbol:'trash',danger:true}))return;
  if(contextVisit?.path===path){contextVisit.surface.dispose();contextVisit=null;}
  if(returning)contextVisit=null;
  if(path===appStore.state.displayedDocument){clearSpotlight();closeComment();syncState();view?.destroy();view=null;cleanup();cleanup=()=>{};appStore.dispatch({type:'DOCUMENT_DISPLAYED',path:null});}
  if (!keepOpen) {disposeReport(e);e.reviewSync?.dispose();tabs.delete(path);}
  remember();renderTabs();
  if(!appStore.state.displayedDocument&&tabs.size&&!keepOpen)await openFile([...tabs.keys()].at(-1));
  else if(!appStore.state.displayedDocument){lastThreadHTML='';lastThreadKey='';clearSurface();const welcome=document.createElement('div');welcome.className='welcome';welcome.innerHTML='<h1>Open a file to begin.</h1>';$('#surface').append(welcome);$('#threads').replaceChildren();discussionView.reset();appStore.dispatch({type:'THREADS_RECEIVED',threads:[]});updateToolbar();await refreshThreads();}
}

function imageRangeAt(wrap){
  if(!wrap.isConnected||!wrap.closest('#surface'))throw new Error('Document changed. Reopen the image.');
  const content=entry().content,ranges=imageRanges(content.replace(/\r\n/g,'\n')),mapped=wrap.querySelector('img')?.dataset.mdImageFrom;
  const position=mapped!==undefined?(view?Number(mapped):content.slice(0,Number(mapped)).replace(/\r\n/g,'\n').length):view?.posAtDOM(wrap);
  const range=position!==undefined?ranges.find(r=>r.from<=position&&r.to>=position):ranges[[...$('#surface').querySelectorAll('.markdown-image')].indexOf(wrap)];
  if(!range)throw new Error('Reopen the image before editing it.');return range;
}
const imageTools=createImageTools({token,api,context:()=>({path:entry()?.sourcePath||entry()?.path,readonly:!!entry()?.kind,mode:entry()?.mode,threads:appStore.state.threads}),
  error:message=>notify(message,true),changed:id=>imageTools.refresh(id),focus:id=>showThread(id),
  removeComment:deleteDiscussion,
  move:async(id,thread,point)=>{
    await api(`images/${id}/comments/${thread.id}`,'PATCH',{...point,previous:{x:thread.image_annotation.x,y:thread.image_annotation.y}});
    await refreshThreads();
  },
  editSource:wrap=>{
    if(!view)return;const range=imageRangeAt(wrap);
    view.dispatch({effects:blockSourceEffect.of({...range,kind:'image'}),selection:{anchor:range.from}});view.focus();
  },
  resized:(wrap,width)=>{
    const e=entry();if(!e||e.kind)return;const range=imageRangeAt(wrap);
    const source=e.content.replace(/\r\n/g,'\n').slice(range.from,range.to);
    const change=replacementFor(source,resizedImageSource(source,width,!!wrap.closest('table')));
    applyImageChanges(e,{...change,from:range.from+change.from,to:range.from+change.to});
  },
  remove:async wrap=>{
    const e=entry();if(!e||e.kind)return;
    const content=e.content,range=imageRangeAt(wrap);
    if(!range)throw new Error('Reopen the image before deleting it.');
    if(!await confirmAction({title:'Delete image?',message:'Remove this image from the document? The original image and discussions are kept. You can undo this edit.',confirmLabel:'Delete image',symbol:'trash',danger:true}))return;
    if(entry()!==e||e.content!==content)throw new Error('Document changed. Reopen the image before deleting it.');
    applyImageChanges(e,{from:range.from,to:range.to,insert:''});
    notify('Image removed · undo to restore');
  },
  renamed:(id,reference,meta)=>{
    const e=entry();if(!e||e.kind)return;
    const changes=imageRanges(e.content).filter(r=>imageID(r.href)===id||r.href===reference).map(r=>({from:r.from,to:r.to,insert:e.content.slice(r.from,r.to).replace(r.href,imageID(r.href)?imageLink(meta):r.href.replace(/[^/]+$/,encodeURIComponent(meta.name)))}));
    if(!changes.length)return;
    applyImageChanges(e,changes);
  },
  comment:async(id,point,body,thread)=>{
    const e=entry();if(!e||e.kind)throw new Error('Open the current document to comment.');
    if(thread){markLocalComment(await api(`threads/${thread.id}/replies`,'POST',{body,author:authorName}));}
    else{
      await saveActive();if(entry()!==e)throw new Error('Document changed. Reopen the image.');
      const ranges=imageRanges(e.content).filter(r=>imageID(r.href)===id||r.href===imageTools.reference(id));
      if(!ranges.length)throw new Error('The image embed is no longer in this document.');
      const range=ranges[0],review=e.workMode==='review'?e.review:null;
      markLocalComment(await api(`images/${id}/comments`,'POST',{path:e.path,start:Array.from(e.content.slice(0,range.from)).length,end:Array.from(e.content.slice(0,range.to)).length,version:review?.version||e.version,review_id:review?.id,reference:range.href,body,author:authorName,...point}));
    }
    await refreshThreads();imageTools.refresh();
  }
});
class MarkdownImage extends WidgetType {
  constructor(source,href,alt){super();this.source=source;this.href=href;this.alt=alt;}
  eq(other){return this.source===other.source;}
  updateDOM(el,_view,previous){
    if(this.href!==previous.href)return false;
    const wrap=el.querySelector('.markdown-image'),img=wrap?.querySelector('img');if(!img)return false;
    const caption=imageCaption(this.alt);img._displayCaption=this.alt;img.alt=caption.alt;wrap.style.width=caption.width?caption.width+'px':'';return true;
  }
  toDOM(){const host=document.createElement('span'),img=document.createElement('img');img.alt=this.alt;host.append(img);imageTools.mount(img,this.href);return host;}
  ignoreEvent(){return true;}
}
function applyImageChanges(e,changes,options={}){
  const spec={changes,...options};
  if(entry()===e&&view){view.dispatch(spec);return;}
  const tr=(e.state||makeState(e)).update(spec);e.state=tr.state;e.content=tr.state.sliceDoc();e.dirty=e.content!==e.diskContent;
  mapImagePastes(e,tr.changes);
  if(e.reviewField){queueReviewOperations(e,operationsFor(tr),tr.state.field(e.reviewField).segments);scheduleReviewSave(e);}
  if(entry()===e)mountDocument(e);updateToolbar();renderTabs();
}
const pendingImagePastes=new Set();
function mapImagePastes(e,changes){
  for(const pending of pendingImagePastes){
    if(pending.e!==e)continue;
    pending.from=changes.mapPos(pending.from,1);
    pending.to=changes.mapPos(pending.to,1);
  }
}
function pasteImage(event,editor,e){
  if(e.kind||editor.state.readOnly||!['md','markdown'].includes(ext(e.path)))return false;
  const files=[...event.clipboardData?.items||[]].filter(i=>i.kind==='file'&&['image/png','image/jpeg'].includes(i.type)).map(i=>i.getAsFile()).filter(Boolean);
  if(!files.length)return false;event.preventDefault();
  const pending={e,from:editor.state.selection.main.from,to:editor.state.selection.main.to};pendingImagePastes.add(pending);
  guard(async()=>{try{
    const images=[];for(const file of files)images.push(await imageTools.upload(file));
    if(tabs.get(e.path)!==e)throw new Error('Images were stored, but the document was closed before insertion.');
    const activeEditor=entry()===e?view:null;
    const state=activeEditor?.state||e.state||makeState(e);
    const {from,to}=pending;
    const lines=images.map(image=>`![](${imageLink(image)})`);
    if(state.doc.lineAt(from).from!==from)lines.unshift('');
    lines.push('');
    const insert=Text.of(lines);
    const selection=state.selection.main;
    const staysAtPaste=selection.from===from&&selection.to===to;
    applyImageChanges(e,{from,to,insert},{
      selection:staysAtPaste?{anchor:from+insert.length}:undefined,
      scrollIntoView:staysAtPaste&&activeEditor?.hasFocus,
      userEvent:'input.paste'
    });
  }finally{pendingImagePastes.delete(pending);}})();return true;
}

function highlightMarkdown(preview){
  for(const img of preview.querySelectorAll("img"))imageTools.mount(img);
  for(const block of preview.querySelectorAll('pre code')){
    const language=codeLanguage(block.className.replace(/^language-/,''));if(!language)continue;
    // Color individual text nodes so source mappings and discussion marks stay
    // intact. Replacing the entire code block would erase passage highlights.
    for(const span of block.querySelectorAll('span'))if([...span.classList].some(name=>name.startsWith('tok-')))span.replaceWith(...span.childNodes);
    const read=document.createTreeWalker(block,NodeFilter.SHOW_TEXT);let n,source='';while((n=read.nextNode()))if(!n.parentElement.closest('.review-deletion'))source+=n.data;const tokens=[];
    highlightTree(language.parser.parse(source),classHighlighter,(from,to,classes)=>tokens.push({from,to,classes}));
    const walker=document.createTreeWalker(block,NodeFilter.SHOW_TEXT),nodes=[];let node,position=0;
    while((node=walker.nextNode())){if(node.parentElement.closest('.review-deletion'))continue;nodes.push({node,from:position,to:position+node.length});position+=node.length;}
    for(const {node,from,to} of nodes){const fragment=document.createDocumentFragment();let at=from;
      for(const token of tokens){if(token.to<=from||token.from>=to)continue;const start=Math.max(from,token.from),end=Math.min(to,token.to);
        if(start>at)fragment.append(document.createTextNode(source.slice(at,start)));
        const span=document.createElement('span');span.className=token.classes;span.textContent=source.slice(start,end);fragment.append(span);at=end;
      }
      if(at<to)fragment.append(document.createTextNode(source.slice(at,to)));node.replaceWith(fragment);
    }
  }
}
function language(path){switch(ext(path)){case'md':case'markdown':return markdown({extensions:[TaskList,Table],codeLanguages:codeLanguage});case'py':case'pyi':return python();case'sh':case'bash':return shellLanguage;case'html':case'htm':return html();case'json':return json();case'yaml':case'yml':case'toml':return codeLanguage(ext(path));default:return [];}}
function makeState(e){
  const tracked=e.workMode==='review'&&e.review;
  if(tracked)e.reviewField=reviewTracking({...e.review,segments:e.reviewSegments||e.review.segments},()=>({author:authorName,role:'human',at:new Date().toISOString()}));
  const docPath=e.sourcePath||e.path,prose=['md','markdown','txt'].includes(ext(docPath));
  return EditorState.create({doc:e.content,extensions:[EditorState.lineSeparator.of(e.diskContent.includes('\r\n')?'\r\n':'\n'),basicSetup,documentSearch,matchOverview,language(docPath),workLockSlot.of(EditorState.readOnly.of(changingWorkMode)),...(tracked?[e.reviewField]:[]),...(e.kind==='original'?[EditorState.readOnly.of(true),EditorView.editable.of(false)]:[]),syntaxHighlighting(colors),spanField,threadFocusField,gitField,gitSlot.of([]),
    themeSlot.of(theme()),liveSlot.of(['md','markdown'].includes(ext(e.path))&&e.mode==='live'?[liveMarkdown,liveTables,textSelection]:[]),
    ...(!e.kind?[discussionOverview]:[]),
    ...(!e.kind&&['py','pyi'].includes(ext(e.path))?[pythonIndentation(e.diskContent),pythonNavigation(guard(goToPythonDefinition)),pythonScopeView]:[]),
    ...(prose?[EditorView.lineWrapping,EditorView.theme({'.cm-scroller':{fontFamily:'var(--prose)',fontSize:'var(--prose-font-size)'},'.cm-content':{maxWidth:'850px',margin:'0 auto',width:'100%',minWidth:'0'},'.cm-foldGutter':{display:'none'}})]:[]),
    EditorView.domEventHandlers({paste:(event,editor)=>pasteImage(event,editor,e),contextmenu:(event,editor)=>{
      if(e.kind||editor.state.readOnly)return false;
      const pos=editor.posAtCoords({x:event.clientX,y:event.clientY});if(pos==null)return false;
      const range=imageRanges(editor.state.doc.toString()).find(r=>r.from<=pos&&r.to>=pos),id=range&&imageID(range.href);
      if(!range||!id&&/^(?:[a-z][\w+.-]*:|\/)/i.test(range.href))return false;event.preventDefault();guard(async()=>{
        const managed=id||(await api('images/import','POST',{path:imagePath(range.href,e.path)})).id;
        await imageTools.rename(managed,range.href);
      })();return true;
    }}),
    EditorView.clipboardInputFilter.of(normalizeClipboardInput),
    EditorView.inputHandler.of((editor,_from,_to,_text,insert)=>{
      const normalized=normalizeInputTransaction(insert());
      if(!normalized)return false;editor.dispatch(normalized);return true;
    }),
    EditorView.scrollHandler.of(editor=>passagePosition?.editor===editor),
    keymap.of([{key:'Mod-s',run:()=>{guard(saveActive)();return true;}},{key:'Mod-Enter',run:()=>{guard(startComment)();return true;}},indentWithTab]),
    EditorView.updateListener.of(u=>{if(u.docChanged){mapImagePastes(e,u.changes);if(tracked){if(!u.transactions.some(t=>t.effects.some(effect=>effect.is(remoteReview)))){for(const tr of u.transactions)if(tr.docChanged)queueReviewOperations(e,operationsFor(tr),u.state.field(e.reviewField).segments);scheduleReviewSave(e);}}e.content=u.state.sliceDoc();e.dirty=e.content!==e.diskContent;e.state=u.state;updateToolbar();renderTabs();}if(u.selectionSet)updateToolbar();
      else if(!u.docChanged&&u.view===view&&u.view.plugin(pythonScopeView)&&syntaxTree(u.startState)!==syntaxTree(u.state))updatePythonOutline();
      if(u.selectionSet||u.docChanged||u.viewportChanged||u.geometryChanged)scheduleSelectionTools();
      if(u.docChanged||u.viewportChanged||u.geometryChanged)threadPreviews.schedule();
    })
  ]});
}

let savedFileHistory={};try{savedFileHistory=JSON.parse(localStorage.getItem('looking-glass-file-history:'+root)||'{}')||{};}catch{}
const fileHistory=createFileHistory(savedFileHistory);
function cancelFileVisit(){fileHistory.cancel();historyControls?.render();}
const navigation=createNavigationController({load:loadFile,onRequest:({path,context})=>{fileHistory.request(context?.fileHistoryIndex);historyControls?.render();appStore.dispatch({type:'DOCUMENT_REQUESTED',path});},onFailure:()=>{cancelFileVisit();appStore.dispatch({type:'DOCUMENT_FAILED'});},onInvalidate:()=>{cancelFileVisit();appStore.dispatch({type:'DOCUMENT_CANCELLED'});}});
function rememberFileVisit(e,at){
  if(e&&!['original','history','tasks'].includes(e.kind)){fileHistory.visit(e.path,at);historyControls?.remember();}
  else cancelFileVisit();
}
historyControls=mountFileHistory($('#file-navigation'),fileHistory,{
  navigate:guard(target=>{cancelSidebarNavigation();return requestFile(target.path,{fileHistoryIndex:target.index});}),
  save:snapshot=>localStorage.setItem('looking-glass-file-history:'+root,JSON.stringify(snapshot))
});
const discussionRequests=createRequestGate(),indexRequests=createRequestGate(),referenceRequests=createRequestGate();
function cancelSidebarNavigation(){
  arrowNavigation.invalidate();threadNavigator.invalidate();referenceRequests.invalidate();
  if(appStore.state.requestedThread!==null)navigation.invalidate();
  appStore.dispatch({type:'THREAD_NAVIGATION_CANCELLED'});
}
async function requestFile(path,context=null){
  if(ext(path)!=='ipynb')return navigation.open(path,context);
  navigation.invalidate();
  if(context?.threadNavigation)appStore.dispatch({type:'THREAD_NAVIGATION_CANCELLED'});
  const separator=/^[A-Za-z]:/.test(root)?'\\':'/';
  const absolute=absoluteFilePath.test(path)?path:
    root.replace(/[\\/]$/,'')+separator+path.replaceAll('/',separator);
  const copied=await confirmAction({
    title:'Notebooks are not supported',
    message:'Copy the file path to open this notebook in another app.',
    value:absolute,label:'File path',readOnly:true,confirmLabel:'Copy file path',symbol:'copy',
    onSubmit:()=>navigator.clipboard.writeText(absolute)
  });
  if(copied)notify('File path copied');
  return {status:'unsupported',path};
}
function openFile(path){cancelSidebarNavigation();return requestFile(path);}
async function openTaskDocument(session,path,position){
  if(path.includes('//'))throw new Error('Choose a workspace file.');
  const previous=session.tasks.documentReturn, jump={...position,path};
  session.tasks.documentReturn=jump;
  try{
    const result=await openFile(path);
    if(result.status==='ready')return;
  }finally{
    if(session.tasks.documentReturn===jump && appStore.state.displayedDocument!==path){
      session.tasks.documentReturn=previous;
    }
  }
}
let definitionRequest=0;
async function goToPythonDefinition(editor,at){
  const e=entry();if(!e||view!==editor||e.kind||changingWorkMode||fileMutation)return;
  const request=++definitionRequest,doc=editor.state.doc,visit=navigation.requestId;
  const current=()=>request===definitionRequest&&entry()===e&&view===editor&&editor.state.doc===doc&&navigation.requestId===visit;
  notify('Finding definition…');
  let result;
  try{result=await api('python/definition','POST',{path:e.path,content:editor.state.sliceDoc(),...pythonPosition(doc,at)});}
  catch(error){if(current())throw error;return;}
  if(!current())return;
  if(!result.definitions.length){notify('No definition found in this workspace.');return;}
  const target=result.definitions.length>1?await chooseDefinition(result.definitions):result.definitions[0];
  if(!target||!current())return;
  if(target.path!==e.path){
    const held=tabs.get(target.path),matchesDisk=session=>session.workMode==='review'?session.content===session.review?.base&&session.review?.base_version===target.version:session.version===target.version;
    if(held&&(held.dirty||!matchesDisk(held))){notify('Save or leave the destination draft before going to its disk definition.',true);return;}
    const opened=await openFile(target.path);
    if(opened.status!=='ready'||request!==definitionRequest||appStore.state.displayedDocument!==target.path||!view)return;
    if(!matchesDisk(entry())||entry().dirty){notify('The definition changed. Try again after saving or leaving the destination draft.',true);return;}
  }
  const offset=definitionOffset(view.state.doc,target);
  if(offset===null){notify('The definition changed. Try again.',true);return;}
  view.dispatch({selection:{anchor:offset},effects:EditorView.scrollIntoView(offset,{y:'center'})});view.focus();notify('Definition · '+target.path+':'+target.line);
}
let workspaceReturn = null;
async function toggleTasks() {
  if (document.querySelector('dialog:modal:not(.task-detail)')) return;
  const detail = document.querySelector('.task-detail:modal');
  if (detail) {
    const resume = detail.returnPosition();
    if (!await detail.saveAndClose()) return;
    entry().tasks.documentReturn = resume;
  }
  if (appStore.state.displayedDocument !== TASKS) return openFile(TASKS);
  const saved = workspaceReturn;
  const restoreOriginal = saved?.source && tabs.has(saved.source);
  const previous = restoreOriginal || tabs.has(saved?.path) ? saved.path : [...tabs.keys()].reverse().find(path => path !== TASKS);
  if (previous) {
    if (restoreOriginal && (await openFile(saved.source)).status !== 'ready') return;
    await openFile(previous);
    if (saved?.path === previous && entry()?.path === previous) {
      if (appStore.state.threads.some(thread => thread.id === saved.thread)) {
        const ids = saved.spotlight.filter(id => appStore.state.threads.some(thread => thread.id === id));
        appStore.dispatch({type:'THREAD_ACTIVATED', threadId:saved.thread, spotlight:!!ids.length, ids});
      }
      $('#surface').scrollTo(saved.left, saved.top);
      $('.discussion-content').scrollTop = saved.discussionTop;
      if (saved.editorFocus) view?.focus();
      else if (saved.focusId) document.getElementById(saved.focusId)?.focus({preventScroll:true});
    }
    return;
  }
  return closeTab(TASKS, false, {keepOpen: true});
}
async function loadFile(path,request){
    if(fileMutation)await fileMutation;
    await restoreReady;
    if(!request.current())return;
    if(appStore.state.displayedDocument===path){await entry()?.ready;rememberFileVisit(entry(),request.context?.fileHistoryIndex);return;}
    if(entry()?.workMode==='review')await flushReview(entry());
    if(!request.current())return;
    const activation=request.context?.threadNavigation;
    const leavingForTasks = path === TASKS && entry() ? {
      path: entry().path, source: entry().kind === 'original' ? contextVisit?.path : null,
      top: $('#surface').scrollTop, left: $('#surface').scrollLeft,
      discussionTop: $('.discussion-content').scrollTop, thread: appStore.state.focusedThread,
      spotlight: appStore.state.spotlightIds, editorFocus: view?.hasFocus, focusId: document.activeElement.id
    } : null;
    if(!activation)clearSpotlight();
    closeComment();
    syncState();
    let e=tabs.get(path);
    if(e&&ext(path)==='pdf'){const disk=await api('pdf?'+new URLSearchParams({path}));if(!request.current())return;Object.assign(e,disk);}
    if(!e){
      const type=ext(path);
      const file=await readTab(path);
      e=createDocumentSession(path,file,type==='md'||type==='markdown'?'live':type==='html'||type==='htm'?'rendered':'source');
      tabs.set(path,e);
    }
    if(!request.current())return;
    await ensureWorkMode(e);
    if(!request.current())return;
    // Prepare the destination discussions before replacing the displayed file.
    // Cancellation while this read is pending leaves the current pair intact.
    const discussions=activation?await readDiscussions(discussionPath(e,path),threadScope(),discussionReview(e)):null;
    if(!request.current()||activation&&!activation.current())return;
    // Keep the reading surface mounted during this temporary visit. This
    // preserves the editor history, native table layout and HTML browsing
    // context, rather than reconstructing the document on return.
    if(e.kind==='original'&&!contextVisit){
      const scroller=view?.scrollDOM||$('#surface');
      contextVisit={path:appStore.state.displayedDocument,version:entry()?.version,content:entry()?.content,editor:view,cleanup,nodes:[...$('#surface').children].filter(node=>!node.hidden),preview:renderedPreview,selection:renderedSelection,jump:renderedJump,thread:appStore.state.focusedThread,top:scroller.scrollTop,left:scroller.scrollLeft,snapshot:view?.scrollSnapshot()};
      const held=contextVisit;
      held.surface=createSurfaceSession({suspend:async()=>{await suspendHTMLPreview();held.nodes.forEach(node=>node.hidden=true);},resume:()=>held.nodes.forEach(node=>node.hidden=false),dispose:()=>{held.editor?.destroy();held.cleanup();held.nodes.forEach(node=>{if(node.hasAttribute('data-report-surface')){node.hidden=true;node.removeAttribute('id');}else node.remove();});}});
      await held.surface.suspend();if(!request.current()){held.surface.resume();previewMessage('resume');contextVisit=null;return;}view=null;cleanup=()=>{};
    }
    if(renderedPreview&&!contextVisit){await suspendHTMLPreview();if(!request.current())return;}
    if (path === TASKS) workspaceReturn = leavingForTasks;
    const held=contextVisit;
    view?.destroy();view=null;cleanup();cleanup=()=>{};
    if(discussions)receiveDiscussions(discussions.data,discussions.key,true,activation,path);
    else appStore.dispatch({type:'DOCUMENT_DISPLAYED',path});
    rememberFileVisit(e,request.context?.fileHistoryIndex);
    if(held){for(const node of [...$('#surface').children])if(!held.nodes.includes(node)&&!node.hasAttribute('data-report-surface'))node.remove();}
    else clearSurface();
    if(e.kind==='original')for(const [name,tab] of tabs)if(tab.kind==='original'&&name!==path)tabs.delete(name);
    const resume=held&&e.kind!=='original'&&path===held.path&&e.content===held.content&&(ext(path)!=='pdf'||e.version===held.version);
    if(held&&e.kind!=='original'){
      for(const [name,tab] of tabs)if(tab.kind==='original')tabs.delete(name);
      contextVisit=null;
      if(resume){
        held.surface.resume();view=held.editor;cleanup=held.cleanup;renderedPreview=held.preview;renderedSelection=held.selection;renderedJump=held.jump;if(!activation)appStore.dispatch({type:'THREAD_ACTIVATED',threadId:held.thread});
        previewMessage('resume');configureHTMLThreadPreviews();
        if(view&&held.snapshot)view.dispatch({effects:held.snapshot});
        const scroller=view?.scrollDOM||$('#surface');let remaining=3;
        const restore=()=>{if(appStore.state.displayedDocument!==path||!scroller.isConnected)return;scroller.scrollTop=held.top;scroller.scrollLeft=held.left;if(--remaining)requestAnimationFrame(restore);};
        requestAnimationFrame(restore);view?.requestMeasure();
      }else{held.surface.dispose();}
    }
    renderTabs();revealFile(path);updateToolbar();remember();
    if(!resume)await mountFileSurface(e);
    if(held&&!resume&&e.kind!=='original'&&path===held.path){const scroller=view?.scrollDOM||$('#surface');requestAnimationFrame(()=>{if(appStore.state.displayedDocument===path){scroller.scrollTop=held.top;scroller.scrollLeft=held.left;}});}
    await e.ready;
    if(!request.current())return;
    if(discussions){if(activation.current())receiveDiscussions(discussions.data,discussions.key,true,activation);}
    else await refreshThreads();
    notify('');
}

async function mountFileSurface(e){
  if(e.kind==='tasks')cleanup=mountTasks($('#surface'),e.tasks??={},api,{openDocument:(path,position)=>openTaskDocument(e,path,position),
    downloadAttachment:file=>fetchAttachment(`task-attachments/${file.entry_id}/${file.id}`),composers,author:()=>authorName,sidebar:$('#task-sidebar'),onSidebarMode:active=>{
    document.body.classList.toggle('tasks-view',active);
    $('#discussion-sidebar').setAttribute('aria-label',active?'Task hierarchy':'Discussions');
    $('#discussion-resize').setAttribute('aria-label',active?'Resize task list':'Resize discussions');
    setDiscussionsHidden(discussionsHidden);
  }});
  else if(e.kind==='history')cleanup=mountHistory($('#surface'),e.history??={},api,{onTarget:guard(async()=>{closeComment();clearThreadFocus();remember();await refreshThreads();}),onComment:guard(startGitComment),onState:remember});
  else if(e.kind==='original')mountOriginal(e);
  else if(e.kind==='oversized')mountOversized(e);
  else if(ext(e.path)==='pdf')await mountPDFDocument(e);
  else if(isImage(e.path))await mountImage(e);
  else if(ext(e.path)==='stl')await mountSTL(e);
  else if(ext(e.path)==='jsonl')mountJSONL(e);
  else mountDocument(e);
}

function mountOversized(e){
  const warning=document.createElement('div');warning.className='file-size-warning';warning.setAttribute('role','alert');
  const title=document.createElement('h2');title.textContent='This file is too large to open';
  const message=document.createElement('p');message.textContent=`${e.path} is ${(e.size/1048576).toFixed(1)} MiB. The limit for this viewer is ${e.limit/1048576} MiB.`;
  const hint=document.createElement('p');hint.className='muted';hint.textContent='For HTML reports, keep large datasets in separate files instead of embedding them.';
  const retry=document.createElement('button');retry.textContent='Check again';retry.onclick=guard(async()=>{tabs.delete(e.path);appStore.dispatch({type:'DOCUMENT_DISPLAYED',path:null});await openFile(e.path);});
  warning.append(title,message,hint,retry);$('#surface').append(warning);
}
function mountOriginal(e){
  closeComment();renderedPreview=null;renderedSelection=null;
  const banner=document.createElement('div');banner.className='original-banner';
  const label=document.createElement('p');label.textContent=(e.origin.provenance.startsWith('recovered')?'Recovered context':'Original reviewed content')+' · '+(e.origin.commit_hash?.slice(0,8)||'No Git commit')+' · Read only';
  const back=document.createElement('button');back.id='context-return';back.textContent='Return to document';back.title='Return to where you left off';back.append(Object.assign(document.createElement('kbd'),{textContent:'Esc'}));back.onclick=guard(returnFromOriginal);
  const quote=document.createElement('blockquote');quote.textContent=e.origin.quote;banner.append(back,label,quote);$('#surface').append(banner);
  if(['md','markdown'].includes(ext(e.sourcePath))){
    const scroller=document.createElement('div');scroller.className='original-reading';const preview=document.createElement('div');preview.className='markdown-preview';scroller.append(preview);$('#surface').append(scroller);
    const rendered=mountMappedMarkdown(preview,e.content,0,highlightMarkdown);markdownViews.add(rendered);markdownDiagrams(preview);cleanup=()=>markdownViews.delete(rendered);
    const from=toRawUnits(e.content,toUnits(e.content,e.origin.start)),to=toRawUnits(e.content,toUnits(e.content,e.origin.end));
    rendered.highlight([{id:e.threadId,from,to}],e.threadId);requestAnimationFrame(()=>rendered.jump(from,to));return;
  }
  const parent=document.createElement('div');parent.id='editor';parent.className='original-editor';$('#surface').append(parent);
  view=new EditorView({state:e.state||makeState(e),parent});
  if(!e.origin.render_anchor){const from=toUnits(e.content,e.origin.start),to=toUnits(e.content,e.origin.end);if(from<to&&to<=view.state.doc.length)view.dispatch({selection:{anchor:from,head:to},effects:EditorView.scrollIntoView(from,{y:'center'})});}
}
function clearSurface(){
  for(const node of [...$('#surface').children])if(!node.hasAttribute('data-report-surface'))node.remove();
}
function disposeReport(e){e?.htmlSurface?.dispose();if(e)e.htmlSurface=null;}
function mountDocument(e){
  if(e.mode!=='rendered')e.ready=Promise.resolve();
  closeComment();
  renderedPreview=null;renderedSelection=null;renderedJump=null;
  clearSurface();
  if(e.mode==='rendered'){
    if(e.htmlSurface?.content!==e.content||e.htmlSurface?.failed)disposeReport(e);
    let surface=e.htmlSurface;
    if(!surface){
      const frame=document.createElement('iframe');frame.title='Isolated HTML report';frame.dataset.reportSurface='';frame.setAttribute('sandbox','allow-scripts allow-forms allow-modals');
      // Keep the sandboxed browsing context connected for this tab's lifetime.
      // Detaching and reattaching the same iframe would reset its JavaScript state.
      let readyResolve,readyReject;
      const ready=new Promise((resolve,reject)=>{readyResolve=resolve;readyReject=reject;});ready.catch(()=>{});
      const timer=setTimeout(()=>{surface.failed=true;readyReject(new Error('The HTML report did not become ready. Try opening it again.'));},15000);
      surface=e.htmlSurface={frame,content:e.content,ready,preview:null,selection:null,jump:null,
        dispose(){clearTimeout(timer);readyResolve();frame.remove();}};
      $('#surface').append(frame);
      (async()=>{
        const prepared=prepareHTMLPreview(surface.content,'data-lg-'+crypto.randomUUID());
        const result=await api('preview','POST',{path:e.path,content:prepared.content});
        if(e.htmlSurface!==surface)return;
        surface.preview={frame,path:e.path,mapping:prepared.mapping,channel:result.url.split('/').pop(),ready:false,resolveReady:()=>{clearTimeout(timer);readyResolve();}};
        if(!frame.hidden)renderedPreview=surface.preview;
        frame.src=result.url;
      })().catch(error=>{if(e.htmlSurface!==surface)return;surface.failed=true;clearTimeout(timer);readyReject(error);notify(error.message,true);});
    }
    const {frame}=surface;frame.hidden=false;frame.id='html-preview';e.ready=surface.ready;
    renderedPreview=surface.preview;renderedSelection=surface.selection;renderedJump=surface.jump;
    previewMessage('resume');
    cleanup=()=>{
      if(renderedPreview&&renderedPreview===surface.preview){
        if(renderedPreview.measureThreadPreviews){
          previewMessage('measure-thread-previews',{enabled:false});
          renderedPreview.measureThreadPreviews=false;
          renderedPreview.threadPreviewLayout=null;
        }
        surface.selection=renderedSelection;surface.jump=renderedJump;
        renderedPreview=null;renderedSelection=null;renderedJump=null;
      }
      frame.hidden=true;frame.removeAttribute('id');
    };
  }else if(e.mode==='preview'){
    const preview=document.createElement('div');preview.className='markdown-preview';$('#surface').append(preview);
    const rendered=mountMappedMarkdown(preview,e.content,0,highlightMarkdown);rendered.setReview(currentReviewRanges());rendered.highlight([],null);markdownViews.add(rendered);markdownDiagrams(preview);cleanup=()=>markdownViews.delete(rendered);
  }else{
    const snapshot=e.state?e.scrollSnapshot:null;
    const parent=document.createElement('div');parent.id='editor';if(['md','markdown','txt'].includes(ext(e.path)))parent.className='prose-editor'+(['md','markdown'].includes(ext(e.path))&&e.mode==='live'?' live-markdown':'');$('#surface').append(parent);view=new EditorView({state:e.state||makeState(e),parent});
    view.dispatch({effects:[themeSlot.reconfigure(theme()),liveSlot.reconfigure(['md','markdown'].includes(ext(e.path))&&e.mode==='live'?[liveMarkdown,liveTables,textSelection]:[]),...(snapshot?[snapshot]:[])]});
    guard(refreshBaseline)();
  }
  updateToolbar();threadPreviews.schedule();
}
async function refreshBaseline(){const editor=view,path=appStore.state.displayedDocument;if(!editor||entry()?.kind||entry()?.workMode==='review')return;const baseline=await api('git/baseline?'+new URLSearchParams({path}));if(view===editor&&appStore.state.displayedDocument===path)editor.dispatch({effects:[baselineEffect.of(baseline.content),gitSlot.reconfigure(baseline.content===null?[]:gitGutter)]});}
async function mountPDFDocument(e){
  const requestId=navigation.requestId;let cancelled=false,mounted=false,version=e.version;
  const current=()=>!cancelled&&e.version===version&&(mounted||navigation.requestId===requestId&&entry()===e);
  const active=()=>current()&&entry()===e;
  cleanup=()=>{cancelled=true;};
  for(let attempt=0;attempt<2;attempt++){
    let dispose;
    try{dispose=await mountPDF($('#surface'),$('#pdf-contents'),e,{token,api,current,onPassage:showPassage,onError:message=>{if(active())notify(message,true);},onSelection:()=>{if(active())updateToolbar();}});}
    catch(error){
      if(!current())return;
      if(error.status!==409||attempt)throw error;
      const disk=await api('pdf?'+new URLSearchParams({path:e.path}));if(!current())return;
      Object.assign(e,disk);version=e.version;continue;
    }
    if(!current()){dispose?.();return;}
    mounted=true;cleanup=Object.assign(()=>{cancelled=true;dispose?.();},dispose);cleanup.highlight?.(appStore.state.threads,appStore.state.focusedThread);threadPreviews.schedule();return;
  }
}
function supportsReview(e){return !!e&&!e.kind&&!['stl','jsonl','json','html','htm','pdf'].includes(ext(e.path))&&!isImage(e.path);}
let countedContent, characterSummary;
function documentSize(content){
  if(content!==countedContent){
    countedContent=content;
    characterSummary=rawUnitsToCodePoints(content).toLocaleString()+' characters · UTF-8';
  }
  return characterSummary;
}

const noPythonScopes=[];
function updatePythonOutline(){
  const scopes=view?.plugin(pythonScopeView)?.scopes;
  outlineController?.setDocument(scopes?entry()?.path:null,scopes?view.state.doc:null,scopes||noPythonScopes,view?.state.selection.main.head);
}

const breadcrumbs=mountBreadcrumbs($('#document-name'),$('#breadcrumb-picker'),{
  read:directory=>api('workspace/children?'+new URLSearchParams({directory})),
  open:guard(async path=>{if((await openFile(path)).status==='ready')view?.focus();})
});
function updateToolbar(){
  const locked=!!changingWorkMode||!!fileMutation||entry()?.reviewSync?.status==='approving'||entry()?.kind==='original';
  if(view&&view.state.readOnly!==locked)view.dispatch({effects:workLockSlot.reconfigure(EditorState.readOnly.of(locked))});
  const e=entry(), type=e?ext(e.path):'', viewer=!!e?.kind||['stl','jsonl','pdf'].includes(type)||isImage(e?.path||'');
  if(['py','pyi'].includes(type)&&!e?.kind)$('#file-info').title='Go to definition: Ctrl/Cmd+click a name. Tab indents.';else $('#file-info').removeAttribute('title');
  updatePythonOutline();
  const liveMarkdown=!e?.kind&&['md','markdown'].includes(type)&&e?.mode==='live';
  contentsController?.setDocument(liveMarkdown&&view?e.path:null,liveMarkdown?view?.state.doc:null,view?.state.selection.main.head);
  for(const [id,direction] of [['font-smaller','Decrease'],['font-larger','Increase']]){const control=$('#'+id);control.setAttribute('aria-label',direction+(type==='pdf'?' PDF zoom':' document font size'));control.title=type==='pdf'?direction+' PDF zoom':direction+' document font size';control.textContent=type==='pdf'?(direction==='Increase'?'+':'−'):(direction==='Increase'?'A+':'A−');}
  $('#pdf-contents').hidden=!!e?.kind||type!=='pdf';
  $('.font-controls').hidden=['history','tasks'].includes(e?.kind);$('#annotate').hidden=!!e?.kind;$('#save').hidden=!!e?.kind||type==='pdf';
  $('#json-fold-controls').hidden=type!=='json';
  $('#download-file').hidden=!['html','htm','jsonl'].includes(type);
  $('#copy-filepath').hidden=!e||['history','tasks'].includes(e.kind);
  const taskReturn=$('#task-document-return'), jump=tabs.get(TASKS)?.tasks?.documentReturn;
  taskReturn.hidden=!jump||e?.path!==jump.path;
  if(!taskReturn.hidden)taskReturn.textContent='↩ '+cardReference(jump.id);
  $('#go-to-top').hidden=!e||['history','tasks','oversized'].includes(e.kind)||type==='stl'||isImage(e.path);
  const label=e?.kind==='tasks'?'Tasks':e?.kind==='history'?'Commit history':e?.kind==='original'?'Original · '+e.sourcePath:e?.path||'Open a file';
  const workspacePath=e&&(!e.kind||e.kind==='oversized')&&!absoluteFilePath.test(e.path)?e.path:null;
  breadcrumbs.update(workspacePath,label);
  $('#dirty').textContent=e?.dirty&&e.workMode!=='review'?' · Unsaved':'';
  $('#save').disabled=!e||viewer||!e.dirty||saving;$('#annotate').disabled=!e||(viewer&&type!=='pdf')||!(type==='pdf'?cleanup.selection?.():renderedPreview?renderedSelection:removedSelection()||markdownSelection()||view&&!view.state.selection.main.empty);
  const mode=$('#mode');const modes=type==='md'||type==='markdown'?[['live','Live Markdown'],['source','Raw source'],['preview','Reading preview']]:type==='html'||type==='htm'?[['rendered','Rendered HTML'],['source','HTML source']]:[['source',viewer?'Viewer':'Source']];
  if(mode.dataset.path!==appStore.state.displayedDocument){mode.replaceChildren(...modes.map(([value,label])=>{const opt=document.createElement('option');opt.value=value;opt.textContent=label;return opt;}));mode.dataset.path=appStore.state.displayedDocument||'';}
  const html=type==='html'||type==='htm', toggle=$('#html-toggle');
  mode.hidden=!e||!!e.kind||modes.length===1||html;if(e)mode.value=e.mode;
  toggle.hidden=!e||!html;toggle.querySelectorAll('span').forEach(s=>s.classList.toggle('active',s.dataset.mode===e?.mode));
  const fileInfo=$('#file-info'), summary=e?(e.kind==='original'?'Read only · '+(e.origin.commit_hash||'No Git commit') :e.kind==='tasks'?'Shared workspace planning':e.kind==='history'?'Local branches and fetched remote branches':viewer?type.toUpperCase()+' viewer':documentSize(e.content)):'Choose a file from the sidebar';
  if(fileInfo.textContent!==summary)fileInfo.textContent=summary;
  $('#conflict').hidden=!e?.conflict;
  if(e?.workMode==='review')$('#conflict').hidden=true;
  if(e?.conflict)$('#conflict span').textContent=e.conflict.deleted?'This file was deleted or became unavailable on disk. Copy your draft before closing it.':'Changed on disk. Your unsaved edits are preserved. Compare and merge before saving.';
  $('#work-mode').hidden=!supportsReview(e);$('#work-mode').disabled=changingWorkMode||saving||!!fileMutation;$('#work-mode').setAttribute('aria-checked',String(e?.workMode==='review'));$('#work-mode').querySelectorAll('span').forEach(s=>s.classList.toggle('active',s.dataset.mode===(e?.workMode==='review'?'review':'edit')));
  $('#approve-review').hidden=e?.workMode!=='review';$('#approve-review').disabled=saving||changingWorkMode||!!fileMutation||!!e?.reviewError;
  $('#review-status').hidden=e?.workMode!=='review';$('#review-status').textContent=changingWorkMode?'Switching mode…':e?.reviewError?'Draft needs attention':['pending','saving'].includes(e?.reviewSync?.status)?'Saving review…':'Review saved';
  $('#review-history').hidden=e?.workMode!=='review';
  $('#review-conflict').hidden=!(e?.workMode==='review'&&e.reviewError);
  if(e?.reviewError)$('#review-conflict-message').textContent=e.reviewError.message;
  scheduleSelectionTools();
}
async function saveActive(){
  if(fileMutation)await fileMutation;
  const e=entry();if(e?.workMode==='review'){await flushReview(e);return e;}if(!e||!e.dirty)return e;if(e.conflict)throw new Error('Resolve the external change before saving.');syncState();saving=true;updateToolbar();
  const content=e.content;
  try{
    const saved=await api('file','PUT',{path:e.path,content,version:e.version});e.diskContent=content;e.version=saved.version;e.dirty=e.content!==content;
    markerTree.refresh(true);if(e.path===appStore.state.displayedDocument)await refreshThreads();notify('Saved to disk');renderTabs();return e;
  }catch(error){if(error.status===409){const disk=await api('file?'+new URLSearchParams({path:e.path}));e.conflict=disk;}throw error;}
  finally{saving=false;updateToolbar();}
}

function reviewSync(e){
  return e.reviewSync??=createReviewSync(e,{api,metadata:()=>({author:authorName,role:'human',at:new Date().toISOString()}),changed:()=>{updateToolbar();renderTabs();},error:error=>notify('Review draft preserved locally: '+error.message,true),
    saved:async segments=>{if(e.path===appStore.state.displayedDocument&&view&&e.reviewField){view.dispatch({effects:reviewEffect.of(segments)});e.state=view.state;}else if(e.state&&e.reviewField)e.state=e.state.update({effects:reviewEffect.of(segments)}).state;if(e.path===appStore.state.displayedDocument){refreshMarkdownHighlights();await refreshThreads();}},
    remote:(draft,before)=>applyRemoteReview(e,draft,before),concluded:async()=>{if(entry()===e)return setWorkMode('edit');const change=await prepareWorkMode(e,'edit',modePorts);change.commit();renderTabs();}});
}
function queueReviewOperations(e,operations,segments){reviewSync(e).enqueue(operations,segments);}
function differenceOperations(before,after){return diff(before,after,{scanLimit:10000,timeout:100}).map(c=>({start:pointLength(before.slice(0,c.fromA)),end:pointLength(before.slice(0,c.toA)),insert:after.slice(c.fromB,c.toB)})).reverse();}
function scheduleReviewSave(e){reviewSync(e).schedule();}
function flushReview(e){return e?reviewSync(e).flush():Promise.resolve();}
const modePorts={api,sync:reviewSync,supports:supportsReview,resumed:e=>{if(e.workMode==='review'&&e.state&&e.reviewField)e.state=e.state.update({effects:reviewEffect.of(e.reviewSegments)}).state;}};
async function ensureWorkMode(e){const prepared=await prepareWorkMode(e,appStore.state.reviewPreference?'review':'edit',modePorts);prepared.commit();}
async function setWorkMode(value){
  if(fileMutation)await fileMutation;
  if(changingWorkMode)return;changingWorkMode=true;syncState();updateToolbar();
  const activeSession=entry();
  try{
    const targets=value==='edit'?[activeSession,...[...tabs.values()].filter(e=>e!==activeSession&&e.workMode==='review')]:[activeSession];
    const prepared=[];for(const e of targets)if(e)prepared.push(await prepareWorkMode(e,value,modePorts));
    if(entry()!==activeSession)throw new Error('The active document changed while switching modes. Try again.');
    for(const change of prepared)change.validate();for(const change of prepared)change.commit();
    appStore.dispatch({type:'REVIEW_PREFERENCE_CHANGED',value:value==='review'});
    localStorage.setItem('looking-glass-review-mode:'+root,String(appStore.state.reviewPreference));
    view?.destroy();view=null;cleanup();cleanup=()=>{};mountDocument(activeSession);await activeSession.ready;
    lastThreadKey='';indexTime=0;clearSpotlight();await refreshThreads();renderTabs();
  }finally{changingWorkMode=false;updateToolbar();}
}
function pollReview(e){return reviewSync(e).poll();}
async function applyRemoteReview(e,draft,before){
  if(e.path===appStore.state.displayedDocument&&view&&e.reviewField){
    view.dispatch({changes:replacementFor(before,draft.content),effects:[remoteReview.of(true),reviewEffect.of(draft.segments)],annotations:[isolateHistory.of('full'),Transaction.addToHistory.of(false)]});
    e.state=view.state;
  }else{e.content=draft.content;e.state=null;if(e.path===appStore.state.displayedDocument){cleanup();cleanup=()=>{};mountDocument(e);}}
  e.content=draft.content;e.dirty=false;if(e.path===appStore.state.displayedDocument)await refreshThreads();
}
async function requestReviewApproval(){
  const e=entry();if(e?.workMode!=='review')return;
  await flushReview(e);
  if(entry()!==e||e.workMode!=='review')return;
  approvalTarget=reviewSync(e).approvalTarget();
  $('#review-approve-path').textContent=e.path;
  $('#review-approve-dialog').showModal();
}
async function approveReview(event){
  event.preventDefault();
  const target=approvalTarget,e=entry();
  $('#review-approve-dialog').close();
  if(!target||e!==target.entry)throw new Error('The active review changed while confirmation was open. Inspect the latest draft and approve again.');
  reviewSync(e).assertApproval(target);
  saving=true;updateToolbar();
  try{
    await reviewSync(e).approve(target);
    markerTree.refresh(true);
    // Approval concludes the active file; other drafts stay stored for resuming.
    await setWorkMode('edit');notify('Reviewed version approved and saved');
  }catch(error){notify(error.message,true);throw error;}
  finally{saving=false;updateToolbar();}
}
async function showReviewHistory(){
  const e=entry();if(!e?.review)return;await flushReview(e);
  const data=await api('reviews/'+e.review.id+'/edits');const host=$('#review-events');host.replaceChildren();
  for(const event of data.edits){const item=document.createElement('div');item.className='review-event';const label=document.createElement('p');label.textContent=event.author+' · '+event.role+' · '+event.created_at;item.append(label);for(const op of event.operations){if(op.removed){const del=document.createElement('del');del.textContent=op.removed;item.append(del);}if(op.insert){const add=document.createElement('span');add.className=event.role==='agent'?'review-agent':'review-human';add.textContent=op.insert;item.append(add);}}host.append(item);}
  if(!data.edits.length)host.textContent='No edits yet.';$('#review-history-dialog').showModal();
}

function threadScope(){return appStore.state.scope;}
const discussionCache=new Map();let lastThreadHTML='',lastThreadKey='',navigationIndex=[],indexTime=0;
const discussionView=createDiscussionView($('#threads'),{composers,replyTemplate:$('#thread-reply-composer'),renderBody:(host,source)=>renderMarkdown(host,source,rendered=>{
  highlightMarkdown(rendered);linkThreadReferences(rendered);linkFileReferences(rendered);markdownDiagrams(rendered);
})});
const discussionRetention=createDiscussionRetention();
const viewedActivityPrefix='looking-glass-viewed-thread-activity:'+root+':';
const viewedActivity=new Map();
const previousViewedActivity=new Map();
function readViewedActivity(id){
  if(!viewedActivity.has(id)){
    let activity=null;
    try{activity=localStorage.getItem(viewedActivityPrefix+id);}catch{}
    viewedActivity.set(id,activity);
  }
  return viewedActivity.get(id);
}
function isThreadUnread(thread){
  return !!thread.activity&&thread.activity!==previousViewedActivity.get(thread.id)&&thread.activity!==readViewedActivity(thread.id);
}
function markThreadViewed(thread){
  if(!thread?.activity)return;
  const previous=readViewedActivity(thread.id);
  if(previous===thread.activity||previousViewedActivity.get(thread.id)===thread.activity)return;
  retainPreviousView(thread.id,previous);
  viewedActivity.set(thread.id,thread.activity);
  try{localStorage.setItem(viewedActivityPrefix+thread.id,thread.activity);}catch{}
}
function retainPreviousView(id,previous){
  if(previous&&appStore.state.threads.some(t=>t.id===id&&t.activity===previous))previousViewedActivity.set(id,previous);
}
function markLocalComment(thread){
  // A reply advances a read discussion through our own write. An external
  // change already present before the write still needs to be read.
  if(thread?.activity&&(thread.previous_activity===null||thread.previous_activity===readViewedActivity(thread.id))){
    markThreadViewed(thread);
    filterThreads();
  }
}
window.addEventListener('storage',event=>{
  if(event.key===null){viewedActivity.clear();previousViewedActivity.clear();}
  else if(event.key.startsWith(viewedActivityPrefix)){
    const id=Number(event.key.slice(viewedActivityPrefix.length));
    if(!Number.isSafeInteger(id)||id<=0)return;
    viewedActivity.delete(id);
    if(event.newValue)retainPreviousView(id,event.oldValue);
    else previousViewedActivity.delete(id);
  }else return;
  filterThreads();
});
let stateGeneration=null,stateReloading=false;
async function handleLiveStateReload(nextGen,{notifyUser=true}={}){
  if(Number.isInteger(nextGen)&&(stateGeneration===null||nextGen>stateGeneration))stateGeneration=nextGen;
  if(stateReloading)return;
  stateReloading=true;
  try{
    discussionCache.clear();lastThreadHTML='';lastThreadKey='';indexTime=0;
    const active=entry();
    if(active?.kind==='tasks'){await cleanup.forceRefresh?.();}
    else if(active?.workMode==='review'){
      const sync=reviewSync(active);
      if(sync.hasPending()){await pollReview(active);}
      else{
        try{
          const latest=await api('reviews/'+active.review.id);
          if(latest){sync.adopt(latest);active.review=latest;active.reviewSegments=latest.segments;active.content=latest.content;active.dirty=false;active.state=null;view?.destroy();view=null;cleanup();cleanup=()=>{};mountDocument(active);}
        }catch(error){
          if(error.status===404){active.workMode='edit';active.review=null;active.reviewSegments=null;const disk=await api('file?'+new URLSearchParams({path:active.path}));active.content=disk.content;active.diskContent=disk.content;active.version=disk.version;active.dirty=false;active.state=null;view?.destroy();view=null;cleanup();cleanup=()=>{};mountDocument(active);}
        }
      }
    }else if(active&&!active.kind&&ext(active.path)==='pdf'){
      const latest=await api('pdf?'+new URLSearchParams({path:active.path}));
      if(latest){Object.assign(active,latest);closeComment();cleanup();cleanup=()=>{};clearSurface();await mountPDFDocument(active);}
    }
    await refreshBaseline();
    await refreshThreads();
    window.htmx.trigger('#file-tree','refresh');
    if(notifyUser)notify('Reloaded Looking Glass state from Git snapshot');
  }finally{stateReloading=false;}
}
async function readDiscussions(path,scope,review){
  const key=scope+':'+(path||'')+':'+(review||''),cached=discussionCache.get(key);
  const response=await fetch('/api/discussions?'+new URLSearchParams({path:path||'',scope,...(review?{review}: {})}),{headers:{'X-Looking-Glass-Token':token,...(cached?{'If-None-Match':cached.etag}:{})}});
  if(!response.ok&&response.status!==304)throw new Error((await response.json()).error);
  const genHeader=response.headers.get('X-Looking-Glass-State-Generation');
  if(genHeader!==null){
    const nextGen=Number(genHeader);
    if(Number.isInteger(nextGen)){
      if(stateGeneration===null)stateGeneration=nextGen;
      else if(nextGen>stateGeneration){stateGeneration=nextGen;queueMicrotask(()=>guard(handleLiveStateReload)(nextGen));}
    }
  }
  const data=response.status===304?cached.data:await response.json();
  if(response.status!==304){discussionCache.set(key,{data,etag:response.headers.get('ETag')});if(discussionCache.size>8)discussionCache.delete(discussionCache.keys().next().value);}
  return {data,key};
}
function receiveDiscussions(data,key,authoritative=true,activation=null,displayedPath=undefined){
  const sidebarFocus=!!document.activeElement?.closest('#discussion-sidebar');
  const focusedCard=document.activeElement?.closest('.thread');
  const previous=appStore.state.threads,discussions={threads:data.threads,availableIds:data.index.map(t=>t.id)};
  if(activation)markThreadViewed(data.threads.find(t=>t.id===activation.threadId));
  appStore.dispatch(displayedPath===undefined?{type:'THREADS_RECEIVED',...discussions,activation}:{type:'DOCUMENT_DISPLAYED',path:displayedPath,discussions,activation});navigationIndex=data.index;indexTime=Date.now();
  const e=entry();
  if(e?.kind==='original'){
    const thread=data.threads.find(t=>t.id===e.threadId);
    const resolved=e.contextResolved??e.resolvedAtOpen;
    e.contextResolved=thread?.resolved;
    const messages=thread?.messages.map(m=>m.id)||[];
    const deletedMessage=e.contextMessages?.some(id=>!messages.includes(id));
    e.contextMessages=messages;
    if(!thread||thread.resolved&&!resolved||deletedMessage||e.messageId&&!thread.messages.some(m=>m.id===e.messageId))queueMicrotask(()=>guard(returnFromOriginal)());
  }
  const retained=authoritative?discussionRetention.accept(discussionReview()?'pending-reviews':'ordinary',data.index.map(thread=>thread.id)):null;
  if(retained)composers.prune(retained);
  if(view&&e&&e.kind!=='original'){
    const old=view.state.field(spanField),byId=new Map(appStore.state.threads.map(t=>[t.id,t]));
    const spans=e.dirty?old.filter(s=>byId.has(s.id)).map(s=>({...s,resolved:byId.get(s.id).resolved})):spansFor(appStore.state.threads,e.content);
    const newlyResolved=spans.filter(s=>s.resolved&&(old.some(o=>o.id===s.id&&!o.resolved)||previous.some(t=>t.id===s.id&&!t.resolved)));
    const selected=view.state.selection.main;
    if(newlyResolved.some(s=>s.from<selected.to&&s.to>selected.from))view.dispatch({selection:{anchor:selected.head}});
    if(JSON.stringify(old)!==JSON.stringify(spans))view.dispatch({effects:spansEffect.of(spans)});
    e.state=view.state;
  }
  if(!view&&e?.dirty&&e.state&&e.kind!=='original'){
    const byId=new Map(appStore.state.threads.map(t=>[t.id,t]));
    e.state=e.state.update({effects:spansEffect.of(e.state.field(spanField).filter(s=>byId.has(s.id)).map(s=>({...s,resolved:byId.get(s.id).resolved})))}).state;
  }
  const native=markdownSelection(),resolved=appStore.state.threads.filter(t=>t.resolved&&previous.some(p=>p.id===t.id&&!p.resolved));
  if(native&&markdownSpans().some(s=>resolved.some(t=>t.id===s.id)&&s.from<native.to&&s.to>native.from)){window.getSelection()?.removeAllRanges();updateNativeTextSelection();}
  previewThreads();cleanup.highlight?.(appStore.state.threads,appStore.state.focusedThread);
  if(retained)discussionView.prune(retained);
  discussionView.render(data.html);lastThreadHTML=data.html;lastThreadKey=key;
  filterThreads();if(e?.kind!=='original')refreshMarkdownHighlights();if(entry()?.kind==='history')cleanup.updateCounts?.(data.index);
  if(displayedPath!==undefined&&activation&&sidebarFocus)$(`.thread[data-thread="${appStore.state.focusedThread}"]`)?.focus({preventScroll:true});
  if(displayedPath===undefined&&focusedCard?.hidden&&resolved.some(t=>t.id===Number(focusedCard.dataset.thread))){
    $('#discussion-sidebar').focus({preventScroll:true});
  }
}
async function refreshThreads(useCache=false,activation=null){
  if(appStore.state.requestedThread!==null&&!activation)return;
  const current=appStore.state.displayedDocument,path=discussionPath(),scope=threadScope(),review=discussionReview(),generation=++refreshNumber,key=scope+':'+(path||'')+':'+(review||'');
  const request=discussionRequests.begin(key),session=entry();
  const cached=discussionCache.get(key);
  if(useCache&&cached)receiveDiscussions(cached.data,key,false,activation);
  // Showing the in-flow loading row on every poll moves all existing cards.
  // Keep displayed discussions stable; only new views need loading feedback.
  $('#threads-loading').hidden=key===lastThreadKey||!!$('#threads .thread:not([hidden])');$('#threads').setAttribute('aria-busy','true');
  try{
  const {data}=await readDiscussions(path,scope,review);
  if(appStore.state.displayedDocument!==current||entry()!==session||review!==discussionReview()||scope!==threadScope()||!discussionRequests.accepts(request,key))return;
  if(activation?.current&&!activation.current())return;
  if(appStore.state.requestedThread!==null&&!activation)return;
  receiveDiscussions(data,key,true,activation);
  }finally{
    if(generation===refreshNumber){$('#threads-loading').hidden=true;$('#threads').setAttribute('aria-busy','false');}
  }
}
async function getNavigationIndex(){
  if(Date.now()-indexTime>2000){
    const review=discussionReview(),context=entry(),request=indexRequests.begin(context);
    const index=await api('thread-index'+(review?'?review='+review:''));
    if(indexRequests.accepts(request,entry())&&review===discussionReview()){navigationIndex=index;indexTime=Date.now();}
  }
  return navigationIndex;
}
function filterThreads(){
  const state=appStore.state,{threads,onlyUnread}=state;
  const unread=new Set();
  let closed=0;
  for(const thread of threads){
    if(thread.resolved)closed++;
    if(thread.activity===previousViewedActivity.get(thread.id))continue;
    previousViewedActivity.delete(thread.id);
    if(isThreadUnread(thread))unread.add(thread.id);
  }
  threadSearch.update(state,discussionReview());
  const visible=new Set(selectVisibleThreads(state).map(t=>t.id));
  const total=threads.length,openCount=String(total-closed);
  const totalText=`${total} ${total===1?'thread':'threads'} · ${openCount} open · ${closed} closed`;
  const unreadText=`${unread.size} unread`;
  if($('#thread-count').textContent!==openCount)$('#thread-count').textContent=openCount;
  if($('#thread-total').textContent!==totalText)$('#thread-total').textContent=totalText;
  if($('#thread-unread-count').textContent!==unreadText)$('#thread-unread-count').textContent=unreadText;
  const unreadOnly=$('#only-unread'),unreadButton=$('#thread-unread');
  unreadOnly.checked=onlyUnread;
  if(!unread.size&&document.activeElement===unreadButton){
    $('#thread-search').focus({preventScroll:true});
  }
  unreadButton.hidden=unread.size===0;
  unreadButton.setAttribute('aria-pressed',String(onlyUnread));
  unreadButton.title=onlyUnread?'Show all threads':'Show unread threads only';
  const emptyUnread=$('#thread-unread-empty');
  emptyUnread.hidden=!onlyUnread||!!visible.size||!!state.searchQuery.trim();
  const emptyText=unread.size?'No unread threads match these filters.':'No unread threads.';
  if(emptyUnread.textContent!==emptyText)emptyUnread.textContent=emptyText;
  let replyCard=null;
  $$('.thread').forEach(t=>{
    const id=Number(t.dataset.thread);
    const update=t.querySelector('.thread-update');
    if(update)update.hidden=!unread.has(id);
    t.hidden=!visible.has(id);
    t.classList.toggle('active',id===appStore.state.focusedThread);
    t.classList.toggle('collapsed',appStore.state.zen?(!zenExpandedThreads.has(id)&&(id!==state.focusedThread||zenCollapsed)):collapsedThreads.has(id));
    t.querySelector('[data-action=collapse-thread]')?.setAttribute('aria-expanded',String(!t.classList.contains('collapsed')));
    if(id===state.focusedThread&&!t.hidden&&!t.classList.contains('collapsed'))replyCard=t;
  });
  const browsing=!!state.spotlight||!!state.searchQuery.trim();
  const align=!browsing&&state.scope==='file'&&!entry()?.kind;
  alignHTMLThreadPreviews=align&&!!$('#threads>.thread.collapsed:not([hidden])');
  configureHTMLThreadPreviews();
  threadPreviews.update(threads,state.displayedDocument,{group:!browsing,align});
  discussionView.syncReply(replyCard);
}
appStore.subscribe((state,previous,event)=>{
  if(event.type!=='THREAD_ACTIVATED'&&state.threads===previous.threads&&state.focusedThread===previous.focusedThread&&state.spotlight===previous.spotlight&&state.zen===previous.zen&&state.searchQuery===previous.searchQuery&&state.scope===previous.scope&&state.showResolved===previous.showResolved&&state.onlyUnattached===previous.onlyUnattached&&state.onlyUnread===previous.onlyUnread)return;
  if(state.focusedThread!==previous.focusedThread)zenCollapsed=false;
  threadSpotlight.capture();filterThreads();threadSpotlight.render();
  if(state.focusedThread!==previous.focusedThread){zenCollapsed=false;previewThreads();cleanup.highlight?.(state.threads,state.focusedThread);refreshMarkdownHighlights();if(view&&event.origin!=='sidebar-navigation'&&!event.activation)view.dispatch({effects:threadFocusEffect.of(state.focusedThread)});}
});
function capturePassagePosition(mark,coords){
  const rendered=[...markdownViews].find(rendered=>rendered.host.contains(mark));
  const editor=rendered&&!rendered.host.closest('.cm-editor')?null:view;
  const from=editor?.posAtCoords(coords),rectAt=rendered?.readingAnchor(coords)||(from!=null?()=>editor.coordsAtPos(from):null);
  const rect=rectAt?.(),scroller=editor?.scrollDOM||$('#surface');
  return rect?{path:appStore.state.displayedDocument,editor,scroller,rectAt,top:rect.top,left:scroller.scrollLeft}:null;
}
function retainPassagePosition(){
  const position=passagePosition;if(!position)return;
  let remaining=3;
  const valid=()=>{
    if(passagePosition!==position)return false;
    if(appStore.state.displayedDocument!==position.path||!position.scroller.isConnected||position.editor&&view!==position.editor){passagePosition=null;return false;}
    return true;
  };
  const write=rect=>{
    if(!valid())return;
    if(rect)position.scroller.scrollTop+=rect.top-position.top;
    position.scroller.scrollLeft=position.left;
    if(--remaining)requestAnimationFrame(measure);else passagePosition=null;
  };
  const measure=()=>{
    if(!valid())return;
    if(position.editor)position.editor.requestMeasure({key:position,read:position.rectAt,write});
    else write(position.rectAt());
  };
  // Follow the clicked source character through focus changes and sidebar
  // reflow. Release promptly; a drag, wheel, key, or new pointer cancels it.
  requestAnimationFrame(measure);
}
function passageIds(node){
  const ids=new Set();
  for(let mark=node?.closest?.('[data-anchor]');mark&&$('#surface').contains(mark);mark=mark.parentElement.closest('[data-anchor]')){
    for(const id of (mark.dataset.anchors||mark.dataset.anchor).split(','))ids.add(Number(id));
  }
  return [...ids];
}
function showPassage(ids){
  arrowNavigation.invalidate();threadNavigator.invalidate();referenceRequests.invalidate();navigation.invalidate();
  const threads=ids.map(id=>appStore.state.threads.find(t=>t.id===id&&t.path===appStore.state.displayedDocument)).filter(Boolean);
  if(!threads.length)return;
  const selected=threads.find(t=>t.id===appStore.state.focusedThread)||threads.reduce((a,b)=>b.anchor_kind==='source'&&b.end-b.start<(a.anchor_kind==='source'?a.end-a.start:Infinity)?b:a);
  showThread(selected.id,true,threads.map(t=>t.id));
  retainPassagePosition();
}
function showThread(id,focused=false,ids=[id],reveal=true,origin=null){
  if(entry()?.kind==='original'&&entry().threadId!==id){guard(async()=>{await returnFromOriginal();await jump(id,null,focused);})();return;}
  passageActivation++;
  if(discussionsHidden)setDiscussionsHidden(false);
  zenCollapsed=false;if(!appStore.state.zen){collapsedThreads.delete(id);rememberCollapsed();}
  markThreadViewed(appStore.state.threads.find(thread=>thread.id===id));
  appStore.dispatch({type:'THREAD_ACTIVATED',threadId:id,spotlight:focused,ids,origin});
  const card=$('.thread[data-thread="'+id+'"]');
  if(!focused&&reveal)threadSpotlight.reveal(card);
}
async function focusThreadCard(id,openReply=false){
  // Keep text focus in the card so double-clicking and copying remain native.
  await jump(id,null,true,false);
  if(appStore.state.focusedThread===id){
    $(`.thread[data-thread="${id}"]`)?.focus({preventScroll:true});
    if(openReply)openThreadReply(id);
  }
}
function openThreadReply(id,focus=false){
  const card=$(`#threads .thread.active[data-thread="${id}"]:not([hidden]):not(.collapsed)`);
  if(!card)return;
  const thread=appStore.state.threads.find(t=>t.id===id);
  if(thread&&isThreadUnread(thread)){
    markThreadViewed(thread);
    filterThreads();
  }
  const field=discussionView.openReply(card);
  if(focus)field.focus();
}
function spotlightSidebarThread(id,thread){
  if(threadSpotlight.includes(id)){showThread(id,true,threadSpotlight.ids);return;}
  showThread(id,true,[id]);
}
const threadNavigator=createThreadNavigator({
  paths:{historyPath:HISTORY},
  find:id=>appStore.state.threads.find(t=>t.id===id),session:path=>tabs.get(path),displayed:()=>appStore.state.displayedDocument,
  read:id=>api('threads/'+id),open:(path,activation)=>requestFile(path,{threadNavigation:activation}),
  focus:(id,spotlight,thread,reveal)=>showThread(id,spotlight,spotlight&&threadSpotlight.includes(id)?threadSpotlight.ids:[id],true,reveal?'sidebar-navigation':'sidebar-focus'),
  selectGit:async target=>{cleanup.selectTarget?.(target);await refreshThreads();},
  revealRemoved:thread=>{if(entry()?.workMode!=='review'||entry()?.path!==thread.path)return false;const ghost=$$('.review-deletion').find(el=>Number(el.dataset.reviewDeletion)===thread.render_anchor?.edit_id&&el.textContent===thread.render_anchor?.text);if(!ghost)return false;ghost.scrollIntoView({block:'center'});return true;},
  revealRendered:async(thread,current,focusEditor)=>{if(entry().mode!=='rendered'){await setMode('rendered');if(!current())return;}renderedJump=thread.id;previewMessage('jump',{id:thread.id,behavior:focusEditor?'smooth':'instant'});},
  revealPDF:thread=>cleanup.jump?.(thread.render_anchor.page,thread.render_anchor),
  revealSource:revealSourcePassage
});
function jump(id,target=null,spotlight=false,focusEditor=true,options={}){
  cancelSidebarNavigation();
  return activateThread(id,target,spotlight,focusEditor,options);
}
function activateThread(id,target=null,spotlight=false,focusEditor=true,options={}){
  const thread=target||appStore.state.threads.find(t=>t.id===id);if(!thread)return Promise.resolve();
  zenCollapsed=false;if(!appStore.state.zen){collapsedThreads.delete(id);rememberCollapsed();}
  if(discussionsHidden)setDiscussionsHidden(false);
  appStore.dispatch({type:'THREAD_NAVIGATION_REQUESTED',threadId:id});
  return threadNavigator.activate(id,thread,spotlight,focusEditor,options).catch(error=>{if(appStore.state.requestedThread===id)appStore.dispatch({type:'THREAD_NAVIGATION_CANCELLED'});throw error;});
}
function revealSourcePassage(t,focusEditor){
  const id=t.id;
  if(t.anchor_status!=='attached'){notify('This passage needs reattachment. Select the new passage and click “Attach to selection”.');return;}
  if(t.image_annotation){const image=$(`#surface .markdown-image[data-image-id="${t.image_annotation.image_id}"]`);if(image){image.scrollIntoView({block:'center',behavior:focusEditor?'auto':'instant'});return;}}
  if(entry().mode==='preview'&&[...markdownViews].some(rendered=>rendered.host.isConnected&&rendered.jump(toRawUnits(entry().content,toUnits(entry().content,t.start)),toRawUnits(entry().content,toUnits(entry().content,t.end)),focusEditor?'auto':'instant')))return;
  if(!view){entry().mode='source';mountDocument(entry());view.dispatch({effects:spansEffect.of(spansFor(appStore.state.threads,entry().content))});}
  const resolved=resolveSourcePassage(t,{path:entry().path,content:entry().content,version:entry().version,dirty:entry().dirty,localRanges:view.state.field(spanField)});
  if(resolved.status!=='attached'){notify(resolved.reason==='local_anchor_unavailable'?'Save your draft before navigating to this passage. Its local anchor is unavailable.':'This passage is unavailable in the current revision. Read its original context or reattach it.');return;}
  const {from,to}=resolved.range;
  if(to<=view.state.doc.length){view.dispatch({selection:{anchor:from,head:to},effects:[threadFocusEffect.of(id),EditorView.scrollIntoView(from,{y:'center'})]});if(focusEditor)view.focus();}

}
const arrowNavigation=createFrameNavigator({schedule:requestAnimationFrame,cancel:cancelAnimationFrame,
  onRequest:thread=>{threadNavigator.invalidate();navigation.invalidate();appStore.dispatch({type:'THREAD_NAVIGATION_REQUESTED',threadId:thread.id});},
  activate:async(thread,{current})=>{await activateThread(thread.id,thread,true,false);if(current()&&appStore.state.focusedThread===thread.id)$(`.thread[data-thread="${thread.id}"]`)?.focus({preventScroll:true});}
});
let navigationQueue=Promise.resolve();
function navigate(direction,{sidebarFocus=false}={}){
  if(sidebarFocus){
    const state=appStore.state;
    // Keep the current passage in the ordering even after viewing or resolving it.
    const sequence=selectThreadSequence({...state,showResolved:true,onlyUnread:false});
    const target=stepThread(sequence,state.requestedThread??state.focusedThread,direction,state);
    return target ? arrowNavigation.request(target) : Promise.resolve();
  }
  navigationQueue=navigationQueue.catch(()=>{}).then(async()=>{
    const current=appStore.state;
    const sequence=current.searchQuery||current.onlyUnread?selectThreadSequence({...current,showResolved:true,onlyUnread:false}):
      [...await getNavigationIndex()].sort(compareThreadPosition);
    const state=appStore.state;
    const target=stepThread(sequence,state.focusedThread,direction,state,state.displayedDocument);
    if(target)await jump(target.id,target,state.onlyUnread);
  });return navigationQueue;
}

async function deleteDiscussion(id,messageId=null){
  const path=appStore.state.displayedDocument,scope=threadScope(),review=discussionReview(),session=entry();
  const order=selectThreadSequence(appStore.state).map(thread=>thread.id);
  const current=()=>appStore.state.displayedDocument===path&&threadScope()===scope&&discussionReview()===review&&entry()===session;
  await api('threads/'+id+(messageId==null?'':'/messages/'+messageId),'DELETE');
  const effects=current()?appStore.dispatch({type:'DISCUSSION_DELETED',threadId:id,order}):[];
  const reveal=effects.find(effect=>effect.type==='REVEAL_THREAD'),spotlight=threadSpotlight.active;
  await refreshThreads();
  if(reveal&&current()&&appStore.state.zen&&appStore.state.focusedThread===reveal.threadId){
    const target=appStore.state.threads.find(thread=>thread.id===reveal.threadId&&!thread.resolved);
    if(target){await jump(target.id,target,spotlight,false);if(appStore.state.focusedThread===target.id)$(`.thread[data-thread="${target.id}"]`)?.focus({preventScroll:true});}
  }
  if(!appStore.state.threads.some(t=>t.id===appStore.state.focusedThread))clearThreadFocus();
  if(view)view.dispatch({effects:spansEffect.of(view.state.field(spanField).filter(span=>appStore.state.threads.some(t=>t.id===span.id)))});
  notify(messageId==null?'Thread deleted':'Comment deleted');
  return appStore.state.threads.find(t=>t.id===id)||null;
}
function startGitComment(target){
  if(entry()?.kind!=='history'||!target)return;
  pending={path:HISTORY,git_target:target,quote:target.label,content:''};presentComment();
}
function presentComment(){
  const location=selectionLocation();
  $('#selected-quote').textContent=pending.quote;$('#anchor-note').hidden=!pending.html;$('#anchor-note').textContent=pending.html?(pending.render_anchor?'Rendered-only passage · no matching HTML source':'Anchored to HTML source'):'';$('#comment-body').value='';$('#comment-error').textContent='';$('#comment-dialog').show();
  if(location)placeNearSelection($('#comment-dialog'),location);
  else {$('#comment-dialog').style.left='calc(50% - 160px)';$('#comment-dialog').style.top='30%';}
  scheduleSelectionTools();$('#comment-body').focus();
}
function selectedContent(selection){return selection.git_target?'':selection.pdf_anchor?entry()?.version:selection.removed||selection.html||selection.render_anchor||selection.markdown&&!view?entry()?.content:view?.state.sliceDoc();}
async function startComment(){
  const e=entry();if(!e||e.kind)return;
  if(ext(e.path)==='pdf'){const selected=cleanup.selection?.();if(!selected)throw new Error('Select text on a single PDF page first.');pending={path:e.path,...selected,content:e.version};presentComment();return;}
  const removed=removedSelection();
  if(removed){await flushReview(e);const segment=e.review.segments.find(s=>s.kind==='delete'&&s.text===removed.removed_anchor.text);if(!segment)throw new Error('The removed passage changed. Select it again.');const stable={...removed,removed_anchor:{...removed.removed_anchor,edit_id:segment.edit_id}};pending={path:e.path,...stable,content:e.content,removed:true};presentComment();return;}
  if(renderedPreview)await captureHTMLSelection();
  if(renderedPreview&&renderedSelection){const source=htmlSelection();pending={path:e.path,...(source||{render_anchor:renderedSelection.anchor}),quote:renderedSelection.anchor.quote,content:e.content,html:true};}
  else if(markdownSelection()){const selected=markdownSelection(),text=view?view.state.sliceDoc():e.content;const start=view?selectionPoints(view.state,selected.from):Array.from(text.slice(0,selected.from)).length,end=view?selectionPoints(view.state,selected.to):Array.from(text.slice(0,selected.to)).length;pending={path:e.path,start,end,quote:Array.from(text).slice(start,end).join(''),content:text,markdown:true};}
  else{if(!view||view.state.selection.main.empty)return;const {from,to}=view.state.selection.main;pending={path:e.path,start:selectionPoints(view.state,from),end:selectionPoints(view.state,to),quote:view.state.sliceDoc(from,to),content:view.state.sliceDoc()};}
  presentComment();
}
async function submitComment(event){
  event.preventDefault();if(!pending||postingComment)return;
  const selection=pending,body=$('#comment-body').value,author=authorName;
  if(selection.path!==appStore.state.displayedDocument||selection.content!==selectedContent(selection))throw new Error('The document changed. Select the passage again before commenting.');
  postingComment=true;composers.setSending($('#comment-form'),true);
  try{
    await saveActive();const e=entry();if(selection!==pending||selection.path!==appStore.state.displayedDocument||selection.content!==selectedContent(selection))throw new Error('The selected passage changed. Select it again.');
    const anchor=selection.git_target?{git_target:selection.git_target}:{path:selection.path,...(selection.pdf_anchor?{pdf_anchor:selection.pdf_anchor}:selection.removed_anchor?{removed_anchor:selection.removed_anchor}:selection.render_anchor?{render_anchor:selection.render_anchor}:{start:selection.start,end:selection.end}),version:e.version,...(e.workMode==='review'?{review_id:e.review.id}: {})};
    const result=await composers.post('threads',{...anchor,body,author},$('#comment-form'));
    markLocalComment(result);
    composers.clear($('#comment-form'));
    if(appStore.state.displayedDocument===selection.path){closeComment();if(selection.html)previewMessage('clear-selection');appStore.dispatch({type:'THREAD_ACTIVATED',threadId:result.id});await refreshThreads();showThread(result.id);view?.focus();}
    notify('Discussion created');
  }finally{postingComment=false;composers.setSending($('#comment-form'),false);}
}

function collapseJSON(editor){
  if(!editor)return;
  ensureSyntaxTree(editor.state,editor.state.doc.length,200);
  const effects=[];
  for(let i=1;i<=editor.state.doc.lines;i++){const line=editor.state.doc.line(i),range=foldable(editor.state,line.from,line.to);if(range)effects.push(foldEffect.of(range));}
  editor.dispatch({effects});
}
function jsonControls(editor){
  const tools=document.createElement('div');tools.className='json-fold-controls';
  const collapse=document.createElement('button'),expand=document.createElement('button');
  collapse.textContent='Collapse all';expand.textContent='Expand all';collapse.onclick=()=>collapseJSON(editor);expand.onclick=()=>unfoldAll(editor);tools.append(collapse,expand);return tools;
}
function mountJSONL(e){
  const container=document.createElement('div');container.className='jsonl-split';const left=document.createElement('div'),right=document.createElement('div');left.className='jsonl-raw';right.className='jsonl-detail';
  const rawTitle=document.createElement('div');rawTitle.className='viewer-heading';rawTitle.textContent='FULL JSONL · SELECT A ROW';left.append(rawTitle);
  const navigation=document.createElement('div');navigation.className='jsonl-navigation';
  const detailTitle=document.createElement('div');detailTitle.className='viewer-heading';
  const entryButtons=document.createElement('div');entryButtons.className='jsonl-entry-buttons';entryButtons.setAttribute('role','group');entryButtons.setAttribute('aria-label','JSONL entries');
  const previousEntry=document.createElement('button'),nextEntry=document.createElement('button');
  for(const [button,label,path] of [[previousEntry,'Previous entry','m4 12 6-6 6 6'],[nextEntry,'Next entry','m4 8 6 6 6-6']]){
    button.type='button';button.setAttribute('aria-label',label);button.title=label;
    const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');icon.setAttribute('width','20');icon.setAttribute('height','20');icon.setAttribute('viewBox','0 0 20 20');icon.setAttribute('aria-hidden','true');
    const arrow=document.createElementNS(icon.namespaceURI,'path');arrow.setAttribute('d',path);arrow.setAttribute('fill','none');arrow.setAttribute('stroke','currentColor');arrow.setAttribute('stroke-width','1.5');arrow.setAttribute('stroke-linecap','round');arrow.setAttribute('stroke-linejoin','round');icon.append(arrow);button.append(icon);
  }
  entryButtons.append(previousEntry,nextEntry);navigation.append(detailTitle,entryButtons);right.append(navigation);
  const parent=document.createElement('div');parent.className='json-detail-editor';right.append(parent);
  let comparisonScroll=null;
  const detail=new EditorView({state:EditorState.create({extensions:[basicSetup,json(),syntaxHighlighting(colors),theme(),EditorView.editable.of(false),EditorState.readOnly.of(true),EditorView.lineWrapping,
    EditorView.scrollHandler.of(editor=>{
      if(!comparisonScroll)return false;
      // Restore inside CodeMirror's measure cycle, before it captures the new
      // scroll anchor. Deferring to another frame exposes the mapped old anchor.
      editor.scrollDOM.scrollTop=comparisonScroll.top;editor.scrollDOM.scrollLeft=comparisonScroll.left;
      comparisonScroll=null;return true;
    })]}),parent});
  right.insertBefore(jsonControls(detail),parent);
  const lines=e.content.split(/\r?\n/);if(lines.at(-1)==='')lines.pop();
  let selected=-1;previousEntry.disabled=nextEntry.disabled=true;
  function select(index,reveal=false){
    if(index<0||index>=lines.length||index===selected)return;
    const restore=selected!==-1,top=comparisonScroll?.top??detail.scrollDOM.scrollTop,horizontal=comparisonScroll?.left??detail.scrollDOM.scrollLeft,raw=lines[index];let text;
    try{text=JSON.stringify(JSON.parse(raw),null,2);detailTitle.textContent='ROW '+(index+1)+' / '+lines.length+' · FORMATTED JSON';}
    catch(error){text=raw;detailTitle.textContent='ROW '+(index+1)+' / '+lines.length+' · MALFORMED: '+error.message;}
    selected=index;
    if(restore)comparisonScroll={top,left:horizontal};
    detail.dispatch({changes:{from:0,to:detail.state.doc.length,insert:text},effects:restore?EditorView.scrollIntoView(0):[]});
    previousEntry.disabled=index===0;nextEntry.disabled=index===lines.length-1;
    left.querySelectorAll('.jsonl-row').forEach((row,i)=>{row.classList.toggle('selected',i===index);row.setAttribute('aria-current',String(i===index));});
    if(reveal)left.querySelector('[data-row="'+index+'"]').scrollIntoView({block:'start'});
  }
  previousEntry.onclick=()=>select(selected-1,true);nextEntry.onclick=()=>select(selected+1,true);
  left.addEventListener('keydown',event=>{if(event.target.closest('input,textarea')||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey||!['ArrowUp','ArrowDown'].includes(event.key))return;event.preventDefault();select(selected+(event.key==='ArrowUp'?-1:1),true);});
  lines.forEach((line,index)=>{const button=document.createElement('button');button.className='jsonl-row';button.dataset.row=index;let malformed=false;try{JSON.parse(line);}catch{malformed=true;}if(malformed)button.classList.add('malformed');const number=document.createElement('span');number.className='row-number';number.textContent=(index+1)+(malformed?' !':'');const source=document.createElement('code');source.textContent=line||'[empty line]';button.append(number,source);button.onclick=()=>select(index);left.append(button);});
   const search=document.createElement('div');search.className='jsonl-search';search.hidden=true;
   const input=document.createElement('input');input.placeholder='Find in JSONL…';input.setAttribute('aria-label','Find in JSONL');
   const count=document.createElement('span'),previous=document.createElement('button'),next=document.createElement('button'),close=document.createElement('button');previous.textContent='↑';next.textContent='↓';close.textContent='×';previous.setAttribute('aria-label','Previous match');next.setAttribute('aria-label','Next match');close.setAttribute('aria-label','Close JSONL search');
   let matches=[],at=-1;
   function go(direction){if(!matches.length)return;at=(at+direction+matches.length)%matches.length;const index=matches[at];select(index);left.querySelector('[data-row="'+index+'"]').scrollIntoView({block:'center'});count.textContent=(at+1)+' / '+matches.length;}
   function find(){const query=input.value.toLowerCase();matches=[];at=-1;left.querySelectorAll('.jsonl-row').forEach((row,index)=>{const hit=!!query&&lines[index].toLowerCase().includes(query);row.classList.toggle('jsonl-match',hit);if(hit)matches.push(index);});count.textContent=matches.length?'':'No matches';go(1);}
   input.oninput=find;input.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();go(event.shiftKey?-1:1);}if(event.key==='Escape'){event.preventDefault();search.hidden=true;left.focus();}};
   previous.onclick=()=>go(-1);next.onclick=()=>go(1);close.onclick=()=>{search.hidden=true;left.focus();};search.append(input,count,previous,next,close);left.tabIndex=0;left.insertBefore(search,rawTitle.nextSibling);
   jsonlSearch=()=>{search.hidden=false;input.focus();input.select();};
   container.append(left,right);$('#surface').append(container);if(lines.length)select(0);cleanup=()=>{jsonlSearch=null;detail.destroy();};
}
async function mountImage(e){
  const host=document.createElement('div');host.className='image-view';
  const tools=document.createElement('div');tools.className='image-tools';
  const viewport=document.createElement('div');viewport.className='image-viewport';viewport.tabIndex=0;
  const stage=document.createElement('div');stage.className='image-stage';
  const img=document.createElement('img');img.alt=e.path;img.draggable=false;
  const status=document.createElement('div');status.className='image-status';status.setAttribute('role','status');status.textContent='Loading image…';
  stage.append(img);viewport.append(stage);host.append(tools,viewport,status);$('#surface').append(host);
  let scale=1,fitted=true,url,observer;
  const label=document.createElement('span');
  function resize(next){
    const before=scale;scale=Math.max(.01,Math.min(16,next));
    const x=(viewport.scrollLeft+viewport.clientWidth/2)/before,y=(viewport.scrollTop+viewport.clientHeight/2)/before;
    img.style.width=img.naturalWidth*scale+'px';img.style.height=img.naturalHeight*scale+'px';
    stage.style.width=Math.max(viewport.clientWidth,img.naturalWidth*scale)+'px';stage.style.height=Math.max(viewport.clientHeight,img.naturalHeight*scale)+'px';
    viewport.scrollLeft=x*scale-viewport.clientWidth/2;viewport.scrollTop=y*scale-viewport.clientHeight/2;
    label.textContent=Math.round(scale*100)+'% · '+img.naturalWidth+' × '+img.naturalHeight;
  }
  function fit(){fitted=true;resize(Math.min((viewport.clientWidth-32)/img.naturalWidth,(viewport.clientHeight-32)/img.naturalHeight,1));}
  for(const [name,action] of [['Zoom out',()=>{fitted=false;resize(scale/1.25);}],['Zoom in',()=>{fitted=false;resize(scale*1.25);}],['Fit to view',fit],['Actual size',()=>{fitted=false;resize(1);}]] ){
    const button=document.createElement('button');button.textContent=name;button.onclick=action;tools.append(button);
  }
  tools.append(label);
  viewport.addEventListener('wheel',event=>{event.preventDefault();fitted=false;resize(scale*Math.exp(-event.deltaY*.002));},{passive:false});
  let drag=null;
  viewport.onpointerdown=event=>{if(event.button!==0)return;drag={x:event.clientX,y:event.clientY,left:viewport.scrollLeft,top:viewport.scrollTop};viewport.setPointerCapture(event.pointerId);viewport.classList.add('dragging');event.preventDefault();};
  viewport.onpointermove=event=>{if(drag){viewport.scrollLeft=drag.left+drag.x-event.clientX;viewport.scrollTop=drag.top+drag.y-event.clientY;}};
  viewport.onpointerup=viewport.onpointercancel=()=>{drag=null;viewport.classList.remove('dragging');};
  cleanup=()=>{observer?.disconnect();if(url)URL.revokeObjectURL(url);};
  try{
    e.version=(await api('stat?'+new URLSearchParams({path:e.path}))).version;
    const buffer=await binary(e.path),type=ext(e.path)==='svg'?'image/svg+xml':ext(e.path)==='png'?'image/png':'image/jpeg';
    url=URL.createObjectURL(new Blob([buffer],{type}));img.src=url;await img.decode();
    status.remove();fit();observer=new ResizeObserver(()=>{if(fitted)fit();else resize(scale);});observer.observe(viewport);
  }catch(error){status.textContent='Unable to display this image: '+error.message;img.hidden=true;tools.querySelectorAll('button').forEach(button=>button.disabled=true);}
}

async function mountSTL(e){
  const host=document.createElement('div');host.className='stl-view';const tools=document.createElement('div');tools.className='stl-tools';const fit=document.createElement('button');fit.textContent='Fit to view';const info=document.createElement('span');info.textContent='Orbit: drag · Pan: right drag · Zoom: scroll';tools.append(fit,info);host.append(tools);$('#surface').append(host);
  const status=document.createElement('div');status.className='stl-status';status.setAttribute('role','status');status.textContent='Loading model…';host.append(status);fit.disabled=true;
  let geometry, material, renderer, controls, observer;
  const dispose=()=>{observer?.disconnect();renderer?.setAnimationLoop?.(null);controls?.dispose();geometry?.dispose();material?.dispose();renderer?.dispose?.();};
  cleanup=dispose;
  try{
  e.version=(await api('stat?'+new URLSearchParams({path:e.path}))).version;
  const buffer=await binary(e.path);geometry=new STLLoader().parse(buffer);
  const count=geometry.attributes.position?.count;
  if(!count||count%3)throw new Error('No complete triangles found in STL.');
  geometry.computeBoundingBox();
  const bounds=geometry.boundingBox;
  if(![...bounds.min.toArray(),...bounds.max.toArray()].every(Number.isFinite))throw new Error('STL contains invalid vertex coordinates.');
  geometry.center();geometry.computeBoundingSphere();
  const radius=geometry.boundingSphere.radius;
  if(!Number.isFinite(radius)||radius<=0)throw new Error('STL has no visible surface.');
  // Keep the scene in a predictable range, even for microscopic or huge models.
  geometry.scale(1/radius,1/radius,1/radius);geometry.computeVertexNormals();geometry.computeBoundingSphere();
  const canvas=document.createElement('canvas');let context=null;
  try{context=canvas.getContext('webgl2',{antialias:true,alpha:true});}catch{}
  if(context){
    try{renderer=new THREE.WebGLRenderer({canvas,context,antialias:true,alpha:true});renderer.setPixelRatio(Math.min(devicePixelRatio,2));}catch{context=null;}
  }
  const software=!context;
  if(software){
    renderer=new SVGRenderer();
    // Bound software-rendering work so large files do not freeze the editor.
    const limit=12000,triangles=count/3;
    if(triangles>limit){
      const source=geometry.attributes.position.array,positions=new Float32Array(limit*9);
      for(let i=0;i<limit;i++)positions.set(source.subarray(Math.floor(i*triangles/limit)*9,Math.floor(i*triangles/limit)*9+9),i*9);
      geometry.dispose();geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.BufferAttribute(positions,3));geometry.computeVertexNormals();
    }
  }
  host.dataset.renderer=software?'software':'webgl';host.append(renderer.domElement);
  const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(45,1,0.01,1000);
  controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=!software;controls.minDistance=0.05;controls.maxDistance=100;
  material=new THREE.MeshStandardMaterial({color:0x9470c2,metalness:0.08,roughness:0.75,side:THREE.DoubleSide});scene.add(new THREE.Mesh(geometry,material));scene.add(new THREE.AmbientLight(0xffffff,0.65));scene.add(new THREE.HemisphereLight(0xffffff,0x554766,1.25));const light=new THREE.DirectionalLight(0xffffff,2);light.position.set(4,7,8);scene.add(light);
  const render=()=>renderer.render(scene,camera);
  function fitView(){const halfFov=Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov/2))*Math.min(camera.aspect,1));const distance=1.2/Math.sin(halfFov);camera.position.copy(new THREE.Vector3(2.5,1.7,2.5).normalize().multiplyScalar(distance));controls.target.set(0,0,0);controls.update();render();}
  function resize(){const w=Math.max(host.clientWidth,1),h=Math.max(host.clientHeight,1);renderer.setSize(w,h);camera.aspect=w/h;camera.updateProjectionMatrix();render();}
  fit.onclick=fitView;resize();fitView();fit.disabled=false;status.remove();
  observer=new ResizeObserver(resize);observer.observe(host);
  if(software)controls.addEventListener('change',render);
  else{
    renderer.setAnimationLoop(()=>{controls.update();render();});
    renderer.domElement.addEventListener('webglcontextlost',()=>{status.textContent='The graphics context was lost. Reopen this file to reload the viewer.';host.append(status);});
    renderer.domElement.addEventListener('webglcontextrestored',()=>status.remove());
  }
  const stats=document.createElement('span');stats.className='stl-stats';stats.textContent=(count/3).toLocaleString()+' triangles';
  if(software)stats.textContent+=' · Software preview'+(count/3>12000?' · detail reduced to 12,000 triangles':'');
  host.append(stats);
  }catch(error){dispose();status.textContent='Unable to display this STL: '+error.message;fit.disabled=true;notify(error.message,true);}
}

async function poll(){
  if(polling||saving||fileMutation||navigation.busy||document.hidden)return;polling=true;
  try{
    for(const e of [...tabs.values()]){
      if(e.kind)continue;
      const requestedPath=e.path;
      try{
        if(e.workMode==='review'){await pollReview(e);continue;}
        const requestedVersion=e.version;
        if(ext(e.path)==='pdf'){
          const disk=await api('pdf?'+new URLSearchParams({path:e.path,version:requestedVersion,bookmark_revision:e.bookmark_revision}));
          if(!disk)continue;
          if(e.path!==requestedPath||e.version!==requestedVersion||navigation.busy||saving||fileMutation)continue;
          if(disk.version!==e.version){Object.assign(e,disk);if(e.path===appStore.state.displayedDocument){closeComment();cleanup();cleanup=()=>{};clearSurface();await mountPDFDocument(e);notify('PDF changed; previous passage comments need reattachment.');}}
          else if(disk.bookmark_revision!==e.bookmark_revision){notify('PDF bookmarks changed elsewhere. Use Reload contents to load them.');}
          continue;
        }
        if(ext(e.path)==='stl'||isImage(e.path)){
          const disk=await api('stat?'+new URLSearchParams({path:e.path}));
          if(e.path!==requestedPath||e.version!==requestedVersion||navigation.busy||saving||fileMutation)continue;
          if(disk.version!==e.version){e.version=disk.version;if(e.path===appStore.state.displayedDocument){cleanup();cleanup=()=>{};clearSurface();if(isImage(e.path))await mountImage(e);else await mountSTL(e);notify('Reloaded the external viewer change');}}
          continue;
        }
        const disk=await api('file?'+new URLSearchParams({path:e.path,version:requestedVersion}));
        if(!disk)continue;
        if(e.path!==requestedPath||e.version!==requestedVersion||navigation.busy||saving||fileMutation)continue;
        if(disk.version===e.version)continue;
        if(e.dirty){e.conflict=disk;if(e.path===appStore.state.displayedDocument)notify('External change detected; your draft is preserved.',true);}
        else{disposeReport(e);e.content=disk.content;e.diskContent=disk.content;e.version=disk.version;e.state=null;e.conflict=null;if(e.path===appStore.state.displayedDocument){view?.destroy();view=null;cleanup();cleanup=()=>{};clearSurface();if(ext(e.path)==='jsonl')mountJSONL(e);else mountDocument(e);notify('Reloaded the external change');}}
      }catch(error){if(e.path!==requestedPath||fileMutation)continue;if(error.status===404){e.conflict={deleted:true};if(e.path===appStore.state.displayedDocument)notify(error.message,true);}else notify(error.message,true);}
    }
    updateToolbar();
    await refreshBaseline();
    // Refresh preserves reply text, focus and selection. Status changes must
    // remain visible while a reply is being composed.
    await refreshThreads();
  }catch(e){notify(e.message,true);}finally{polling=false;}
}

const gitDialog=createGitDialog($('#git-dialog'),{
  api,
  isDirty:path=>!!tabs.get(path)?.dirty,
  onBaselineRefresh:refreshBaseline,
  onStateReload:handleLiveStateReload,
  notify,
});

let fileTreeETag=null;
document.addEventListener('htmx:configRequest',event=>{
  event.detail.headers['X-Looking-Glass-Token']=token;
  if(event.detail.elt.id==='file-tree'&&fileTreeETag)event.detail.headers['If-None-Match']=fileTreeETag;
});
document.addEventListener('htmx:beforeSwap',event=>{
  if(event.detail.target.id!=='file-tree')return;
  if(event.detail.xhr.status===304){event.detail.shouldSwap=false;return;}
  if(event.detail.xhr.status===200)fileTreeETag=event.detail.xhr.getResponseHeader('ETag');
});
window.addEventListener('message',guard(async event=>{
  const message=event.data,preview=[...tabs.values()].map(e=>e.htmlSurface?.preview).find(p=>p&&event.source===p.frame.contentWindow&&message?.lookingGlass===p.channel);
  if(!preview||event.origin!=='null')return;
  if(message.type==='ready'){
    preview.ready=true;preview.resolveReady?.();
    preview.frame.contentWindow.postMessage({lookingGlass:preview.channel,type:'initialize',mapping:preview.mapping},'*');
    if(preview===renderedPreview){previewThreads();configureHTMLThreadPreviews();if(renderedJump)previewMessage('jump',{id:renderedJump});}
  }
  if(message.type==='suspended'){preview.requests?.get(message.requestId)?.();preview.requests?.delete(message.requestId);}
  if(preview!==renderedPreview)return;
  if(message.type==='thread-preview-positions'&&preview.measureThreadPreviews&&Array.isArray(message.points)){
    const {scrollTop,height,scrollHeight}=message;
    if(![scrollTop,height,scrollHeight].every(value=>Number.isFinite(value)&&value>=0&&value<=33554432))return;
    const points=new Map(message.points.slice(0,4096).filter(point=>Array.isArray(point)&&
      Number.isSafeInteger(point[0])&&Number.isFinite(point[1])&&Math.abs(point[1])<=33554432));
    const tracked=preview.threadPreviewLayout?.scrollTop!==scrollTop;
    preview.threadPreviewLayout={scrollTop,height,scrollHeight,points};
    threadPreviews.schedule(tracked);
  }
  if(message.type==='selection'){
    const selection=message.selection;
    renderedSelection=selection&&typeof selection.anchor?.quote==='string'&&selection.anchor.quote.length<=50000&&['left','right','top','bottom'].every(key=>Number.isFinite(selection.rect?.[key]))?selection:null;
    preview.requests?.get(message.requestId)?.();preview.requests?.delete(message.requestId);
    updateToolbar();
  }
  if(message.type==='unmapped'){
    const thread=appStore.state.threads.find(t=>t.id===message.id&&t.path===appStore.state.displayedDocument&&t.anchor_kind==='source');
    if(thread){await setMode('source');await jump(thread.id);notify('Showing the anchored HTML source.');}
  }
  if(message.type==='comment')await startComment();
  if(message.type==='quick-open')await showQuickOpen();
  if(message.type==='file-history'&&[-1,1].includes(message.direction)&&!document.querySelector('dialog:modal'))historyControls.step(message.direction);
  if(message.type==='collapse-files')$('#collapse-files').click();
  if(message.type==='zen')toggleZen();
  if(message.type==='exit-spotlight'){passageActivation++;clearSpotlight();}
  if(message.type==='thread'&&appStore.state.threads.some(t=>t.id===message.id&&t.path===appStore.state.displayedDocument))showPassage(Array.isArray(message.ids)?message.ids:[message.id]);
  if(message.type==='anchors'&&Array.isArray(message.statuses)){
    let changed=false;
    for(const status of message.statuses){const thread=appStore.state.threads.find(t=>t.id===status.id&&t.anchor_kind==='rendered');if(!thread||typeof status.attached!=='boolean')continue;
      if(renderedPreview!==preview||!tabs.has(preview.path))return;
      const next=status.attached?'attached':'needs_reattachment';if(thread.anchor_status===next)continue;
      await api('threads/'+thread.id,'PATCH',{render_attached:status.attached,version:tabs.get(preview.path).version,...(entry()?.workMode==='review'?{review_id:entry().review.id}: {})});changed=true;
    }
    if(changed&&renderedPreview===preview)await refreshThreads();
  }
}));
document.addEventListener('htmx:beforeSwap',event=>{if(event.detail.target.id==='threads'){const query=new URL(event.detail.xhr.responseURL,location.href).searchParams;if(query.get('path')!==(appStore.state.displayedDocument||'')||query.get('scope')!==threadScope())event.detail.shouldSwap=false;}});
document.addEventListener('htmx:afterSwap',event=>{if(event.detail.target.id==='file-tree'){$$('.file-folder').forEach(folder=>folder.open=expandedFolders.has(folder.dataset.directory));filterFiles();renderTabs();}if(event.detail.target.id==='threads')filterThreads();});
// Persist user gestures synchronously. Native toggle events are deferred and
// also fire for filter/refresh changes, which must not overwrite saved state.
document.addEventListener('click',event=>{
  const summary=event.target.closest('.file-folder > summary');if(!summary)return;
  event.preventDefault();const folder=summary.parentElement;folder.open=!folder.open;
  if($('#file-filter').value)return;
  if(folder.open)expandedFolders.add(folder.dataset.directory);else expandedFolders.delete(folder.dataset.directory);
  localStorage.setItem('looking-glass-folders:'+root,JSON.stringify([...expandedFolders]));
});
document.addEventListener('htmx:responseError',event=>notify('Sidebar request failed: '+event.detail.xhr.status,true));
function beginSelection(event){
  if(event.button===0&&event.target.closest?.('#editor,#surface .markdown-preview,#surface .textLayer')){selectingText=true;scheduleSelectionTools();}
}
function settleSelection(){
  if(!selectingText)return;selectingText=false;
  // Rendered table selections belong to the native DOM, not CodeMirror.
  // Dispatching an editor update here can replace them with its source caret.
  // Let ordinary editor gestures settle before revealing syntax.
  const editor=view;
  requestAnimationFrame(()=>{if(view&&view===editor&&!markdownSelection())view.dispatch({effects:selectionSettled.of(null)});updateToolbar();scheduleSelectionTools();});
}
// CodeMirror selects through mouse events. Pointer events alone can leave this
// UI's drag state stuck after an interrupted gesture or an out-of-window release.
for(const type of ['pointerdown','mousedown'])document.addEventListener(type,beginSelection,true);
for(const type of ['pointerup','mouseup','pointercancel','dragend'])window.addEventListener(type,settleSelection,true);
for(const type of ['pointermove','mousemove'])window.addEventListener(type,event=>{
  if(selectingText&&(event.buttons&1)===0)settleSelection();
},true);
window.addEventListener('blur',settleSelection);
document.addEventListener('visibilitychange',()=>{if(document.hidden)settleSelection();});
document.addEventListener('selectionchange',()=>{updateNativeTextSelection();updateToolbar();scheduleSelectionTools();});
document.addEventListener('focusin',event=>{if(appStore.state.requestedThread!==null&&event.target.closest('#discussion-sidebar')&&event.target.matches('input,textarea,[contenteditable]'))cancelSidebarNavigation();scheduleSelectionTools();});
document.addEventListener('scroll',scheduleSelectionTools,true);
window.addEventListener('resize',()=>{scheduleSelectionTools();if($('#comment-dialog').open){const location=selectionLocation();if(location)placeNearSelection($('#comment-dialog'),location);}});
document.addEventListener('keydown',event=>{
  const direction = fileHistoryDirection(event);
  if (direction) {
    event.preventDefault();
    event.stopPropagation();
    if (!document.querySelector('dialog:modal')) historyControls.step(direction);
    return;
  }
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'&&!document.querySelector('dialog:modal')){event.preventDefault();guard(saveActive)();return;}
  if (event.altKey && !event.shiftKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyT') {
    event.preventDefault();
    if (!event.repeat) guard(toggleTasks)();
    return;
  }
  if(event.altKey&&!event.ctrlKey&&!event.metaKey&&event.key.toLowerCase()==='q'){event.preventDefault();$('#collapse-files').click();return;}
  if($('#file-mentions')&&event.target.matches('#comment-body,.reply-form textarea,#edit-comment-body')&&['Escape','ArrowUp','ArrowDown','Enter'].includes(event.key)&&!event.ctrlKey&&!event.metaKey)return;
  if(event.target.closest?.('#author-popover,.lg-dialog,.image-editor,.image-comment-box,.image-comment-marker,.image-resize'))return;
  passagePosition=null;
  if(event.key==='Escape'){passageActivation++;pressedPassage=null;}
  // Let the focused navigation panel consume Escape before context/spotlight.
  if(event.key==='Escape'&&event.target.closest?.('#file-history[open],.reading-outline[open],.cm-thread-choices'))return;
  if(isZenShortcut(event)){event.preventDefault();event.stopPropagation();toggleZen();return;}
  if(view&&event.target.closest?.('.document-panel')&&!document.querySelector('dialog:modal')&&documentSearchShortcut(view,event)){event.preventDefault();event.stopPropagation();return;}
  // Focusable table regions keep native cell selection/copying, while editor
  // commands still target the document rather than the browser page.
  if(view&&event.target.closest?.('.md-table,.md-formula')&&(event.ctrlKey||event.metaKey)&&!event.altKey){
    const key=event.key.toLowerCase();
    if((!event.shiftKey&&['a','s','y'].includes(key))||key==='z'){
      event.preventDefault();
      if(key==='s')guard(saveActive)();
      else{view.focus();if(key==='a')view.dispatch({selection:{anchor:0,head:view.state.doc.length},userEvent:'select'});else if(key==='y'||event.shiftKey)redo(view);else undo(view);}
      return;
    }
  }
  if((event.ctrlKey||event.metaKey)&&event.key==='Enter'&&!event.target.closest?.('#discussion-sidebar')&&markdownSelection()&&!$('#comment-dialog').open){event.preventDefault();guard(startComment)();return;}
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='p'){event.preventDefault();event.stopPropagation();guard(showQuickOpen)();}
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='f'&&jsonlSearch&&!document.querySelector('dialog:modal')){event.preventDefault();jsonlSearch();}
  if(event.key==='Escape'&&$('#comment-dialog').open){event.preventDefault();closeComment();view?.focus();}
  else if(event.key==='Escape'&&contextVisit&&!document.querySelector('dialog:modal')){event.preventDefault();guard(returnFromOriginal)();}
  else if(event.key==='Escape'&&threadSpotlight.active){
    event.preventDefault();cancelSidebarNavigation();
    const card=$(`.thread[data-thread="${appStore.state.focusedThread}"]`);
    // Leave text entry before leaving the passage's focused discussion view.
    if(event.target.matches('#thread-search,.reply-form textarea')&&card&&!card.hidden&&!document.querySelector('dialog:modal')){
      event.stopPropagation();threadSearch.closePicker();card.focus({preventScroll:true});
    }
    else clearSpotlight();
  }
},true);
document.addEventListener('pointerdown',event=>{
  passageActivation++;
  const mark=event.button===0&&event.target.closest?.('#surface [data-anchor]');
  passagePosition=mark?capturePassagePosition(mark,{x:event.clientX,y:event.clientY}):null;
  pressedPassage=mark?{ids:passageIds(mark),path:appStore.state.displayedDocument,native:!!mark.closest('.md-table,.md-formula,.markdown-preview'),x:event.clientX,y:event.clientY}:null;
},true);
document.addEventListener('pointermove',event=>{if(pressedPassage&&Math.hypot(event.clientX-pressedPassage.x,event.clientY-pressedPassage.y)>4){pressedPassage=null;passagePosition=null;}},true);
document.addEventListener('pointerup',event=>{
  const passage=pressedPassage;pressedPassage=null;if(!passage||event.button!==0)return;
  const generation=passageActivation,position=passagePosition;
  // Moving the caret may replace the pressed node, suppressing its click event.
  // Wait until CodeMirror settles; an actual text selection always takes priority.
  requestAnimationFrame(()=>{
    if(generation!==passageActivation||appStore.state.displayedDocument!==passage.path)return;
    if(!window.getSelection()?.toString()&&(passage.native||!view||view.state.selection.main.empty))showPassage(passage.ids);
    else if(passagePosition===position)passagePosition=null;
  });
},true);
document.addEventListener('pointercancel',()=>{passageActivation++;pressedPassage=null;passagePosition=null;},true);
document.addEventListener('wheel',()=>{passagePosition=null;}, {capture:true,passive:true});
document.addEventListener('touchmove',()=>{passagePosition=null;}, {capture:true,passive:true});
document.addEventListener('keydown',event=>{
  const sidebar=event.target.closest?.('#discussion-sidebar');
  if(!sidebar||document.body.classList.contains('tasks-view')||event.defaultPrevented||event.altKey||event.shiftKey||
    event.isComposing||event.target.closest('input,textarea,select,[contenteditable],[role=textbox],[role=separator]')||
    document.querySelector('dialog:modal'))return;
  if(event.ctrlKey||event.metaKey){
    if(event.key!=='Enter')return;
    const card=event.target.closest('.thread')||(event.target===sidebar?sidebar.querySelector('.thread.active:not([hidden])'):null);
    if(!card||card.hidden)return;
    event.preventDefault();
    if(!event.repeat&&card.dataset.resolved==='false'){
      const resolve=card.querySelector('[data-action="resolve"]');
      if(resolve&&!resolve.disabled){
        card.focus({preventScroll:true});
        resolve.click();
      }
    }
    return;
  }
  if((threadSpotlight.active||event.target===sidebar||appStore.state.zen)&&['ArrowLeft','ArrowRight'].includes(event.key)){
    event.preventDefault();guard(()=>navigate(event.key==='ArrowRight'?1:-1,{sidebarFocus:true}))();return;
  }
  if(threadSpotlight.active&&event.key==='ArrowUp'){event.preventDefault();cancelSidebarNavigation();$('#thread-search').focus({preventScroll:true});return;}
  if(threadSpotlight.active&&event.key==='ArrowDown'){
    cancelSidebarNavigation();
    const id=appStore.state.focusedThread,card=$(`.thread[data-thread="${id}"]`);
    if(card&&!card.hidden){event.preventDefault();zenCollapsed=false;collapsedThreads.delete(id);rememberCollapsed();filterThreads();openThreadReply(id,true);}
    return;
  }
  if(event.target.matches('.thread')&&(event.key==='Enter'||event.key===' ')){
    event.preventDefault();guard(()=>focusThreadCard(Number(event.target.dataset.thread),true))();
  }
});
document.addEventListener('click',guard(async event=>{
  const fileReference=event.target.closest('a[data-file-reference]');if(fileReference){event.preventDefault();await openFile(fileReference.dataset.fileReference);return;}
  const reference=event.target.closest('a[data-thread-reference]');
  if(reference){
    event.preventDefault();
    cancelSidebarNavigation();
    const id=Number(reference.dataset.threadReference),request=referenceRequests.begin(id);
    let thread;
    try{thread=await api('threads/'+id+(discussionReview()?'?review='+discussionReview():''));}
    catch(error){if(!referenceRequests.accepts(request,id))return;if(error.status===404){notify('Thread #'+id+' is unavailable.',true);return;}throw error;}
    if(!referenceRequests.accepts(request,id))return;
    await jump(id,thread,true,false,{openUnavailable:true});
    if(appStore.state.focusedThread===id)$(`.thread[data-thread="${id}"]`)?.focus({preventScroll:true});
    return;
  }
  const anchor=event.target.closest('#surface [data-anchor]'),passage=anchor?Number(anchor.dataset.anchor):null;
  if(passage&&event.detail===1&&!window.getSelection()?.toString()&&(anchor.closest('.md-table,.md-formula,.markdown-preview')||!view||view.state.selection.main.empty)){showPassage(passageIds(anchor));return;}
  const file=event.target.closest('.file-entry');if(file)await openFile(file.dataset.path);
  const close=event.target.closest('[data-close]');if(close)close.closest('dialog').close();
  const card=event.target.closest('.thread');
  const action=event.target.closest('[data-action]');
  const selection=window.getSelection();
  const selecting=event.detail>1||!!(selection?.toString()&&card?.contains(selection.anchorNode));
  if(card&&!action){
    if(!selecting&&!event.defaultPrevented&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey&&!event.target.closest('button,a,input,textarea,select,label,summary,[contenteditable],[role=button]'))await focusThreadCard(Number(card.dataset.thread),true);
    return;
  }
  if(!action)return;
  if(action.tagName==='BLOCKQUOTE'&&selecting)return;
  const id=Number(action.closest('.thread').dataset.thread),t=appStore.state.threads.find(t=>t.id===id);
  if(!['jump','expand-thread'].includes(action.dataset.action))cancelSidebarNavigation();
  if(action.dataset.action==='copy-thread'){await navigator.clipboard.writeText('#'+id);notify('Thread reference copied');return;}
  if(action.dataset.action==='edit-message'){const message=t.messages.find(m=>m.id===Number(action.dataset.message));$('#edit-comment-body').value=message.body;$('#edit-comment-form').dataset.thread=id;$('#edit-comment-form').dataset.message=message.id;$('#edit-comment-dialog').showModal();return;}
  if(action.dataset.action==='collapse-thread'){
    if(contextVisit&&entry()?.threadId===id)await returnFromOriginal();
    if(appStore.state.zen){
      zenExpandedThreads.delete(id);
      if(id===appStore.state.focusedThread)zenCollapsed=true;
    }else{collapsedThreads.add(id);rememberCollapsed();}
    filterThreads();return;
  }
  if(action.dataset.action==='expand-thread'){await focusThreadCard(id,true);return;}
  if(action.dataset.action==='open-reply'){
    const {focusedThread,onlyUnread}=appStore.state;
    if(focusedThread!==id||(onlyUnread&&!threadSpotlight.active)){
      if(entry()?.kind==='original'&&entry().threadId!==id)await focusThreadCard(id);
      else showThread(id,threadSpotlight.active||onlyUnread,threadSpotlight.includes(id)?threadSpotlight.ids:[id],false);
    }
    openThreadReply(id,true);
    return;
  }
  if(action.dataset.action==='original'||action.dataset.action==='message-original'){await openOriginal(id,action.dataset.message);spotlightSidebarThread(id,t);return;}
  if(action.dataset.action.endsWith('-attachment')){
    const attachmentId=Number(action.closest('[data-attachment]').dataset.attachment),item=t.attachments.find(a=>a.id===attachmentId);
    if(action.dataset.action==='rename-attachment'){await requestText({title:'Rename attachment',value:item.name,onSubmit:async name=>{await api('attachments/'+attachmentId,'PATCH',{name});await refreshThreads();}});return;}
    if(action.dataset.action==='delete-attachment'){if(await confirmAction({title:'Remove attachment?',message:item.name,confirmLabel:'Remove attachment',symbol:'trash',danger:true})){await api('attachments/'+attachmentId,'DELETE');await refreshThreads();}return;}
    const url=URL.createObjectURL(await fetchAttachment('attachments/'+attachmentId));
    if(action.dataset.action==='preview-attachment'){
      $('#attachment-title').textContent=item.name;$('#attachment-image').src=url;$('#attachment-image').alt=item.name;
      $('#attachment-dialog').addEventListener('close',()=>{URL.revokeObjectURL(url);$('#attachment-image').removeAttribute('src');},{once:true});$('#attachment-dialog').showModal();
    }else{const link=document.createElement('a');link.href=url;link.download=item.name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}return;
  }
  if(action.dataset.action==='jump'){await focusThreadCard(id,action.tagName==='BLOCKQUOTE');return;}
  if(action.dataset.action==='resolve'){
    if(appStore.state.focusedThread===id&&(event.isTrusted||document.activeElement===action)){
      action.closest('.thread').focus({preventScroll:true});
    }
    action.disabled=true;
    try{
      await api('threads/'+id,'PATCH',{resolved:!t.resolved});
      await refreshThreads();
    }finally{action.disabled=false;}
  }
  if(action.dataset.action==='delete-thread'||action.dataset.action==='delete-message'){
    const whole=action.dataset.action==='delete-thread';if(!await confirmAction({title:whole?'Delete thread?':'Delete comment?',message:whole?'This thread and all its comments will be deleted.':'This comment will be deleted.',confirmLabel:whole?'Delete thread':'Delete comment',symbol:'trash',danger:true}))return;
    await deleteDiscussion(id,whole?null:action.dataset.message);
  }
  if(action.dataset.action==='reattach'){
    if(t.path!==appStore.state.displayedDocument){await openFile(t.path);showThread(id);notify('Select the new passage in this file, then attach the thread.');return;}
    if(renderedPreview)await captureHTMLSelection();
    if(t.anchor_kind==='pdf'){const selected=cleanup.selection?.();if(!selected)throw new Error('Select text on one PDF page first.');await api('threads/'+id,'PATCH',{pdf_anchor:selected.pdf_anchor,version:entry().version});await refreshThreads();await jump(id);return;}
    if(t.anchor_kind==='rendered'){if(!renderedSelection)throw new Error('Select the new passage in the rendered report first.');await saveActive();await api('threads/'+id,'PATCH',{render_anchor:renderedSelection.anchor,version:entry().version,...(entry().workMode==='review'?{review_id:entry().review.id}: {})});await refreshThreads();await jump(id);return;}
    if(renderedPreview){const source=htmlSelection();if(!source)throw new Error('Select a passage with matching HTML source, or attach it in source mode.');await saveActive();await api('threads/'+id,'PATCH',{...source,version:entry().version,...(entry().workMode==='review'?{review_id:entry().review.id}: {})});await refreshThreads();await jump(id);return;}
    if(!view||view.state.selection.main.empty)throw new Error('Select the new passage in the editor first.');const {from,to}=view.state.selection.main;const start=selectionPoints(view.state,from),end=selectionPoints(view.state,to);await saveActive();await api('threads/'+id,'PATCH',{start,end,version:entry().version,...(entry().workMode==='review'?{review_id:entry().review.id}: {})});await refreshThreads();await jump(id);
  }
}));
document.addEventListener('submit',event=>{
  if(event.target.matches('.reply-form')){event.preventDefault();guard(async()=>{
    const form=event.target;if(composers.isSending(form))return;
    const id=Number(form.dataset.replyThread),field=form.querySelector('textarea'),body=field.value;
    composers.setSending(form,true);composers.status(form,'Sending…');
    try{
      markLocalComment(await composers.post('threads/'+id+'/replies',{author:authorName,body,...(discussionReview()?{review_id:discussionReview()}: {})},form));
      composers.complete(form,body);
      composers.status(form,'');
      await refreshThreads();filterThreads();notify('Reply added');
    }catch(error){composers.status(form,error.message,true);throw error;}
    finally{composers.setSending(form,false);}

  })();}
});
$('#edit-comment-form').onsubmit=event=>{event.preventDefault();const form=event.currentTarget;guard(async()=>{markLocalComment(await api('threads/'+form.dataset.thread+'/messages/'+form.dataset.message,'PATCH',{body:$('#edit-comment-body').value}));$('#edit-comment-dialog').close();await refreshThreads();})();};
$('#comment-form').onsubmit=event=>{submitComment(event).catch(error=>{$('#comment-error').textContent=error.message;notify(error.message,true);});};
$('#comment-dialog').addEventListener('close',()=>{composers.clear($('#comment-form'));if(!$('#comment-dialog').open&&pending?.path)pending=null;scheduleSelectionTools();});
$('#comment-cancel').onclick=()=>{closeComment();view?.focus();};
$('#comment-body').addEventListener('keydown',event=>{if((event.ctrlKey||event.metaKey)&&event.key==='Enter'){event.preventDefault();$('#comment-form').requestSubmit();}});
$('#selection-tools').onmousedown=event=>event.preventDefault();
$('#selection-comment').onclick=guard(startComment);
$('#selection-thread').onclick=()=>showPassage([Number($('#selection-thread').dataset.thread)]);
$('#json-format').onclick=guard(()=>{if(!view||ext(appStore.state.displayedDocument)!=='json')return;const content=formatJSON(view.state.sliceDoc(),view.state.lineBreak);view.dispatch({changes:{from:0,to:view.state.doc.length,insert:content},annotations:isolateHistory.of('full'),userEvent:'input.format'});view.focus();});
$('#json-collapse').onclick=()=>collapseJSON(view);$('#json-expand').onclick=()=>{if(view)unfoldAll(view);};
$('#copy-filepath').onclick=guard(async()=>{const e=entry();if(!e||e.kind==='history')return;await navigator.clipboard.writeText(e.sourcePath||e.path);notify('File path copied');});
$('#go-to-top').onclick=()=>{
  passagePosition=null;renderedJump=null;
  if(renderedPreview){previewMessage('scroll-top');return;}
  if(view){view.scrollDOM.scrollTop=0;view.dispatch({effects:view.scrollSnapshot()});}
  for(const scroller of [$('#surface'),...$$('#surface .original-reading, #surface .jsonl-raw')])scroller.scrollTo({top:0,behavior:'instant'});
};
$('#download-file').onclick=guard(async()=>{
  syncState();const e=entry();if(!e||!['html','htm','jsonl'].includes(ext(e.path)))return;
  const type=ext(e.path)==='jsonl'?'application/x-ndjson;charset=utf-8':'text/html;charset=utf-8';
  const native=e.kind==='oversized';
  const url=native?(await api('download','POST',{path:e.path})).url:URL.createObjectURL(new Blob([e.content],{type}));
  const link=document.createElement('a');
  link.href=url;link.download=e.path.split('/').pop();document.body.append(link);link.click();link.remove();
  if(!native)setTimeout(()=>URL.revokeObjectURL(url),1000);
});
$('#review-copy').onclick=guard(async()=>{await navigator.clipboard.writeText(entry().content);notify('Draft copied');});
$('#review-retry').onclick=guard(()=>reviewSync(entry()).retry());
$('#review-compare').onclick=guard(async()=>{const e=entry();const latest=await api('reviews/'+e.review.id);$('#latest-review').textContent=latest.content;$('#merged-review').value=e.content;$('#review-merge-form')._draft=latest;$('#review-merge-dialog').showModal();});
$('#review-merge-form').onsubmit=event=>{
  event.preventDefault();const form=event.currentTarget;guard(async()=>{const e=entry(),latest=form._draft;
  if(latest.id!==e.review?.id)throw new Error('Open the reviewed file before finishing this comparison.');
  const content=$('#merged-review').value,operations=differenceOperations(latest.content,content);
  const saved=operations.length?await api('reviews/'+latest.id,'PATCH',{version:latest.version,operations,author:authorName,role:'human'}):latest;
  reviewSync(e).adopt(saved);e.state=null;
  view?.destroy();view=null;cleanup();cleanup=()=>{};mountDocument(e);$('#review-merge-dialog').close();await refreshThreads();updateToolbar();renderTabs();
})();};
$('#work-mode').onclick=guard(()=>setWorkMode(entry()?.workMode==='review'?'edit':'review'));
$('#approve-review').onclick=guard(requestReviewApproval);$('#review-approve-form').onsubmit=guard(approveReview);$('#review-approve-dialog').addEventListener('close',()=>{approvalTarget=null;});$('#review-history').onclick=guard(showReviewHistory);
$('#save').onclick=guard(saveActive);$('#annotate').onclick=guard(startComment);
$('#all-discussions').onclick=guard(async()=>{passageActivation++;cancelSidebarNavigation();if(contextVisit)await returnFromOriginal();clearSpotlight();});
function visibleThreadIds(){return $$('.thread').filter(t=>!t.hidden).map(t=>Number(t.dataset.thread));}
$('#collapse-threads').onclick=guard(async()=>{
  if(contextVisit)await returnFromOriginal();
  if(appStore.state.zen){
    zenCollapsed=true;
    for(const id of visibleThreadIds())zenExpandedThreads.delete(id);
  }else{
    for(const id of visibleThreadIds())collapsedThreads.add(id);
    rememberCollapsed();
  }
  filterThreads();
});
$('#expand-threads').onclick=()=>{
  if(appStore.state.zen){
    zenCollapsed=false;
    for(const id of visibleThreadIds())zenExpandedThreads.add(id);
  }else{
    for(const id of visibleThreadIds())collapsedThreads.delete(id);
    rememberCollapsed();
  }
  filterThreads();
};
$('#previous').onclick=guard(()=>navigate(-1));$('#next').onclick=guard(()=>navigate(1));$('#show-resolved').onchange=()=>{cancelSidebarNavigation();appStore.dispatch({type:'FILTERS_CHANGED',filters:{showResolved:$('#show-resolved').checked}});};
$('#only-unattached').onchange=()=>{cancelSidebarNavigation();appStore.dispatch({type:'FILTERS_CHANGED',filters:{onlyUnattached:$('#only-unattached').checked}});};
function setUnreadOnly(onlyUnread){
  cancelSidebarNavigation();
  appStore.dispatch({type:'FILTERS_CHANGED',filters:{onlyUnread}});
}
$('#only-unread').onchange=event=>setUnreadOnly(event.target.checked);
$('#thread-unread').onclick=()=>setUnreadOnly(!appStore.state.onlyUnread);
$('#thread-scope').checked=localStorage.getItem('looking-glass-thread-scope:'+root)==='all';
$('#thread-scope').onchange=guard(async()=>{cancelSidebarNavigation();appStore.dispatch({type:'FILTERS_CHANGED',filters:{scope:$('#thread-scope').checked?'all':'file'}});clearSpotlight();localStorage.setItem('looking-glass-thread-scope:'+root,threadScope());await refreshThreads(true);});
async function setMode(value){if(fileMutation)await fileMutation;const e=entry();if(!e||e.mode===value)return;await suspendHTMLPreview();syncState();e.mode=value;view?.destroy();view=null;cleanup();cleanup=()=>{};mountDocument(e);await e.ready;await refreshThreads();remember();}
$('#mode').onchange=guard(()=>setMode($('#mode').value));
$('#html-toggle').onclick=guard(()=>setMode(entry().mode==='rendered'?'source':'rendered'));
$('#theme').onclick=()=>{const value=document.documentElement.dataset.theme==='light'?'dark':'light';document.documentElement.dataset.theme=value;localStorage.setItem('looking-glass-theme',value);$('#theme').textContent=value==='dark'?'Light mode':'Dark mode';if(view)view.dispatch({effects:themeSlot.reconfigure(theme())});$$('.mermaid-diagram').forEach(host=>{const source=host.dataset.diagramSource;if(source)renderMermaid(host,source);});};
$('#font-smaller').onclick=()=>{if(ext(entry()?.path||'')==='pdf'){cleanup.zoom?.(-1);return;}fontStep=Math.max(-4,fontStep-1);localStorage.setItem('looking-glass-font-step',fontStep);applyFontSize();};
$('#font-larger').onclick=()=>{if(ext(entry()?.path||'')==='pdf'){cleanup.zoom?.(1);return;}fontStep=Math.min(12,fontStep+1);localStorage.setItem('looking-glass-font-step',fontStep);applyFontSize();};
applyFontSize();
function filterFiles(){const query=$('#file-filter').value.toLowerCase();$$('.file-entry').forEach(b=>b.hidden=!b.dataset.path.toLowerCase().includes(query));$$('.file-folder').reverse().forEach(folder=>{folder.hidden=!!query&&![...folder.querySelectorAll('.file-entry')].some(b=>!b.hidden);folder.open=query?!folder.hidden:expandedFolders.has(folder.dataset.directory);});}
const markerTree=mountMarkerTree({
  root,
  async read(etag,cached=false){
    const headers={'X-Looking-Glass-Token':token};
    if(etag)headers['If-None-Match']=etag;
    const response=await fetch(cached?'/api/marker-tree?cached=1':'/api/marker-tree',{headers});
    if(!response.ok&&response.status!==304)throw new Error('Could not refresh markers.');
    return {data:response.status===200?await response.json():null,etag:response.headers.get('ETag')};
  },
  open:guard(async(path,version,marker)=>{
    const opening=openFile(path),request=navigation.requestId;
    if((await opening).status!=='ready'||navigation.requestId!==request||entry()?.path!==path)return;
    const e=entry(),review=e.workMode==='review';
    if((review?e.review.base_version:e.version)!==version||e.conflict){
      markerTree.refresh(true);
      throw new Error('This marker and the open file are from different disk versions. Reload the file or refresh markers.');
    }
    if(!view)await setMode('source');
    if(navigation.requestId!==request||entry()!==e||!view)return;
    const disk=review?e.review.base:e.diskContent;
    const saved=(review?e.content!==disk:e.dirty)?Text.of(disk.split(/\r\n?|\n/)):null;
    const from=markerOffset(view.state.doc,marker,saved);
    if(from===null)throw new Error('This marker’s line changed in the current draft.');
    const effects=[EditorView.scrollIntoView(from,{y:'center'})];
    foldedRanges(view.state).between(from,from,(start,end)=>effects.push(unfoldEffect.of({from:start,to:end})));
    view.dispatch({selection:{anchor:from},effects});
    view.focus();
    notify(path+':'+marker.line);
  })
});
mountExplorerSplit($('#file-explorers'),'looking-glass-explorer-split:'+root);
$('#file-filter').oninput=filterFiles;
$('#refresh-files').onclick=()=>{window.htmx.trigger('#file-tree','refresh');markerTree.refresh(true);};
const fileResize=$('#file-resize');
let sidebarWidth=Number(localStorage.getItem('looking-glass-sidebar-width'))||$('.file-sidebar').getBoundingClientRect().width;
function sidebarLimits(){return {min:120,max:Math.max(120,Math.min(600,innerWidth-$('.discussion-sidebar').getBoundingClientRect().width-(innerWidth<=800?260:innerWidth<=1100?300:350)))};}
function sizeSidebar(){const {min,max}=sidebarLimits(),width=Math.max(min,Math.min(max,sidebarWidth));document.documentElement.style.setProperty('--file-sidebar-width',width+'px');fileResize.setAttribute('aria-valuemin',min);fileResize.setAttribute('aria-valuemax',Math.floor(max));fileResize.setAttribute('aria-valuenow',Math.round(width));}
function finishResize(){document.body.classList.remove('sidebar-resizing');localStorage.setItem('looking-glass-sidebar-width',String(sidebarWidth));}
fileResize.onpointerdown=event=>{if(event.button!==0)return;event.preventDefault();fileResize.setPointerCapture(event.pointerId);document.body.classList.add('sidebar-resizing');};
fileResize.onpointermove=event=>{if(!fileResize.hasPointerCapture(event.pointerId))return;const {min,max}=sidebarLimits();sidebarWidth=Math.max(min,Math.min(max,event.clientX-$('.workspace').getBoundingClientRect().left));sizeSidebar();};
fileResize.onpointerup=fileResize.onpointercancel=fileResize.onlostpointercapture=finishResize;
fileResize.onkeydown=event=>{const {min,max}=sidebarLimits();if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();sidebarWidth=event.key==='Home'?min:event.key==='End'?max:Math.max(min,Math.min(max,sidebarWidth+(event.key==='ArrowRight'?1:-1)*(event.shiftKey?50:10)));sizeSidebar();finishResize();};
fileResize.ondblclick=()=>{sidebarWidth=225;sizeSidebar();finishResize();};
window.addEventListener('resize',sizeSidebar);sizeSidebar();
const discussionResize=$('#discussion-resize');
let discussionWidth=Number(localStorage.getItem('looking-glass-discussion-width'))||$('.discussion-sidebar').getBoundingClientRect().width;
function discussionLimits(){return {min:220,max:Math.max(220,Math.min(700,innerWidth-$('.file-sidebar').getBoundingClientRect().width-(innerWidth<=800?260:innerWidth<=1100?300:350)))};}
function sizeDiscussions(){const {min,max}=discussionLimits(),width=Math.max(min,Math.min(max,discussionWidth));document.documentElement.style.setProperty('--discussion-width',width+'px');discussionResize.setAttribute('aria-valuemin',min);discussionResize.setAttribute('aria-valuemax',Math.floor(max));discussionResize.setAttribute('aria-valuenow',Math.round(width));view?.requestMeasure();}
function finishDiscussionResize(){document.body.classList.remove('discussion-resizing');localStorage.setItem('looking-glass-discussion-width',String(discussionWidth));}
discussionResize.onpointerdown=event=>{if(event.button!==0)return;event.preventDefault();discussionResize.setPointerCapture(event.pointerId);document.body.classList.add('discussion-resizing');};
discussionResize.onpointermove=event=>{if(!discussionResize.hasPointerCapture(event.pointerId))return;const {min,max}=discussionLimits();discussionWidth=Math.max(min,Math.min(max,$('.workspace').getBoundingClientRect().right-event.clientX));sizeDiscussions();};
discussionResize.onpointerup=discussionResize.onpointercancel=discussionResize.onlostpointercapture=finishDiscussionResize;
discussionResize.onkeydown=event=>{const {min,max}=discussionLimits();if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();discussionWidth=event.key==='Home'?min:event.key==='End'?max:Math.max(min,Math.min(max,discussionWidth+(event.key==='ArrowLeft'?1:-1)*(event.shiftKey?50:10)));sizeDiscussions();finishDiscussionResize();};
discussionResize.ondblclick=()=>{discussionWidth=310;sizeDiscussions();finishDiscussionResize();};
window.addEventListener('resize',sizeDiscussions);sizeDiscussions();
let explorerHidden=localStorage.getItem('looking-glass-explorer-hidden')==='true';
function setExplorerHidden(hidden,focus=false){
  explorerHidden=hidden;document.body.classList.toggle('explorer-hidden',hidden);
  const button=$('#explorer-toggle'),label=(hidden?'Show':'Hide')+' file explorer';
  button.setAttribute('aria-expanded',String(!hidden));button.setAttribute('aria-label',label);button.title=label;
  for(const child of $('#file-sidebar').children){
    if(child.classList.contains('file-sidebar-tools')){$('#history-open').hidden=hidden;$('#tasks-open').hidden=hidden;}
    else child.hidden=hidden;
  }
  localStorage.setItem('looking-glass-explorer-hidden',String(hidden));
  if(!hidden&&focus)markerTree.refresh();
  sizeSidebar();sizeDiscussions();view?.requestMeasure();
  if(focus)$('#explorer-toggle').focus({preventScroll:true});
}
$('#explorer-toggle').onclick=()=>setExplorerHidden(!explorerHidden,true);
setExplorerHidden(explorerHidden);
let discussionsHidden=localStorage.getItem('looking-glass-discussions-hidden')==='true';
function setDiscussionsHidden(hidden,focus=false){
  if(hidden)threadSearch.closePicker();
  if(hidden&&$('#author-popover').matches(':popover-open'))$('#author-popover').hidePopover();
  if(hidden&&contextVisit)guard(returnFromOriginal)();
  if(hidden){cancelSidebarNavigation();clearSpotlight();}
  discussionsHidden=hidden;document.body.classList.toggle('discussions-hidden',hidden);
  const button=$('#discussions-toggle'),label=(hidden?'Show':'Hide')+(document.body.classList.contains('tasks-view')?' task list':' discussions');
  button.setAttribute('aria-expanded',String(!hidden));button.setAttribute('aria-label',label);button.title=label;
  for(const child of $('#discussion-sidebar').children)if(child!==button&&child.id!=='passage-spotlight'&&child.id!=='thread-search-status')child.hidden=hidden;
  localStorage.setItem('looking-glass-discussions-hidden',String(hidden));
  sizeSidebar();sizeDiscussions();view?.requestMeasure();
  if(focus)button.focus({preventScroll:true});
}
$('#discussions-toggle').onclick=()=>setDiscussionsHidden(!discussionsHidden,true);
setDiscussionsHidden(discussionsHidden);
$('#expand-files').onclick=()=>{$$('.file-folder').forEach(folder=>expandedFolders.add(folder.dataset.directory));localStorage.setItem('looking-glass-folders:'+root,JSON.stringify([...expandedFolders]));filterFiles();};
$('#collapse-files').title='Collapse all folders (Alt+Q)';$('#collapse-files').setAttribute('aria-keyshortcuts','Alt+Q');
$('#collapse-files').onclick=()=>{expandedFolders.clear();localStorage.setItem('looking-glass-folders:'+root,'[]');$('#file-filter').value='';filterFiles();};

function navigateOutline(from){
  if(!view)return;view.dispatch({selection:{anchor:from},effects:EditorView.scrollIntoView(from,{y:'start',yMargin:16})});view.focus();
}
const contentsOpenKey='looking-glass-markdown-contents:'+root;
$('#markdown-contents').open=localStorage.getItem(contentsOpenKey)==='true';
contentsController=mountMarkdownContents($('#markdown-contents'),{
  navigate:navigateOutline,
  saveOpen:open=>localStorage.setItem(contentsOpenKey,String(open))
});
mountOutlineResize($('#markdown-contents'),{
  storageKey:'looking-glass-contents-width:'+root,widthProperty:'--contents-width',label:'Resize Markdown contents',changed:()=>view?.requestMeasure()
});
$('#code-outline').open=localStorage.getItem('looking-glass-python-outline:'+root)==='true';
outlineController=mountPythonOutline($('#code-outline'),{
  storageKey:'looking-glass-outline-folds:'+root,
  navigate:navigateOutline,
  saveOpen:open=>localStorage.setItem('looking-glass-python-outline:'+root,String(open))
});
mountOutlineResize($('#code-outline'),{storageKey:'looking-glass-outline-width:'+root,changed:()=>view?.requestMeasure()});
mountFileMentions({api,error:message=>notify(message,true)});
mountExplorer($('#file-tree'),{root,api,error:message=>notify(message,true),created:kind=>{if(kind==='file')view?.focus();},create:async options=>{
  if(contextVisit)throw new Error('Return from original context before creating files.');
  if(navigation.busy||saving||changingWorkMode||fileMutation)throw new Error('Wait for the current file operation to finish.');
  const result=await api('explorer/create','POST',options);
  const parts=result.path.split('/');if(!result.directory)parts.pop();
  parts.forEach((_,i)=>expandedFolders.add(parts.slice(0,i+1).join('/')));
  localStorage.setItem('looking-glass-folders:'+root,JSON.stringify([...expandedFolders]));
  $('#file-filter').value='';window.htmx.trigger('#file-tree','refresh');markerTree.refresh(true);
  if(!result.directory)await openFile(result.path);
  notify(result.directory?'Folder created':'File created');
},change:async(info,options)=>{
  if(contextVisit)throw new Error('Return from original context before moving files.');
  if(navigation.busy||saving||changingWorkMode||fileMutation)throw new Error('Wait for the current file operation to finish.');
  syncState();const affected=path=>path===info.path||path.startsWith(info.path+'/');
  if(options.delete&&[...tabs.values()].some(e=>affected(e.path)&&e.dirty))throw new Error('Save or close unsaved files before deleting them.');
  if([...tabs.values()].some(e=>affected(e.path)&&e.reviewSync?.status==='approving'))throw new Error('Wait for review approval to finish before moving files.');
  let finish;fileMutation=new Promise(resolve=>finish=resolve);
  let released=false;const release=()=>{if(released)return;released=true;fileMutation=null;finish();updateToolbar();};
  updateToolbar();
  try{
    for(const e of tabs.values())if(affected(e.path)&&e.workMode==='review')await flushReview(e);
    const result=await api('explorer','POST',{path:info.path,version:info.version,...options});
    const map=path=>affected(path)?result.deleted?null:result.destination+path.slice(info.path.length):path;
    syncState();
    const active=appStore.state.displayedDocument,changedActive=active&&affected(active),next=active&&map(active);
    if(changedActive){view?.destroy();view=null;cleanup();cleanup=()=>{};}
    for(const [path,e] of [...tabs])if(affected(path)){
      tabs.delete(path);if(result.deleted){disposeReport(e);e.reviewSync?.dispose();continue;}
      e.path=map(path);if(e.review)e.review.path=e.path;disposeReport(e);tabs.set(e.path,e);
    }
    fileHistory.remap(map);historyControls?.remember();outlineController?.remap(map);
    const folders=[...expandedFolders].map(map).filter(Boolean);expandedFolders.clear();folders.forEach(f=>expandedFolders.add(f));
    if(result.destination){const parts=result.destination.split('/').slice(0,-1);parts.forEach((_,i)=>expandedFolders.add(parts.slice(0,i+1).join('/')));}localStorage.setItem('looking-glass-folders:'+root,JSON.stringify([...expandedFolders]));
    if(changedActive){appStore.dispatch({type:'DOCUMENT_DISPLAYED',path:next});if(next){clearSurface();const session=tabs.get(next);await mountFileSurface(session);await session.ready;await refreshThreads();}else if(tabs.size){release();await openFile([...tabs.keys()].at(-1));}else{clearSurface();appStore.dispatch({type:'THREADS_RECEIVED',threads:[]});$('#threads').replaceChildren();lastThreadHTML='';lastThreadKey='';discussionView.reset();}}
    remember();renderTabs();updateToolbar();window.htmx.trigger('#file-tree','refresh');markerTree.refresh(true);if(changedActive&&next)view?.focus();notify(result.deleted?'Moved to workspace trash':'File location updated');
  }finally{release();}
}});
function renderQuickResults(keepPath=null){const query=$('#quick-query').value;quickMatches=quickFileMatches(quickPaths,query,[...fileHistory.snapshot.entries].reverse());quickIndex=keepPath&&quickMatches.some(item=>item.path===keepPath)?quickMatches.findIndex(item=>item.path===keepPath):Math.min(quickIndex,Math.max(0,quickMatches.length-1));$('#quick-results').replaceChildren(...quickMatches.map((item,index)=>{const button=document.createElement('button');button.textContent=item.path;button.id='quick-option-'+index;button.setAttribute('role','option');button.setAttribute('aria-selected',String(index===quickIndex));button.classList.toggle('selected',index===quickIndex);button.onclick=guard(async()=>{$('#quick-dialog').close();await openFile(item.path);if(!document.querySelector('dialog:modal'))view?.focus();});return button;}));if(!quickMatches.length)$('#quick-results').textContent='No matching files.';$('#quick-query').setAttribute('aria-activedescendant',quickMatches.length?'quick-option-'+quickIndex:'');$('#quick-results .selected')?.scrollIntoView({block:'nearest'});}
async function showQuickOpen(){const request=++quickRequest;closeComment();if(!$('#quick-dialog').open)$('#quick-dialog').showModal();$('#quick-query').value='';quickIndex=0;quickPaths=[...new Set([...fileHistory.snapshot.entries,...$$('.file-entry').map(b=>b.dataset.path),...tabs.keys()])];renderQuickResults();$('#quick-query').focus();const workspace=await api('workspace');if($('#quick-dialog').open&&request===quickRequest){const selected=quickMatches[quickIndex]?.path;quickPaths=[...new Set([...fileHistory.snapshot.entries,...workspace.files,...tabs.keys()])];renderQuickResults(selected);}}
$('#quick-query').oninput=()=>{quickIndex=0;renderQuickResults();};
$('#quick-query').onkeydown=event=>{if(['ArrowDown','ArrowUp'].includes(event.key)){event.preventDefault();quickIndex=(quickIndex+(event.key==='ArrowDown'?1:-1)+quickMatches.length)%Math.max(1,quickMatches.length);renderQuickResults();}if(event.key==='Enter'){event.preventDefault();$('#quick-results .selected')?.click();}};
$('#agent-open').onclick=guard(async()=>{const result=await api('agent-instructions');$('#agent-instructions').value=result.instructions;$('#agent-dialog').showModal();});
$('#agent-copy').onclick=guard(async()=>{await navigator.clipboard.writeText($('#agent-instructions').value);notify('Agent instructions copied');$('#agent-dialog').close();});
function placeAuthorPopover(){
  const popover=$('#author-popover');if(!popover.matches(':popover-open'))return;
  const button=$('#author-edit').getBoundingClientRect(),sidebar=$('#discussion-sidebar').getBoundingClientRect(),width=popover.getBoundingClientRect().width;
  popover.style.left=Math.max(12,Math.min(sidebar.right-width-12,innerWidth-width-12))+'px';
  popover.style.top=Math.max(12,Math.min(button.bottom+8,innerHeight-popover.getBoundingClientRect().height-12))+'px';
}
$('#author-popover').addEventListener('beforetoggle',event=>{if(event.newState==='open')$('#author').value=authorName;});
$('#author-edit').onclick=event=>{
  event.preventDefault();
  const popover=$('#author-popover');
  if(popover.matches(':popover-open')){popover.hidePopover();return;}
  // Position in the opening task: toggle is queued after native autofocus and
  // can otherwise expose the previous position when reopening after a resize.
  popover.showPopover();placeAuthorPopover();$('#author').focus({preventScroll:true});$('#author').select();
};
$('#author-form').onsubmit=event=>{
  event.preventDefault();authorName=$('#author').value.trim()||'User';
  localStorage.setItem(authorKey,authorName);$('#author-popover').hidePopover();$('#author-edit').focus({preventScroll:true});
};
window.addEventListener('resize',placeAuthorPopover);
$('#author-edit').disabled=false;
$('#reload-disk').onclick=guard(async()=>{
  const e=entry();if(!e)return;if(e.dirty&&!await confirmAction({title:'Reload from disk?',message:'Your unsaved edits will be discarded.',confirmLabel:'Discard edits',symbol:'restore',danger:true}))return;const disk=await api('file?'+new URLSearchParams({path:e.path}));disposeReport(e);e.content=disk.content;e.diskContent=disk.content;e.version=disk.version;e.dirty=false;e.conflict=null;e.state=null;view?.destroy();view=null;mountDocument(e);await refreshThreads();renderTabs();notify('Reloaded from disk');
});
$('#copy-draft').onclick=guard(async()=>{await navigator.clipboard.writeText(entry().content);notify('Draft copied');});
$('#merge-disk').onclick=guard(async()=>{const e=entry();const disk=await api('file?'+new URLSearchParams({path:e.path}));pending={mergePath:e.path,disk};$('#disk-text').textContent=disk.content;$('#merge-text').value=e.content;$('#merge-dialog').showModal();});
$('#accept-merge').onclick=guard(async()=>{const e=entry();if(pending?.mergePath!==e.path)throw new Error('Open the original file to finish merging.');e.version=pending.disk.version;e.diskContent=pending.disk.content;e.content=$('#merge-text').value;e.dirty=e.content!==e.diskContent;e.conflict=null;e.state=null;view?.destroy();view=null;mountDocument(e);$('#merge-dialog').close();pending=null;renderTabs();updateToolbar();notify('Merged draft ready. Save to write it to disk.');});
$('#tasks-open').onclick=guard(()=>openFile(TASKS));
$('#task-document-return').onclick=guard(()=>openFile(TASKS));
$('#history-open').onclick=guard(()=>openFile(HISTORY));
$('#git-open').onclick=guard(()=>gitDialog.open());
// Dialog errors stay inside the dialog, next to the path the user typed.
const dialogGuard=(error,fn)=>(...args)=>Promise.resolve().then(()=>{$(error).textContent='';return fn(...args);}).catch(e=>{$(error).textContent=e.message;});
$('#file-open').onclick=()=>{$('#file-error').textContent='';$('#file-dialog').showModal();$('#file-path').select();};
$('#file-form').onsubmit=event=>{event.preventDefault();dialogGuard('#file-error',async()=>{const {path}=await api('locate?'+new URLSearchParams({path:$('#file-path').value}));await openFile(path);$('#file-dialog').close();})();};
async function browse(path){
  const listing=await api('directories?'+new URLSearchParams({path}));$('#directory-path').value=listing.path;
  const entries=[...(listing.parent?[['..',listing.parent]]:[]),...listing.directories.map(name=>[name+'/',listing.path.replace(/\/$/,'')+'/'+name])];
  $('#directory-list').replaceChildren(...entries.map(([label,target])=>{const b=document.createElement('button');b.type='button';b.className='directory-entry'+(label.startsWith('.')&&label!=='..'?' hidden-dir':'');b.textContent=label;b.onclick=dialogGuard('#directory-error',()=>browse(target));return b;}));
  $('#directory-list').scrollTop=0;
}
$('#directory-open').onclick=dialogGuard('#directory-error',async()=>{$('#directory-dialog').showModal();await browse(root);});
$('#directory-form').onsubmit=event=>{event.preventDefault();dialogGuard('#directory-error',()=>browse($('#directory-path').value))();};
$('#directory-choose').onclick=dialogGuard('#directory-error',async()=>{
  if([...tabs.values()].some(e=>e.dirty))throw new Error('Save or close unsaved tabs before you switch directories.');
  await api('workspace','POST',{path:$('#directory-path').value});location.reload();
});
window.addEventListener('beforeunload',event=>{if([...tabs.values()].some(e=>e.dirty)||composers.hasPending()){event.preventDefault();event.returnValue='';}});
document.documentElement.dataset.theme=localStorage.getItem('looking-glass-theme')||'light';$('#theme').textContent=document.documentElement.dataset.theme==='dark'?'Light mode':'Dark mode';
// Restore tab metadata only; unsaved text is never silently persisted over disk.
let restored={tabs:[]};try{restored=JSON.parse(localStorage.getItem('looking-glass-tabs:'+root)||'{"tabs":[]}');if(Array.isArray(restored))restored={tabs:restored};}catch{}
restoreReady=(async()=>{
  const results=await Promise.allSettled((restored.tabs||[]).filter(item=>!item.path.startsWith(ORIGINAL)&&ext(item.path)!=='ipynb').map(async item=>{
    const file=await readTab(item.path),session=createDocumentSession(item.path,file,item.mode||'source');
    session.pinned=!!item.pinned;session.history=item.history;return session;
  }));
  for(const result of results)if(result.status==='fulfilled'&&!tabs.has(result.value.path))tabs.set(result.value.path,result.value);
})();
guard(async()=>{
  await restoreReady;
  if(!navigation.requestId&&tabs.size)await openFile(tabs.has(restored.active)?restored.active:[...tabs.keys()].at(-1));
  renderTabs();if(!appStore.state.displayedDocument&&!navigation.busy)await refreshThreads();
})();
setInterval(poll,2200);setInterval(()=>{if(!document.hidden)window.htmx.trigger('#file-tree','refresh');markerTree.refresh();},12000);


function applyZen(){
  document.documentElement.classList.toggle('zen-mode',appStore.state.zen);
  if(!appStore.state.zen)markerTree.refresh();
  $('#zen-toggle').setAttribute('aria-pressed',String(appStore.state.zen));
  filterThreads();sizeSidebar();sizeDiscussions();view?.requestMeasure();
}
function toggleZen(){zenExpandedThreads.clear();appStore.dispatch({type:'ZEN_CHANGED',value:!appStore.state.zen});zenCollapsed=false;localStorage.setItem('looking-glass-zen',String(appStore.state.zen));applyZen();}
$('#zen-toggle').onclick=toggleZen;
applyZen();
