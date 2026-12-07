const $ = (selector, root = document) => root.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const iconPaths = {
  dock:'<path d="M17 4h-5a8 8 0 1 0 0 16h6M20 11v9h-8"/>',
  overview:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  library:'<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 11h18"/>',
  search:'<circle cx="10.8" cy="10.8" r="7"/><path d="m16 16 4.6 4.6"/>',
  memory:'<path d="M9 3H6a3 3 0 0 0-3 3v3m12-6h3a3 3 0 0 1 3 3v3M3 15v3a3 3 0 0 0 3 3h3m12-6v3a3 3 0 0 1-3 3h-3"/><path d="M8 9h8M8 13h5M8 17h2"/>',
  connect:'<path d="m9 15 6-6m-8 3-2 2a4 4 0 0 0 6 6l3-3m-4-10 3-3a4 4 0 0 1 6 6l-2 2"/>',
  settings:'<path d="M4 6h9m4 0h3M4 12h3m4 0h9M4 18h9m4 0h3"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="15" cy="18" r="2"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  arrow:'<path d="M5 12h14m-5-5 5 5-5 5"/>',
  back:'<path d="M19 12H5m5-5-5 5 5 5"/>',
  chevron:'<path d="m9 5 7 7-7 7"/>',
  check:'<path d="m5 12 4 4L19 6"/>',
  file:'<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>',
  upload:'<path d="M12 16V3m-5 5 5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  download:'<path d="M12 3v13m-5-5 5 5 5-5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  refresh:'<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 7a7 7 0 0 1 12-1l2 3M4 15l2 3a7 7 0 0 0 12-1"/>',
  shield:'<path d="M12 3 3 7v6c0 5 9 8 9 8s9-3 9-8V7z"/><path d="m8 12 3 3 5-6"/>',
  lock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/>',
  globe:'<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c-5 5-5 13 0 18 5-5 5-13 0-18"/>',
  copy:'<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V4a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h4"/>',
  eye:'<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  close:'<path d="m6 6 12 12M6 18 18 6"/>',
  menu:'<path d="M4 6h16M4 12h16M4 18h16"/>',
  history:'<path d="M3 10a9 9 0 1 1 2 8M3 4v6h6M12 7v6l4 2"/>',
  edit:'<path d="m15 4 5 5M4 20l1-6L16 3a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3L10 19z"/>',
  trash:'<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
  info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v.1"/>',
  warning:'<path d="m12 3 10 18H2zM12 9v5m0 3v.1"/>',
  spark:'<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z"/>',
  terminal:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 8 4 4-4 4m6 0h4"/>',
  folder:'<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
};
const icon = (name, extra = '') => `<svg class="icon ${extra}" viewBox="0 0 24 24" aria-hidden="true">${iconPaths[name] || iconPaths.file}</svg>`;
const labels = {overview:'Overview',library:'Library',search:'Search',memory:'Memory',connections:'Connections',settings:'Settings',setup:'Add a context'};
const TEXT_EXTENSIONS = new Set(['md','markdown','canvas','txt','csv','tsv','svg','json','xml','yaml','yml','html','css']);
const BINARY_EXTENSIONS = new Set(['pdf','doc','docx','xls','xlsx','ppt','pptx','odt','ods','odp','rtf','zip','tar','gz','tgz','7z','rar','png','jpg','jpeg','gif','webp','bmp','ico','mp3','mp4','wav','m4a','ogg','webm','mov','mkv']);
const FILE_ACCEPT = [...TEXT_EXTENSIONS,...BINARY_EXTENSIONS].map(extension => '.'+extension).join(',');
const PROVIDERS = {
  none:{name:'Keyword search only',baseUrl:'',model:'',dimensions:0},
  ollama:{name:'Ollama · on this computer',baseUrl:'http://127.0.0.1:11434',model:'nomic-embed-text',dimensions:768},
  openai:{name:'OpenAI-compatible API',baseUrl:'https://api.openai.com/v1',model:'text-embedding-3-small',dimensions:1536},
  nvidia:{name:'NVIDIA API',baseUrl:'https://integrate.api.nvidia.com/v1',model:'nvidia/nemotron-3.5-embed-8b',dimensions:4096},
};
let rememberedContext = '';
try { rememberedContext = sessionStorage.getItem('contextdock-context') || ''; } catch {}
const state = {
  status:null, contexts:[], currentId:rememberedContext, settings:{embedding:{provider:'none'}},
  section:'overview', page:null, loading:true, error:null, request:0, files:[], fileQuery:'',
  editor:null, history:null, rename:false, searchQuery:'', searchResults:null, semantic:false,
  memoryTab:'review', memoryQuery:'', memoryForm:false, connections:null, clientId:'', secrets:null,
  tools:[], mobileOpen:false, toastTimer:null, editorRequest:0, focusSearch:false, focusAfterLoad:false,
};
const current = () => state.contexts.find(context => context.id === state.currentId);
const num = value => typeof value === 'number' && Number.isFinite(value) ? new Intl.NumberFormat().format(value) : '—';
const list = (data, keys) => { for (const key of keys) if (Array.isArray(data?.[key])) return data[key]; return Array.isArray(data) ? data : []; };
const readable = value => value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value, null, 2);
const dateText = value => { if (!value) return 'Not recorded'; const date = new Date(value); return Number.isNaN(date.getTime()) ? String(value) : new Intl.DateTimeFormat(undefined,{dateStyle:'medium'}).format(date); };
const dateTime = value => { if (!value) return 'Not recorded'; const date = new Date(value); return Number.isNaN(date.getTime()) ? String(value) : new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(date); };
const basename = path => String(path || '').split(/[\\/]/).filter(Boolean).pop() || 'Untitled';
const bytesText = bytes => { if (typeof bytes !== 'number') return ''; if (bytes < 1024) return `${bytes} B`; if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`; return `${(bytes / 1048576).toFixed(1)} MB`; };

async function api(path, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeout || 45000);
  try {
    const response = await fetch(path,{method:options.method || 'GET',credentials:'same-origin',cache:'no-store',signal:controller.signal,headers:options.body === undefined ? {'Accept':'application/json'} : {'Accept':'application/json','Content-Type':'application/json'},...(options.body === undefined ? {} : {body:JSON.stringify(options.body)})});
    let data;
    try { data = await response.json(); } catch { throw new Error(`The server returned an unreadable response (${response.status}). Refresh this page after checking that ContextDock is running.`); }
    if (!response.ok || data.ok === false) {
      const error = new Error(data.message || (typeof data.error === 'string' ? data.error : data.error?.message) || `The request did not finish (${response.status}).`);
      error.status = response.status;
      error.code = data.error;
      throw error;
    }
    return data;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('This request took too long. ContextDock may still be finishing it. Refresh the current view before trying the action again.');
    if (error instanceof TypeError) throw new Error('Cannot reach your local ContextDock server. Make sure it is running, then try again.');
    throw error;
  } finally { clearTimeout(timer); }
}
const tool = (name,args = {},contextId = state.currentId) => {
  if (!contextId) return Promise.reject(new Error('Add or select a context first.'));
  return api(`/api/contexts/${encodeURIComponent(contextId)}/tools/${encodeURIComponent(name)}`,{method:'POST',body:args});
};
function notify(message,error = false) {
  const region = $('#toast-region');
  clearTimeout(state.toastTimer);
  region.textContent = message;
  region.className = `toast-region visible${error ? ' error' : ''}`;
  state.toastTimer = setTimeout(() => region.classList.remove('visible'),error ? 7000 : 4200);
}
function formError(form,error) {
  const target = $('.inline-error',form);
  if (target) { target.textContent = error?.message || String(error); target.setAttribute('tabindex','-1'); target.focus(); }
  else notify(error?.message || String(error),true);
}
async function busy(button,task,label = 'Working…') {
  if (!button || button.disabled) return;
  const old = button.innerHTML;
  button.disabled = true;
  button.setAttribute('aria-busy','true');
  button.innerHTML = `<span class="loader" aria-hidden="true"></span>${esc(label)}`;
  try { return await task(); } finally { button.disabled = false; button.removeAttribute('aria-busy'); button.innerHTML = old; }
}
function rememberContext() { try { sessionStorage.setItem('contextdock-context',state.currentId || ''); } catch {} }
function navigate(section) {
  if (!labels[section]) section = 'overview';
  closeMobile(); state.focusAfterLoad = true;
  if (state.section !== section) state.secrets = null;
  if (location.hash.slice(1) === section) loadPage(); else location.hash = section;
}
function closeMobile() {
  state.mobileOpen = false;
  $('#sidebar')?.classList.remove('open');
  if ($('#sidebar')) $('#sidebar').inert = window.matchMedia('(max-width:740px)').matches;
  $('#mobile-overlay')?.classList.remove('visible');
  $('#mobile-menu')?.setAttribute('aria-expanded','false');
}
function renderShell() {
  const context = current();
  const nav = (section,name,ico) => `<button class="nav-item${state.section === section ? ' active' : ''}" data-nav="${section}"${state.section === section ? ' aria-current="page"' : ''}>${icon(ico)}<span>${name}</span></button>`;
  $('#sidebar').innerHTML = `<a class="brand" href="#overview" data-nav="overview"><span class="brand-mark">${icon('dock')}</span>ContextDock</a>
    <div class="context-switcher"><label for="context-select">YOUR CONTEXT</label><select id="context-select" aria-label="Active context" ${state.contexts.length ? '' : 'disabled'}>${state.contexts.length ? state.contexts.map(context => `<option value="${esc(context.id)}" ${context.id === state.currentId ? 'selected' : ''}>${esc(context.name)}</option>`).join('') : '<option>No context yet</option>'}</select><button class="link-button" data-nav="setup">${icon('plus','icon-sm')}Add a context</button></div>
    <nav class="nav-list" aria-label="Main navigation">${nav('overview','Overview','overview')}${nav('library','Library','library')}${nav('search','Search','search')}${nav('memory','Memory','memory')}<div class="nav-divider" role="separator"></div>${nav('connections','Connections','connect')}${nav('settings','Settings','settings')}</nav>
    <div class="sidebar-bottom"><div class="local-state"><span class="state-dot" aria-hidden="true"></span>Local workspace</div><p class="sidebar-footnote">Your files. Your choice of AI.<br>${state.status?.version ? `ContextDock ${esc(state.status.version)}` : 'ContextDock'}</p></div>`;
  $('#sidebar').classList.toggle('open',state.mobileOpen);
  $('#sidebar').inert = window.matchMedia('(max-width:740px)').matches && !state.mobileOpen;
  $('#topbar').innerHTML = `<button id="mobile-menu" class="btn btn-quiet btn-icon mobile-menu" data-action="menu" aria-label="Open navigation" aria-expanded="${state.mobileOpen}" aria-controls="sidebar">${icon('menu')}</button><div class="breadcrumb"><span>Workspace</span><span class="separator" aria-hidden="true">/</span><span title="${esc(context?.name || 'Welcome')}">${esc(context?.name || 'Welcome')}</span></div><div class="top-actions"><button class="top-search" data-action="quick-search" aria-label="Search this context">${icon('search')}<span>Search your context</span><kbd class="keycap">/</kbd></button><span class="local-badge">${icon('lock','icon-sm')}<span>On this computer</span></span></div>`;
  if (!$('#mobile-overlay')) {
    const overlay = document.createElement('div');
    overlay.id = 'mobile-overlay'; overlay.className = 'mobile-overlay'; overlay.addEventListener('click',closeMobile); $('#app').append(overlay);
  }
  document.title = `${labels[state.section] || 'Workspace'} · ContextDock`;
}
function heading(title,description,actions = '') {
  return `<div class="page-heading"><div><h1>${esc(title)}</h1>${description ? `<p>${esc(description)}</p>` : ''}</div>${actions ? `<div class="actions">${actions}</div>` : ''}</div>`;
}
function blank(title,description,action = '',ico = 'library') {
  return `<div class="empty-state"><div class="empty-icon">${icon(ico,'icon-lg')}</div><h2>${esc(title)}</h2><p>${esc(description)}</p>${action}</div>`;
}
function button(label,action,ico = '',kind = '') {
  return `<button class="btn ${kind}" data-action="${action}">${ico ? icon(ico) : ''}<span>${esc(label)}</span></button>`;
}
function noContext() {
  return heading(labels[state.section] || 'Workspace','Choose what your AI tools should remember.') + `<section class="panel">${blank('Start with a context','A context is a folder of notes and files, plus the memory you choose to keep. Create one for work, a project, or anything you want.',`<button class="btn btn-primary" data-nav="setup">${icon('plus')}Create a context</button>`,'folder')}</section>`;
}
function renderError(error) {
  return `<div class="error-panel" role="alert">${icon('warning')}<div><h2>This view could not be loaded</h2><p>${esc(error.message || error)}</p><div class="error-actions">${button('Try again','retry','refresh','btn-primary')}<button class="btn" data-nav="settings">Open settings</button></div></div></div>`;
}
function renderLoading() {
  return '<div class="loading-shell" aria-busy="true" aria-label="Loading your context"><span class="skeleton skeleton-title"></span><span class="skeleton skeleton-copy"></span><div class="skeleton-panel"></div><span class="screen-reader-only">Loading your context…</span></div>';
}
function renderPage() {
  renderShell();
  const main = $('#main-content');
  if (state.loading) { main.innerHTML = renderLoading(); return; }
  if (state.error) { main.innerHTML = renderError(state.error); return; }
  if (state.section === 'setup' || (!state.contexts.length && state.section === 'overview')) { main.innerHTML = renderSetup(); return; }
  if (!current() && !['settings','connections'].includes(state.section)) { main.innerHTML = noContext(); return; }
  const renderers = {overview:renderOverview,library:renderLibrary,search:renderSearch,memory:renderMemory,connections:renderConnections,settings:renderSettings};
  main.innerHTML = (renderers[state.section] || renderOverview)();
}
async function refreshStatus() {
  const data = await api('/api/status');
  state.status = data; state.contexts = list(data,['contexts']); state.settings = data.settings || {embedding:{provider:'none'}};
  if (!state.contexts.some(context => context.id === state.currentId)) state.currentId = state.contexts[0]?.id || '';
  rememberContext();
}
async function loadPage() {
  const request = ++state.request;
  state.section = labels[location.hash.slice(1)] ? location.hash.slice(1) : 'overview';
  state.loading = true; state.error = null; state.page = null;
  renderPage();
  try {
    if (!state.status) await refreshStatus();
    const contextId = state.currentId;
    let page = {};
    if (state.section === 'setup' || (!state.contexts.length && state.section === 'overview')) page = {};
    else if (state.section === 'settings') {
      await refreshStatus();
      if (contextId) page.status = await api(`/api/contexts/${encodeURIComponent(contextId)}/status`);
    } else if (state.section === 'connections') {
      page.connections = await api(`/api/connections${contextId ? `?contextId=${encodeURIComponent(contextId)}` : ''}`);
    } else if (contextId && state.section === 'overview') {
      const [status,documents] = await Promise.all([api(`/api/contexts/${encodeURIComponent(contextId)}/status`),tool('vault_list',{limit:6},contextId)]);
      page = {status,documents:list(documents,['documents','notes','results'])};
    } else if (contextId && state.section === 'library') {
      const data = await tool('vault_list',{limit:200},contextId);
      page.documents = list(data,['documents','notes','results']);
    } else if (contextId && state.section === 'memory') {
      const [inbox,facts] = await Promise.all([tool('memory_review_inbox',{limit:100},contextId),tool('memory_recall',{limit:100,...(state.memoryQuery ? {query:state.memoryQuery} : {})},contextId)]);
      page.candidates = list(inbox,['candidates','items','results']); page.facts = list(facts,['facts','results','items']);
    }
    if (request !== state.request) return;
    state.page = page;
    if (page.documents && state.section === 'library') { state.files = page.documents; state.fileQuery = ''; }
    if (page.connections) { state.connections = page.connections; if (!page.connections.clients?.some(client => client.id === state.clientId)) state.clientId = page.connections.clients?.[0]?.id || ''; }
    state.loading = false; renderPage();
    if(state.focusSearch && state.section==='search'){$('#knowledge-query')?.focus();state.focusSearch=false;state.focusAfterLoad=false;}else if(state.focusAfterLoad){$('#main-content')?.focus();state.focusAfterLoad=false;}
  } catch (error) { if (request === state.request) { state.loading = false; state.error = error; renderPage(); } }
}
function renderSetup() {
  const first = !state.contexts.length;
  return `${!first ? heading('Add a context','Keep separate projects, work, and personal knowledge in their own spaces.') : ''}<section class="intro-panel"><div class="intro-copy"><h1>${first ? 'Give your AI a place to remember.' : 'A fresh space for what matters.'}</h1><p>Keep your notes, decisions, and reference files together. Use the same context across your AI tools, without moving everything to a new account.</p><ol class="intro-steps"><li class="intro-step"><span class="step-number">1</span><div><h3>Choose your context</h3><p>Start with an empty folder, or connect notes you already have.</p></div></li><li class="intro-step"><span class="step-number">2</span><div><h3>Make it useful</h3><p>Add project notes, preferences, and the details you repeat.</p></div></li><li class="intro-step"><span class="step-number">3</span><div><h3>Connect your AI</h3><p>Copy a connection into a supported MCP client. Your context stays here.</p></div></li></ol></div><form id="setup-form" class="setup-form form-stack"><h2>${first ? 'Create your first context' : 'Create a context'}</h2><div class="field"><label for="context-name">Context name</label><input id="context-name" name="name" maxlength="100" required placeholder="e.g. My workspace" autocomplete="off"><span class="field-hint">Pick a name you will recognize in your AI tools.</span></div><div class="field"><label for="context-description">What is this context for? <span class="required">Optional</span></label><textarea id="context-description" name="description" rows="2" maxlength="1000" placeholder="Projects, preferences, notes, or anything you want to keep together."></textarea></div><fieldset class="form-reset"><legend class="form-legend">Where should your files live?</legend><div class="choice-row"><label class="choice"><input type="radio" name="folderMode" value="new" checked><span>Start fresh<small>We create the folder.</small></span></label><label class="choice"><input type="radio" name="folderMode" value="existing"><span>Use my folder<small>Connect existing notes.</small></span></label></div></fieldset><div class="field hidden" id="folder-path-field"><label for="context-path">Folder on this computer</label><input id="context-path" name="path" placeholder="/path/to/your/notes" autocomplete="off" spellcheck="false"><span class="field-hint">Use an existing folder or Obsidian vault. ContextDock will read and index files there; edits you make here are saved in that folder.</span></div><div class="inline-error" role="alert"></div><button class="btn btn-primary" type="submit">Create context ${icon('arrow')}</button><p class="field-hint">Keyword search works immediately. You can add an embedding model later.</p></form></section><div class="setup-below"><div>${icon('shield')}<p>Your context files stay in your chosen folder. You control what is shared with connected clients.</p></div><div>${icon('connect')}<p>Each person runs their own workspace and uses their own Tailscale connection.</p></div></div>`;
}
function normalizedStatus() {
  const raw = state.page?.status || {};
  const vault = raw.vault?.status || raw.vault || {};
  const memory = raw.memory?.status || raw.memory || {};
  return {raw,vault,memory};
}
function renderOverview() {
  const context = current(); const {vault,memory} = normalizedStatus();
  const documents = state.page?.documents || [];
  const count = typeof vault.documents === 'number' ? vault.documents : context.documents;
  const embeddings = state.settings.embedding || {};
  const enabled = embeddings.provider && embeddings.provider !== 'none';
  const checklist = [
    {done:typeof count === 'number' && count > 0,title:'Add the things worth remembering',description:'Notes, project details, and files you refer to often.',nav:'library',label:'Open library'},
    {done:false,title:'Find a useful piece of context',description:'Search your notes and inspect the original source.',nav:'search',label:'Try search'},
    {done:false,title:'Bring it into your AI tools',description:'Use a local connection or your own Tailscale address.',nav:'connections',label:'Connect'},
  ];
  return heading(context.name,context.description || 'One context you can carry from one AI conversation to the next.',button('Add a note','new-note','plus','btn-primary')) +
    `<div class="welcome-band"><div><h2>Your context has a home.</h2><p>Keep the original files here. Give connected AI tools the right context when you need it.</p></div><button class="btn" data-nav="connections">Connect an AI tool ${icon('arrow')}</button></div>
    <dl class="summary-line"><div class="summary-item"><dt>Source files</dt><dd>${num(count)}</dd></div><div class="summary-item"><dt>Searchable chunks</dt><dd>${num(memory.chunks?.total)}</dd></div><div class="summary-item"><dt>Embeddings ready</dt><dd>${enabled ? num(memory.chunks?.ready) : '—'}</dd></div><div class="summary-item"><dt>Search mode</dt><dd class="text">${enabled ? 'Keyword + semantic' : 'Keyword search'}</dd></div></dl>
    <div class="two-columns"><div class="stack-lg"><section class="panel"><div class="panel-head"><div><h2>Your next steps</h2><p>A small setup that stays useful.</p></div></div><div class="checklist">${checklist.map(item => `<div class="check-row ${item.done ? 'complete' : ''}"><span class="check-icon">${icon(item.done ? 'check' : item.nav === 'library' ? 'plus' : item.nav === 'search' ? 'search' : 'connect','icon-sm')}</span><div class="check-body"><h3>${esc(item.title)}</h3><p>${esc(item.description)}</p></div><button class="btn btn-small btn-quiet" data-nav="${item.nav}" aria-label="${esc(item.label)}"><span>${esc(item.label)}</span>${icon('arrow','icon-sm')}</button></div>`).join('')}</div></section><section class="panel"><div class="panel-head"><div><h2>From your library</h2><p>The source behind your context.</p></div><button class="link-button" data-nav="library">View all</button></div>${documents.length ? renderSourceRows(documents) : blank('Your first note starts here','Add a little background, a project brief, or a decision you do not want to repeat.',button('Write a note','new-note','plus'),'file')}</section></div><aside class="stack-lg"><section class="panel"><div class="panel-head"><h2>This context</h2>${icon('folder')}</div><div class="panel-body"><dl class="context-info"><div><dt>Location</dt><dd class="mono context-path">${esc(context.path || 'Managed local folder')}</dd></div><div><dt>Embedding model</dt><dd>${enabled ? esc(embeddings.model || 'Configured') : 'Not enabled'}<p class="secondary small-gap">${enabled ? 'Semantic search adds meaning-based matches.' : 'You can search by keyword without a model or API key.'}</p></dd></div><div><dt>Created</dt><dd>${esc(dateText(context.createdAt))}</dd></div></dl><hr class="quiet-rule"><button class="link-button" data-nav="settings">Manage this context ${icon('arrow','icon-sm')}</button></div></section><div class="inline-note">${icon('info')}<p>Connected AI tools use the context you explicitly share. ContextDock does not read your conversations in other apps automatically.</p></div></aside></div>`;
}
function renderSourceRows(documents) {
  return documents.map((file,index) => `<div class="source-row"><span class="source-symbol">${icon('file')}</span><button class="source-title" data-action="open-file" data-path="${esc(file.path || file.sourcePath || '')}"><strong dir="auto">${esc(basename(file.path || file.sourcePath))}</strong><span class="secondary" dir="auto">${esc(file.path || file.sourcePath || '')}</span></button><div class="source-meta"><span class="tag tag-neutral">${esc((file.path || '').split('.').pop()?.toUpperCase().slice(0,12) || 'FILE')}</span><time>${esc(dateText(file.updated_at || file.updatedAt))}</time></div>${icon('chevron','icon-sm')}</div>`).join('');
}
function renderLibrary() {
  if (state.editor) return renderEditor();
  const files = state.files || [];
  return heading('Your library','The original notes and files your AI tools can use as context.',button('Upload file','choose-upload','upload')+button('New note','new-note','plus','btn-primary')) +
    `<section class="panel"><form id="file-search-form" class="toolbar"><div class="search-field">${icon('search')}<label class="screen-reader-only" for="file-query">Search files and contents</label><input id="file-query" name="query" type="search" maxlength="120" placeholder="Search files and contents…" value="${esc(state.fileQuery)}"></div><button class="btn btn-small" type="submit">Search</button>${state.fileQuery ? '<button class="btn btn-small btn-quiet" type="button" data-action="clear-files">Clear</button>' : ''}<span class="toolbar-count">${num(files.length)} ${files.length === 1 ? 'file' : 'files'}</span></form><div id="source-list">${files.length ? renderSourceRows(files) : blank(state.fileQuery ? 'No files found' : 'Make this context yours',state.fileQuery ? 'Try another word, a shorter phrase, or a file name.' : 'Create a note or upload a file. Each source keeps its own version so you can trace where an answer came from.',state.fileQuery ? button('Show all files','clear-files','refresh') : button('Write your first note','new-note','plus'),'file')}</div><div class="panel-foot"><span class="secondary">${files.length >= 200 ? 'Showing up to 200 files. Search to narrow the list.' : 'Files stay in your selected context folder.'}</span><span class="file-drop-hint">${icon('upload','icon-sm')}Text up to 2 MB · attachments up to 16 MB</span></div></section><input class="file-input" type="file" id="file-upload" accept="${FILE_ACCEPT}" aria-label="Choose a file to upload">`;
}
function renderEditor() {
  const editor = state.editor; const doc = editor.document || {}; const fresh = editor.mode === 'new';
  const binary = doc.encoding === 'base64';
  const title = fresh ? 'Write a note' : basename(doc.path);
  return heading(title,fresh ? 'Give your future conversations a useful starting point.' : doc.path,button('Back to library','close-editor','back')) +
    `<section class="panel"><div class="editor-header"><div class="row">${icon('file')}<h2>${fresh ? 'New Markdown note' : esc(doc.path)}</h2></div>${fresh ? '<span class="tag">New file</span>' : `<div class="editor-actions"><span class="tag tag-neutral">Version ${esc(doc.version)}</span>${button('History','file-history','history','btn-small btn-quiet')}${button('Rename','toggle-rename','edit','btn-small btn-quiet')}${button('Delete','delete-file','trash','btn-small btn-quiet')}</div>`}</div>
    ${state.rename && !fresh ? `<form id="rename-form" class="rename-form"><div class="field"><label for="rename-path">New path</label><input id="rename-path" name="path" maxlength="320" required value="${esc(doc.path)}" spellcheck="false"></div><button class="btn btn-primary" type="submit">Rename file</button><button class="btn" type="button" data-action="toggle-rename">Cancel</button><div class="inline-error span-all" role="alert"></div></form>` : ''}
    ${binary ? `<div class="binary-info">${icon('file','icon-lg')}<h2>This file is an attachment</h2><p>Download it to view it in an app that supports this format. Its original content is preserved.</p>${button('Download file','download-file','download','btn-primary')}</div>` : `<form id="note-form" class="editor-form">${fresh ? `<div class="field"><label for="note-path">File path</label><input id="note-path" name="path" maxlength="320" ${editor.saving ? 'readonly' : ''} required placeholder="Notes/My first note.md" autocomplete="off" spellcheck="false" value="${esc(doc.path || '')}"><span class="field-hint">Use a .md file for Markdown. Folders are created when you save.</span></div>` : ''}<div class="field"><label for="note-content">Content</label><textarea class="editor-text" id="note-content" name="content" ${editor.saving ? 'readonly' : ''} dir="auto" spellcheck="true" placeholder="What should your AI know? Add background, useful details, or a decision you want to keep.">${esc(doc.content || '')}</textarea></div><div class="inline-error" role="alert"></div><div class="editor-footer"><span class="note-status">${fresh ? 'Will be saved to your local context folder.' : `Last updated ${esc(dateTime(doc.updated_at || doc.updatedAt))} · Saving checks version ${esc(doc.version)}.`}</span><button class="btn btn-primary" type="submit" ${editor.saving ? 'disabled' : ''}>${icon('check')}${editor.saving ? 'Saving…' : 'Save note'}</button></div></form>`}
    ${state.history ? `<section aria-label="File version history"><div class="panel-head"><h2>Version history</h2><button class="btn btn-small btn-quiet" data-action="hide-history">Close</button></div>${state.history.length ? `<ul class="history-list">${state.history.map(revision => `<li><strong>Version ${esc(revision.version)}</strong><span>${esc(dateTime(revision.updated_at || revision.updatedAt || revision.created_at || revision.createdAt))}${revision.updated_by ? ` · ${esc(revision.updated_by)}` : ''}</span></li>`).join('')}</ul>` : '<div class="panel-body secondary">No earlier versions are available.</div>'}</section>` : ''}</section>`;
}
function resultPath(result) {
  if (result.path || result.sourcePath) return result.path || result.sourcePath;
  return typeof result.sourceRef === 'string' ? result.sourceRef.replace(/#L\d+(?:-L?\d+)?$/,'') : '';
}
function renderSearch() {
  const enabled = state.settings.embedding?.provider && state.settings.embedding.provider !== 'none';
  const results = state.searchResults;
  return heading('Find the context you need','Search your source files, then follow the citation back to the original.') +
    `<form id="search-form" class="search-form"><div class="input-wrap">${icon('search')}<label class="screen-reader-only" for="knowledge-query">Search this context</label><input id="knowledge-query" name="query" type="search" required minlength="1" maxlength="500" placeholder="What are you looking for?" value="${esc(state.searchQuery)}" autocomplete="off"></div><button class="btn btn-primary" type="submit">Search ${icon('arrow','icon-sm')}</button></form><div class="search-options"><label class="checkbox-label"><input id="semantic-search" type="checkbox" ${state.semantic && enabled ? 'checked' : ''} ${enabled ? '' : 'disabled'}>Include semantic matches</label><span class="secondary">${enabled ? `Using ${esc(state.settings.embedding.model || 'your embedding model')}.` : '<button class="link-button" data-nav="settings">Add an embedding model</button> to search by meaning.'}</span></div><div id="search-results">${results === null ? blank('Your sources, within reach','Search for a name, a phrase, or a question. Results include their source and version so you can check the context.','','search') : renderSearchResults(results)}</div>`;
}
function renderSearchResults(data) {
  const results = list(data,['results','matches']);
  const semantic = data.semanticUsed === true;
  if (!results.length) return `${data.semanticWarning ? `<div class="inline-note warning">${icon('warning')}<p>${esc(data.semanticWarning)}</p></div>` : ''}${blank('No matches yet','Try a shorter query or a word that appears in your notes. If you just added files, rebuild the index in Settings.','<button class="btn" data-nav="library">Open library</button>','search')}`;
  return `<div class="search-results-label"><span>${num(results.length)} ${results.length === 1 ? 'result' : 'results'} for “${esc(state.searchQuery)}”</span><span>${semantic ? 'Keyword + semantic' : 'Keyword matches'}</span></div>${results.map((result,index) => {
    const path = resultPath(result);
    const source = result.sourceRef || `${path}${result.lineStart ? `#L${result.lineStart}${result.lineEnd ? `-L${result.lineEnd}` : ''}` : ''}`;
    const excerpt = result.snippet || result.excerpt || result.content || '';
    return `<article class="search-result"><div class="search-result-head"><div><h2 dir="auto">${esc(basename(path) || 'Source excerpt')}</h2><div class="result-metadata"><span class="secondary wrap" dir="auto">${esc(path)}</span>${result.sourceVersion != null ? `<span class="tag tag-neutral">v${esc(result.sourceVersion)}</span>` : ''}</div></div>${icon('file')}</div><p class="excerpt" dir="auto">${esc(excerpt)}</p><div class="search-result-foot"><span class="citation">${esc(source)}</span>${path ? `<button class="link-button" data-action="open-file" data-path="${esc(path)}">Open source</button>` : ''}</div></article>`;
  }).join('')}${data.semanticWarning ? `<div class="inline-note warning">${icon('warning')}<p>${esc(data.semanticWarning)}</p></div>` : ''}`;
}
function memoryValue(item) {
  if (item.value !== undefined) return readable(item.value);
  if (item.value_json !== undefined) { try { return readable(JSON.parse(item.value_json)); } catch { return String(item.value_json); } }
  return '';
}
function renderMemory() {
  const candidates = state.page?.candidates || [];
  const facts = state.page?.facts || [];
  const active = state.memoryTab === 'review' ? candidates : facts;
  return heading('Memory, with a paper trail','Review what should be remembered. Keep decisions connected to the evidence behind them.',button('Add a memory','toggle-memory-form','plus','btn-primary')) +
    `${state.memoryForm ? renderMemoryForm() : ''}<div class="memory-tabs" role="tablist" aria-label="Memory views"><button id="memory-review-tab" role="tab" aria-selected="${state.memoryTab === 'review'}" aria-controls="memory-panel" class="tab-button ${state.memoryTab === 'review' ? 'active' : ''}" data-memory-tab="review">Needs review <span class="tag tag-neutral">${num(candidates.length)}</span></button><button id="memory-facts-tab" role="tab" aria-selected="${state.memoryTab === 'facts'}" aria-controls="memory-panel" class="tab-button ${state.memoryTab === 'facts' ? 'active' : ''}" data-memory-tab="facts">Remembered <span class="tag tag-neutral">${num(facts.length)}</span></button></div>${state.memoryTab === 'facts' ? `<form id="memory-search-form" class="memory-toolbar"><div class="search-field">${icon('search')}<label for="memory-query" class="screen-reader-only">Search remembered facts</label><input id="memory-query" type="search" name="query" maxlength="160" value="${esc(state.memoryQuery)}" placeholder="Find a remembered detail…"></div><button class="btn btn-small" type="submit">Search</button></form>` : ''}<section id="memory-panel" class="panel" role="tabpanel" aria-labelledby="memory-${state.memoryTab === 'review' ? 'review' : 'facts'}-tab">${active.length ? active.map(item => renderMemoryItem(item,state.memoryTab === 'review')).join('') : blank(state.memoryTab === 'review' ? 'Nothing waiting for review' : 'Your remembered details will appear here',state.memoryTab === 'review' ? 'When an AI tool proposes a memory, you can inspect its source and decide whether to keep it.' : 'Add a preference or project decision, review it, and it becomes part of this context.',button('Add a memory','toggle-memory-form','plus'),'memory')}</section><p class="secondary section-gap">${state.memoryTab === 'review' ? 'Proposals are not treated as remembered facts until they are approved.' : 'Remembered facts are scoped to this context. Source files and memories are separate.'}</p>`;
}
function renderMemoryForm() {
  return `<section class="panel memory-form-panel"><div class="panel-head"><div><h2>Propose a memory</h2><p>Save one clear preference or decision with a source you can check.</p></div><button class="btn btn-small btn-quiet" data-action="toggle-memory-form" aria-label="Close memory form">${icon('close')}</button></div><form id="memory-form" class="panel-body form-grid"><div class="field"><label for="memory-subject">Who or what is it about?</label><input id="memory-subject" name="subject" maxlength="256" required placeholder="e.g. Website project"></div><div class="field"><label for="memory-predicate">What kind of detail?</label><input id="memory-predicate" name="predicate" maxlength="120" required placeholder="e.g. preferred language"></div><div class="field span-all"><label for="memory-value">The detail to remember</label><textarea id="memory-value" name="value" required maxlength="3998" rows="3" placeholder="Write the preference or decision clearly."></textarea></div><div class="field span-all"><label for="memory-source">Source or evidence</label><input id="memory-source" name="sourceRef" required maxlength="400" placeholder="e.g. Notes/Project brief.md#L12"><span class="field-hint">Use a note path, a specific conversation reference, or a source URL.</span></div><div class="inline-error span-all" role="alert"></div><div class="form-actions span-all"><button class="btn btn-primary" type="submit">Save for review</button><button class="btn" type="button" data-action="toggle-memory-form">Cancel</button></div></form></section>`;
}
function renderMemoryItem(item,pending) {
  const subject = item.subject?.canonical_name || item.subject?.name || item.subject || item.subject_name || 'Memory';
  const source = item.sourceRef || item.source_ref || item.evidence?.[0]?.sourceRef || item.evidence?.[0]?.source_ref || '';
  const id = item.id || item.candidateId || item.factId || '';
  return `<article class="memory-card"><div class="memory-card-head"><div><h3 class="memory-subject" dir="auto">${esc(readable(subject))}</h3><p class="memory-predicate">${esc(item.predicate || item.key || '')}</p></div><span class="tag ${pending ? 'tag-warning' : ''}">${pending ? 'Needs review' : 'Remembered'}</span></div><p class="memory-value" dir="auto">${esc(memoryValue(item))}</p><p class="memory-evidence">${source ? `Source: ${esc(readable(source))}` : 'No source reference returned.'}</p>${pending ? `<div class="memory-actions"><button class="btn btn-small btn-primary" data-action="approve-memory" data-id="${esc(id)}" ${id ? '' : 'disabled'}>${icon('check','icon-sm')}Remember this</button><button class="btn btn-small" data-action="reject-memory" data-id="${esc(id)}" ${id ? '' : 'disabled'}>Reject</button></div>` : `<div class="memory-actions"><button class="link-button" data-action="explain-memory" data-id="${esc(id)}" ${id ? '' : 'disabled'}>Show evidence</button></div>`}<div class="memory-detail" id="detail-${esc(id)}"></div></article>`;
}
function clientInstructions(client) {
  const instructions = client.instructions || [];
  if (Array.isArray(instructions)) return instructions.map(item => typeof item === 'string' ? item : item.text || readable(item));
  return String(instructions).split('\n').filter(Boolean);
}
function clientConfig(client) { return typeof client?.config === 'string' ? client.config : JSON.stringify(client?.config || {},null,2); }
function renderConnections() {
  const data = state.connections || {};
  const clients = Array.isArray(data.clients) ? data.clients : [];
  const client = clients.find(item => item.id === state.clientId) || clients[0];
  const ts = data.tailscale || {};
  const remote = data.remoteMcpUrl || '';
  const local = data.localMcpUrl || '';
  const publicUrl = data.publicUrl || state.settings.publicUrl || '';
  return heading('Connect your AI tools','Use the same context across clients that support MCP. Each connection points to your own computer.',button('Refresh status','refresh-connections','refresh')) +
    `<div class="connection-summary"><span class="summary-icon">${icon('connect')}</span><div><h2>${current() ? esc(current().name) : 'Choose a context to connect'}</h2><p>${current() ? `${typeof data.tools === 'number' ? `${data.tools} tools` : 'MCP tools'} for notes, source search, and reviewed memory.` : 'Create a context first, then copy its connection details.'}</p></div><span class="tag">${data.oauth ? 'OAuth available' : 'Local connection'}</span></div><div class="connection-grid"><div class="stack-lg"><section class="panel"><div class="panel-head"><div><h2>Connection addresses</h2><p>A different address for each context.</p></div>${icon('globe')}</div><div class="panel-body"><div class="endpoint"><span class="endpoint-label">On this computer</span><div class="copy-field"><code>${esc(local || 'Select a context to get its local address.')}</code><button class="btn btn-small" data-action="copy-local" aria-label="Copy local MCP address" ${local ? '' : 'disabled'}>${icon('copy','icon-sm')}<span>Copy</span></button></div></div><div class="endpoint"><span class="endpoint-label">Through your Tailscale connection</span><div class="copy-field"><code>${esc(remote || 'Add your Tailscale HTTPS address below.')}</code><button class="btn btn-small" data-action="copy-remote" aria-label="Copy remote MCP address" ${remote ? '' : 'disabled'}>${icon('copy','icon-sm')}<span>Copy</span></button></div></div><div class="inline-note">${icon('lock')}<p>The dashboard stays local. Tailscale should expose only the MCP port, not this dashboard.</p></div></div></section><section class="panel"><div class="panel-head"><div><h2>Choose a client</h2><p>Copy the configuration, then authorize your connection.</p></div></div><div class="panel-body">${clients.length ? `<div class="connection-tabs" role="tablist" aria-label="AI clients">${clients.map(item => `<button class="tab-button ${item.id === client?.id ? 'active' : ''}" role="tab" aria-selected="${item.id === client?.id}" data-client="${esc(item.id)}">${esc(item.name)}</button>`).join('')}</div><div class="connection-detail"><h3>${esc(client.name)}</h3>${clientInstructions(client).length ? `<ol class="instruction-list">${clientInstructions(client).map(instruction => `<li>${esc(instruction)}</li>`).join('')}</ol>` : '<p class="secondary">Use this address in your client’s MCP connection settings.</p>'}${client.config ? `<div class="code-block"><div class="code-toolbar"><span>${esc(client.transport || 'MCP')} configuration</span><button class="btn btn-small btn-quiet" data-action="copy-client">${icon('copy','icon-sm')}Copy</button></div><pre>${esc(clientConfig(client))}</pre></div>` : ''}<p class="connection-note">Client features and account availability can differ. A copied configuration is not a verified connection.</p></div>` : blank('No connection profiles returned','Refresh this view after selecting a context. The local and remote addresses above can also be used in compatible MCP clients.',button('Refresh','refresh-connections','refresh'),'connect')}</div></section></div><aside class="connection-side stack-lg"><section class="panel"><div class="panel-head"><h2>Your Tailscale</h2>${icon('globe')}</div><div class="panel-body"><div class="status-rows"><div class="status-row"><span>Installation</span><strong>${ts.installed === true ? 'Installed' : ts.installed === false ? 'Not detected' : 'Not checked'}</strong></div><div class="status-row"><span>Account connection</span><strong>${ts.authenticated === true ? 'Signed in' : ts.authenticated === false ? 'Not signed in' : 'Not checked'}</strong></div>${ts.dnsName ? `<div class="status-row"><span>Device address</span><strong class="mono">${esc(ts.dnsName)}</strong></div>` : ''}</div><hr class="quiet-rule"><form id="public-url-form" class="form-stack"><div class="field"><label for="public-url">Your HTTPS address</label><input id="public-url" name="publicUrl" type="url" value="${esc(publicUrl)}" placeholder="https://device.tailnet.ts.net" autocomplete="off" spellcheck="false"><span class="field-hint">Use the address printed by your ContextDock Tailscale setup. Include a port if one was assigned.</span></div><div class="inline-error" role="alert"></div><button class="btn" type="submit">Save address</button></form><p class="connection-note">Private Tailscale access works for devices in your network. Cloud AI clients need a reachable HTTPS endpoint, such as an authenticated MCP endpoint behind Tailscale Funnel.</p></div></section><section class="panel"><div class="panel-head"><h2>Pair a client</h2>${icon('shield')}</div><div class="panel-body"><p class="secondary">OAuth clients ask for your pairing password. Other compatible clients may use a bearer token. Reveal these only when you are ready to connect.</p><div class="top-gap">${button(state.secrets ? 'Hide credentials' : 'Reveal pairing credentials',state.secrets ? 'hide-secrets' : 'reveal-secrets',state.secrets ? 'close' : 'eye','btn-small')}</div>${state.secrets ? `<div class="token-box"><label for="pairing-password">Pairing password</label><div class="copy-field small-gap"><input id="pairing-password" type="password" readonly value="${esc(state.secrets.oauthPassword || '')}" autocomplete="off" aria-label="Pairing password"><button class="btn btn-small" data-action="copy-password" aria-label="Copy pairing password" ${state.secrets.oauthPassword ? '' : 'disabled'}>${icon('copy','icon-sm')}</button></div><label for="bearer-token" class="top-gap">Bearer token</label><div class="copy-field small-gap"><input id="bearer-token" type="password" readonly value="${esc(state.secrets.token || '')}" autocomplete="off" aria-label="Bearer token"><button class="btn btn-small" data-action="copy-token" aria-label="Copy bearer token" ${state.secrets.token ? '' : 'disabled'}>${icon('copy','icon-sm')}</button></div><p class="field-hint medium-gap">Keep these private. Never put a token in a URL or a shared screenshot.</p></div>` : ''}</div></section></aside></div>`;
}
function renderSettings() {
  const context = current(); const embedding = state.settings.embedding || {provider:'none'};
  const enabled = embedding.provider !== 'none';
  const {memory} = normalizedStatus();
  return heading('Workspace settings','Keep the setup simple. Add more only when you need it.') +
    `<div class="settings-grid"><div class="stack-lg"><section class="panel"><div class="panel-head"><div><h2>Search & embeddings</h2><p>Keyword search is always available.</p></div>${icon('search')}</div><form id="settings-form" class="panel-body form-stack"><div class="field"><label for="embedding-provider">Search provider</label><select id="embedding-provider" name="provider">${Object.entries(PROVIDERS).map(([id,provider]) => `<option value="${id}" ${embedding.provider === id ? 'selected' : ''}>${esc(provider.name)}</option>`).join('')}</select><span class="field-hint">Embeddings help find related meaning when the exact words differ.</span></div><div id="embedding-fields" class="form-stack ${enabled ? '' : 'hidden'}"><div class="provider-notice" id="provider-notice">${providerNotice(embedding.provider)}</div><div class="field"><label for="embedding-url">Provider URL</label><input id="embedding-url" name="baseUrl" type="url" value="${esc(embedding.baseUrl || '')}" placeholder="http://127.0.0.1:11434" spellcheck="false" autocomplete="off"></div><div class="form-grid"><div class="field"><label for="embedding-model">Embedding model</label><input id="embedding-model" name="model" value="${esc(embedding.model || '')}" placeholder="Model name" spellcheck="false"></div><div class="field"><label for="embedding-dimensions">Vector dimensions</label><input id="embedding-dimensions" name="dimensions" type="number" min="1" max="16384" step="1" value="${embedding.dimensions > 0 ? esc(embedding.dimensions) : ''}" placeholder="Match your model"></div></div><div class="field" id="api-key-field"><label for="embedding-key">API key <span class="required" id="api-key-status">${embedding.apiKeyConfigured ? 'Saved on this computer' : 'If your provider requires one'}</span></label><input id="embedding-key" name="apiKey" type="password" autocomplete="new-password" spellcheck="false" placeholder="${embedding.apiKeyConfigured ? 'Leave blank to keep the saved key' : 'Paste your provider API key'}"><span class="field-hint">The key is saved by your local server. It is never stored in browser storage.</span></div></div><div class="inline-error" role="alert"></div><div class="form-actions"><button class="btn btn-primary" type="submit">Save search settings</button><span class="secondary">Changes apply to this installation.</span></div></form></section>${context ? `<section class="panel"><div class="panel-head"><div><h2>Context details</h2><p>Edit the name and description of the selected context.</p></div>${icon('folder')}</div><form id="context-settings-form" class="panel-body form-stack"><div class="field"><label for="edit-context-name">Context name</label><input id="edit-context-name" name="name" required maxlength="100" value="${esc(context.name)}"></div><div class="field"><label for="edit-context-description">Description</label><textarea id="edit-context-description" name="description" rows="2" maxlength="1000">${esc(context.description || '')}</textarea></div><div class="field"><label>Folder</label><code class="context-path">${esc(context.path || 'Managed local folder')}</code><span class="field-hint">Create another context if you want to use a different folder.</span></div><div class="inline-error" role="alert"></div><div><button class="btn" type="submit">Save context details</button></div></form></section>` : ''}</div><aside class="stack-lg"><section class="panel settings-note"><h3>Choose where embedding happens</h3><p><strong>Keyword only</strong> works with no model, no API key, and no external service.</p><p><strong>Ollama</strong> can run an embedding model on your computer. Start Ollama and make the selected model available first.</p><p><strong>An API provider</strong> receives text chunks from your notes when creating embeddings, and your query when searching semantically. Its own usage and data policies apply.</p></section>${context ? `<section class="panel"><div class="panel-head"><h2>Search index</h2>${icon('refresh')}</div><div class="panel-body"><div class="status-rows"><div class="status-row"><span>Sources</span><strong>${num(memory.sources?.total)}</strong></div><div class="status-row"><span>Chunks</span><strong>${num(memory.chunks?.total)}</strong></div><div class="status-row"><span>Embeddings ready</span><strong>${num(memory.chunks?.ready)}</strong></div><div class="status-row"><span>Pending</span><strong>${num(memory.chunks?.pending)}</strong></div>${typeof memory.chunks?.failed === 'number' && memory.chunks.failed > 0 ? `<div class="status-row"><span>Need attention</span><strong>${num(memory.chunks.failed)}</strong></div>` : ''}</div><hr class="quiet-rule"><p class="secondary bottom-gap">Rebuild after adding files outside this dashboard or changing your embedding model.</p>${button('Rebuild index','reindex','refresh')}<p id="reindex-status" class="reindex-status medium-gap" role="status"></p></div></section>` : ''}<div class="inline-note">${icon('shield')}<p>The dashboard is available locally. Remote AI access uses a separate MCP port and your connection credentials.</p></div></aside></div>`;
}
function providerNotice(provider) {
  if (provider === 'ollama') return 'With Ollama on this computer, embedding text stays local. Make sure Ollama is running and the selected model is installed.';
  if (provider === 'none') return 'Keyword search uses your local index and does not need an embedding model.';
  return 'Your chosen API provider will receive chunks of your notes to create embeddings and your queries for semantic search. Saving this setting enables that transfer when indexing runs.';
}

async function openFile(path) {
  if (!path) return;
  if (state.editor?.dirty && !await confirmAction('Leave your unsaved note?','Your unsaved edits will be lost. The saved file will remain unchanged.','Leave note')) return;
  const contextId = state.currentId;
  const request = ++state.editorRequest;
  const pageRequest = state.request;
  const data = await tool('vault_read',{path},contextId);
  if (contextId !== state.currentId || request !== state.editorRequest || pageRequest !== state.request) return;
  const document = data.document || data.note || data;
  state.editor = {mode:'edit',document,dirty:false}; state.history = null; state.rename = false;
  ++state.request;
  if (state.section !== 'library') { state.section = 'library'; history.replaceState(null,'','#library'); }
  renderPage();
}
async function newNote() {
  if (!current()) { navigate('setup'); return; }
  if (state.editor?.dirty && !await confirmAction('Leave your unsaved note?','Your unsaved edits will be lost. The saved file will remain unchanged.','Leave note')) return;
  ++state.editorRequest; ++state.request;
  state.editor = {mode:'new',document:{path:'',content:'',encoding:'utf-8',version:0},dirty:false}; state.rename = false; state.history = null;
  state.section = 'library'; history.replaceState(null,'','#library'); state.loading = false; state.error = null; renderPage(); $('#note-path')?.focus();
}
function ownsEditor(editor,contextId) { return state.currentId === contextId && state.editor === editor && state.section === 'library'; }
async function confirmAction(title,message,label = 'Continue',danger = false) {
  const dialog = $('#confirm-dialog');
  if (dialog.open) return false;
  dialog.innerHTML = `<form method="dialog"><h2 id="confirm-title">${esc(title)}</h2><p>${esc(message)}</p><div class="dialog-actions"><button class="btn" value="cancel" autofocus>Cancel</button><button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" value="confirm">${esc(label)}</button></div></form>`;
  if (typeof dialog.showModal !== 'function') return window.confirm(`${title}\n\n${message}`);
  dialog.returnValue = '';
  return new Promise(resolve => { dialog.addEventListener('close',() => resolve(dialog.returnValue === 'confirm'),{once:true}); dialog.showModal(); });
}
async function copyText(value,description = 'Copied') {
  if (!value) return;
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(String(value));
    else {
      const textarea = document.createElement('textarea'); textarea.value = String(value); textarea.className = 'screen-reader-only'; document.body.append(textarea); textarea.select();
      const copied = document.execCommand('copy'); textarea.remove(); if (!copied) throw new Error('Copy failed');
    }
    notify(description);
  } catch { notify('Could not copy automatically. Select and copy the text shown here.',true); }
}
function clearContextState() {
  ++state.editorRequest; state.editor = null; state.history = null; state.rename = false; state.searchResults = null; state.searchQuery = ''; state.fileQuery = ''; state.memoryQuery = ''; state.memoryForm = false; state.secrets = null; state.connections = null;
}
async function switchContext(id) {
  if (state.editor?.dirty && !await confirmAction('Switch contexts?','Your unsaved note edits will be lost. Save the note first if you want to keep them.','Switch context')) { renderShell(); return; }
  state.currentId = id; clearContextState(); rememberContext(); await loadPage();
}
async function saveNote(form,button) {
  const editor = state.editor;
  if (!editor || editor.saving || button?.disabled) return;
  if (editor.refreshRequired) { formError(form,new Error('Your last save succeeded, but its new version could not be loaded. Reopen this note from Library before saving again.')); return; }
  const fields = new FormData(form);
  const path = editor.mode === 'new' ? String(fields.get('path') || '').trim() : editor.document.path;
  const content = String(fields.get('content') || '');
  if (!path) { formError(form,new Error('Enter a path for your note.')); return; }
  if (new TextEncoder().encode(content).length > 2 * 1024 * 1024) { formError(form,new Error('This note is larger than 2 MB. Use a smaller note or upload it as a file.')); return; }
  const contextId = state.currentId;
  editor.saving = true;
  const inputs = [...form.querySelectorAll('input,textarea')];
  inputs.forEach(input => { input.readOnly = true; });
  await busy(button,async() => {
    let written = false;
    try {
      await tool('vault_write',{path,content,encoding:'utf-8',baseVersion:editor.mode === 'new' ? 0 : editor.document.version},contextId);
      written = true;
      if (!ownsEditor(editor,contextId)) return;
      editor.dirty = false;
      const data = await tool('vault_read',{path},contextId);
      if (!ownsEditor(editor,contextId)) return;
      state.editor = {mode:'edit',document:data.document || data.note || data,dirty:false};
      state.history = null; renderPage(); notify('Note saved to your context.');
    } catch (error) {
      if (!ownsEditor(editor,contextId)) return;
      if (written) { editor.refreshRequired = true; editor.dirty = false; formError(form,new Error('Your note was saved, but its new version could not be loaded. Your text is still shown here. Reopen this note from Library before saving again.')); }
      else if (error.status === 409) formError(form,new Error('This file changed since you opened it. Your draft is still here and was not overwritten. Copy your edits, then reopen the latest file before saving.'));
      else formError(form,error);
    }
  },'Saving…');
  editor.saving = false;
  inputs.forEach(input => { input.readOnly = false; });
  if(ownsEditor(editor,contextId)){document.querySelectorAll('#note-form input,#note-form textarea').forEach(input=>{input.readOnly=false;});const currentButton=document.querySelector('#note-form button[type=submit]');if(currentButton){currentButton.disabled=false;currentButton.innerHTML=`${icon('check')}Save note`;}}
}
async function uploadFile(file,button) {
  if (!file) return;
  const extension = file.name.includes('.') ? file.name.split('.').pop().toLowerCase() : '';
  const textFile = TEXT_EXTENSIONS.has(extension);
  if (!textFile && !BINARY_EXTENSIONS.has(extension)) { notify('This file type is not supported. Choose a note, document, image, audio file, video, or archive.',true); return; }
  const maxSize = (textFile ? 2 : 16) * 1024 * 1024;
  if (file.size > maxSize) { notify(`${textFile ? 'Text files' : 'Attachments'} must be ${textFile ? 2 : 16} MB or smaller. Choose a smaller file.`,true); return; }
  const path = `Attachments/${file.name.replace(/[\\/]/g,'_')}`;
  if(path.length > 320){notify('This file name is too long. Rename it to a shorter name before uploading.',true);return;}
  const contextId = state.currentId;
  await busy(button,async() => {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let content, encoding;
      if(textFile){
        try{content = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
        catch{throw new Error('This text file is not valid UTF-8. Save it as UTF-8 in your editor, then upload it again.');}
        encoding = 'utf-8';
      }else{
        let raw = '';
        for (let i = 0;i < bytes.length;i += 32768) raw += String.fromCharCode(...bytes.subarray(i,i + 32768));
        content = btoa(raw); encoding = 'base64';
      }
      await tool('vault_upload',{path,content,encoding,baseVersion:0},contextId);
      if (contextId === state.currentId) { await loadPage(); notify(`${file.name} added to your library.`); }
    } catch (error) { notify(error.message,true); }
  },'Uploading…');
}
function downloadFile() {
  const doc = state.editor?.document;
  if (!doc) return;
  let blob;
  if (doc.encoding === 'base64') { const raw = atob(doc.content || ''); const bytes = new Uint8Array(raw.length); for(let i=0;i<raw.length;i++) bytes[i]=raw.charCodeAt(i); blob = new Blob([bytes],{type:'application/octet-stream'}); }
  else blob = new Blob([doc.content || ''],{type:'text/plain;charset=utf-8'});
  const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = basename(doc.path); document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url),1000);
}
async function onAction(action,button) {
  if (action === 'menu') { state.mobileOpen = !state.mobileOpen; $('#sidebar').classList.toggle('open',state.mobileOpen); $('#mobile-overlay').classList.toggle('visible',state.mobileOpen); button.setAttribute('aria-expanded',String(state.mobileOpen));$('#sidebar').inert=window.matchMedia('(max-width:740px)').matches&&!state.mobileOpen;if(state.mobileOpen)$('#sidebar .brand')?.focus(); return; }
  if (action === 'retry') return loadPage();
  if (action === 'quick-search') { if(state.editor?.dirty){if(!await confirmAction('Leave your unsaved note?','Your unsaved edits will be lost.','Leave note'))return;state.editor=null;} state.focusSearch=true;navigate('search');return; }
  if (action === 'new-note') return newNote();
  if (action === 'open-file') return busy(button,() => openFile(button.dataset.path),'Opening…');
  if (action === 'close-editor') { if (state.editor?.dirty && !await confirmAction('Leave your unsaved note?','Your unsaved edits will be lost.','Leave note')) return; ++state.editorRequest; state.editor = null; state.history = null; state.rename = false; return loadPage(); }
  if (action === 'choose-upload') { $('#file-upload')?.click(); return; }
  if (action === 'clear-files') { state.fileQuery = ''; return loadPage(); }
  if (action === 'toggle-rename') { if (state.editor?.dirty && !state.rename) { notify('Save your note before renaming it.',true); return; } state.rename = !state.rename; renderPage(); return; }
  if (action === 'file-history') return busy(button,async() => { const editor=state.editor;const contextId=state.currentId;const data=await tool('vault_history',{path:editor.document.path,limit:30},contextId);if(!ownsEditor(editor,contextId))return; state.history=list(data,['revisions','history','versions']); renderPage(); },'Loading…');
  if (action === 'hide-history') { state.history=null; renderPage(); return; }
  if (action === 'download-file') { downloadFile(); return; }
  if (action === 'delete-file') {
    const editor=state.editor;const contextId=state.currentId;const doc = editor.document;
    if (!await confirmAction('Move this file to history?',`${doc.path} will be removed from the active context. Its version history is kept. AI tools will no longer find it in the active library.`,'Move to history',true)) return;
    if(!ownsEditor(editor,contextId))return;
    return busy(button,async() => { await tool('vault_delete',{path:doc.path,confirmPath:doc.path,baseVersion:doc.version},contextId);if(!ownsEditor(editor,contextId))return;++state.editorRequest; state.editor=null; state.history=null; await loadPage(); notify('File moved to version history.'); },'Removing…');
  }
  if (action === 'toggle-memory-form') { state.memoryForm=!state.memoryForm; renderPage(); if (state.memoryForm) $('#memory-subject')?.focus(); return; }
  if (action === 'approve-memory' || action === 'reject-memory') return busy(button,async() => { await tool(action === 'approve-memory' ? 'memory_commit' : 'memory_reject',{candidateId:button.dataset.id}); await loadPage(); notify(action === 'approve-memory' ? 'Memory approved.' : 'Proposal rejected.'); },action === 'approve-memory' ? 'Remembering…' : 'Rejecting…');
  if (action === 'explain-memory') return busy(button,async() => { const data=await tool('memory_explain',{factId:button.dataset.id}); const target=button.closest('.memory-card').querySelector('.memory-detail'); if(target) target.innerHTML=`<div class="code-block"><pre>${esc(JSON.stringify(data,null,2))}</pre></div>`; },'Loading…');
  if (action === 'refresh-connections') { state.secrets=null; return loadPage(); }
  if (action === 'copy-local') return copyText(state.connections?.localMcpUrl,'Local MCP address copied.');
  if (action === 'copy-remote') return copyText(state.connections?.remoteMcpUrl,'Remote MCP address copied.');
  if (action === 'copy-client') { const client=state.connections?.clients?.find(item=>item.id === state.clientId); return copyText(clientConfig(client),'Client configuration copied.'); }
  if (action === 'reveal-secrets') return busy(button,async() => {const request=state.request;const secrets=await api('/api/connection/secrets',{method:'POST',body:{}});if(request!==state.request||state.section!=='connections'||document.hidden)return;state.secrets=secrets;renderPage();},'Revealing…');
  if (action === 'hide-secrets') { state.secrets=null; renderPage(); return; }
  if (action === 'copy-password') return copyText(state.secrets?.oauthPassword,'Pairing password copied. Keep it private.');
  if (action === 'copy-token') return copyText(state.secrets?.token,'Bearer token copied. Keep it private.');
  if (action === 'reindex') return busy(button,async() => {
    const status=$('#reindex-status'); if(status) status.textContent='Reading your files and rebuilding the search index…';
    const result=await api(`/api/contexts/${encodeURIComponent(state.currentId)}/reindex`,{method:'POST',body:{},timeout:60000});
    await loadPage(); const after=$('#reindex-status'); if(after) after.textContent=`Index rebuilt${typeof result.status?.documents === 'number' ? ` for ${num(result.status.documents)} files` : ''}. ${state.settings.embedding?.provider !== 'none' ? 'Embeddings continue in the background.' : 'Keyword search is ready.'}`; notify('Search index rebuilt.');
  },'Rebuilding…');
}
async function onSubmit(form,event) {
  event.preventDefault();
  const submit = event.submitter || $('button[type=submit]',form);
  const existingError=$('.inline-error',form); if(existingError) existingError.textContent='';
  const fields = new FormData(form);
  if (form.id === 'setup-form') return busy(submit,async() => {
    try {
      const body={name:String(fields.get('name') || '').trim(),description:String(fields.get('description') || '').trim()};
      if(fields.get('folderMode') === 'existing') { body.path=String(fields.get('path') || '').trim(); if(!body.path) throw new Error('Enter the folder you want to use.'); }
      const data=await api('/api/contexts',{method:'POST',body}); await refreshStatus(); state.currentId=data.context?.id || state.currentId; clearContextState(); rememberContext(); navigate('overview'); notify('Your context is ready. Add your first note.');
    } catch(error) { formError(form,error); }
  },'Creating…');
  if (form.id === 'note-form') return saveNote(form,submit);
  if (form.id === 'rename-form') return busy(submit,async() => {
    const editor=state.editor;const contextId=state.currentId;
    try {const doc=editor.document;const to=String(fields.get('path') || '').trim();if(to===doc.path){state.rename=false;renderPage();return;}if(editor.dirty)throw new Error('Save your note before renaming it.');await tool('vault_rename',{from:doc.path,to,confirmFrom:doc.path,baseVersion:doc.version},contextId);if(!ownsEditor(editor,contextId))return;state.rename=false;await openFile(to);notify('File renamed.');}catch(error){if(ownsEditor(editor,contextId))formError(form,error);}
  },'Renaming…');
  if (form.id === 'file-search-form') return busy(submit,async() => {
    const query=String(fields.get('query') || '').trim();
    if(!query) return loadPage();
    const contextId=state.currentId;const data=await tool('vault_search',{query,limit:100},contextId); if(contextId!==state.currentId||state.section!=='library')return;state.fileQuery=query; state.files=list(data,['results','documents','notes']); renderPage();
  },'Searching…');
  if (form.id === 'search-form') return busy(submit,async() => {
    const query=String(fields.get('query') || '').trim(); if(!query)return;
    state.searchQuery=query;state.semantic=!!$('#semantic-search')?.checked;
    const target=$('#search-results'); target.innerHTML='<div class="boot-state search-loading"><span class="loader" aria-hidden="true"></span>Searching your context…</div>';
    try { const contextId=state.currentId; const data=await tool('knowledge_search',{query,limit:25,semantic:state.semantic},contextId); if(contextId!==state.currentId)return; state.searchResults=data; if(state.section==='search') $('#search-results').innerHTML=renderSearchResults(data); }
    catch(error){if(state.section==='search')$('#search-results').innerHTML=renderError(error);}
  },'Searching…');
  if (form.id === 'memory-form') return busy(submit,async() => {
    try {const memoryValue=String(fields.get('value')||'').trim();if(JSON.stringify(memoryValue).length>4000)throw new Error('This memory is too long. Save the full text as a note and keep a shorter detail here.');await tool('memory_propose',{subject:String(fields.get('subject')||'').trim(),predicate:String(fields.get('predicate')||'').trim(),value:memoryValue,sourceRef:String(fields.get('sourceRef')||'').trim(),attribution:'Local dashboard',confidence:1});state.memoryForm=false;state.memoryTab='review';await loadPage();notify('Memory proposal saved for review.');}catch(error){formError(form,error);}
  },'Saving…');
  if(form.id==='memory-search-form'){state.memoryQuery=String(fields.get('query')||'').trim();return loadPage();}
  if(form.id==='public-url-form')return busy(submit,async()=>{
    try{const publicUrl=String(fields.get('publicUrl')||'').trim();if(publicUrl){const parsed=new URL(publicUrl);if(parsed.protocol!=='https:'||parsed.username||parsed.password||parsed.search||parsed.hash||(parsed.pathname&&parsed.pathname!=='/'))throw new Error('Use an HTTPS origin only, such as https://device.tailnet.ts.net:8443, without a path, token, or query.');}await api('/api/settings',{method:'PUT',body:{publicUrl}});await refreshStatus();await loadPage();notify('Connection address saved.');}catch(error){formError(form,error);}
  },'Saving…');
  if(form.id==='settings-form')return busy(submit,async()=>{
    try{const provider=String(fields.get('provider')||'none');const embedding={provider};if(provider!=='none'){embedding.baseUrl=String(fields.get('baseUrl')||'').trim();embedding.model=String(fields.get('model')||'').trim();embedding.dimensions=Number(fields.get('dimensions'));if(!embedding.baseUrl||!embedding.model||!Number.isInteger(embedding.dimensions)||embedding.dimensions<1||embedding.dimensions>16384)throw new Error('Enter the provider URL, model name, and dimensions from 1 to 16,384 before saving.');const key=String(fields.get('apiKey')||'').trim();if(key)embedding.apiKey=key;}await api('/api/settings',{method:'PUT',body:{embedding}});const keyInput=$('#embedding-key');if(keyInput)keyInput.value='';await refreshStatus();await loadPage();notify('Search settings saved. Rebuild the index to apply them to your files.');}catch(error){formError(form,error);}
  },'Saving…');
  if(form.id==='context-settings-form')return busy(submit,async()=>{
    try{await api(`/api/contexts/${encodeURIComponent(state.currentId)}`,{method:'PATCH',body:{name:String(fields.get('name')||'').trim(),description:String(fields.get('description')||'').trim()}});await refreshStatus();await loadPage();notify('Context details saved.');}catch(error){formError(form,error);}
  },'Saving…');
}

document.addEventListener('click',async event => {
  const nav=event.target.closest('[data-nav]');
  if(nav){event.preventDefault();if(state.editor?.dirty&&!await confirmAction('Leave your unsaved note?','Your unsaved edits will be lost.','Leave note'))return;++state.editorRequest;state.editor=null;state.history=null;state.rename=false;navigate(nav.dataset.nav);return;}
  const memoryTab=event.target.closest('[data-memory-tab]');if(memoryTab){state.memoryTab=memoryTab.dataset.memoryTab;renderPage();$(`#memory-${state.memoryTab==='review'?'review':'facts'}-tab`)?.focus();return;}
  const client=event.target.closest('[data-client]');if(client){state.clientId=client.dataset.client;renderPage();[...document.querySelectorAll('[data-client]')].find(item=>item.dataset.client===state.clientId)?.focus();return;}
  const action=event.target.closest('[data-action]');if(action&&!action.disabled){try{await onAction(action.dataset.action,action);}catch(error){notify(error.message,true);}}
});
document.addEventListener('submit',event=>{const form=event.target;if(form instanceof HTMLFormElement&&form.id!==''){onSubmit(form,event).catch(error=>formError(form,error));}});
document.addEventListener('change',event=>{
  if(event.target.id==='context-select'){switchContext(event.target.value).catch(error=>notify(error.message,true));return;}
  if(event.target.name==='folderMode'){const existing=event.target.value==='existing';$('#folder-path-field')?.classList.toggle('hidden',!existing);const path=$('#context-path');if(path){path.required=existing;if(existing)path.focus();}return;}
  if(event.target.id==='embedding-provider'){
    const provider=event.target.value;const defaults=PROVIDERS[provider];$('#embedding-fields').classList.toggle('hidden',provider==='none');$('#provider-notice').textContent=providerNotice(provider);
    if(defaults&&provider!=='none'){$('#embedding-url').value=defaults.baseUrl;$('#embedding-model').value=defaults.model;$('#embedding-dimensions').value=defaults.dimensions;}
    const key=$('#embedding-key');if(key){key.value='';key.placeholder=provider===state.settings.embedding?.provider&&state.settings.embedding?.apiKeyConfigured?'Leave blank to keep the saved key':'Enter the key for this provider';}const status=$('#api-key-status');if(status)status.textContent=provider===state.settings.embedding?.provider&&state.settings.embedding?.apiKeyConfigured?'Saved on this computer':'For this provider only';
    return;
  }
  if(event.target.id==='embedding-url'){const key=$('#embedding-key');if(key){key.value='';key.placeholder='Enter the key for this endpoint if required';}const status=$('#api-key-status');if(status)status.textContent='Credentials are scoped to this provider and endpoint';return;}
  if(event.target.id==='file-upload'){const file=event.target.files?.[0];const button=$('[data-action="choose-upload"]');uploadFile(file,button).catch(error=>notify(error.message,true));event.target.value='';}
});
document.addEventListener('input',event=>{if(state.editor&&['note-content','note-path'].includes(event.target.id)){state.editor.dirty=true;if(event.target.id==='note-content')state.editor.document.content=event.target.value;if(event.target.id==='note-path')state.editor.document.path=event.target.value;}});
document.addEventListener('keydown',event=>{
  const typing=event.target instanceof Element&&(event.target.closest('input,textarea,select,[contenteditable=true]'));
  const tab=event.target.closest?.('[role=tab]');if(tab&&['ArrowLeft','ArrowRight','Home','End'].includes(event.key)){const tabs=[...tab.closest('[role=tablist]').querySelectorAll('[role=tab]')];let index=tabs.indexOf(tab);index=event.key==='Home'?0:event.key==='End'?tabs.length-1:(index+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;event.preventDefault();tabs[index].click();document.querySelectorAll('[role=tab]')[index]?.focus();return;}
  if(event.key==='/'&&!typing&&!event.ctrlKey&&!event.metaKey&&!event.altKey){event.preventDefault();onAction('quick-search',event.target).catch(error=>notify(error.message,true));}
  if(event.key==='Escape'){closeMobile();if(state.secrets){state.secrets=null;if(state.section==='connections')renderPage();}}
  if((event.ctrlKey||event.metaKey)&&event.key==='s'&&state.section==='library'&&state.editor&&!state.editor.document?.encoding?.includes('base64')){event.preventDefault();$('#note-form')?.requestSubmit();}
});
window.addEventListener('hashchange',async()=>{const target=location.hash.slice(1);if(state.editor?.dirty&&target!=='library'){if(!await confirmAction('Leave your unsaved note?','Your unsaved edits will be lost.','Leave note')){history.replaceState(null,'',`#${state.section}`);return;}state.editor=null;}state.secrets=null;loadPage();});
window.matchMedia('(max-width:740px)').addEventListener('change',()=>{if($('#sidebar'))$('#sidebar').inert=window.matchMedia('(max-width:740px)').matches&&!state.mobileOpen;});
window.addEventListener('beforeunload',event=>{state.secrets=null;if(state.editor?.dirty){event.preventDefault();event.returnValue='';}});
document.addEventListener('visibilitychange',()=>{if(document.hidden&&state.secrets){state.secrets=null;if(state.section==='connections')renderPage();}});
loadPage();
