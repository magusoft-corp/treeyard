/* Treeyard web UI: talks only to the local ty ui server (same origin, session token kept in this tab). */
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const GB = (b) => (b / 1024 ** 3).toFixed(1);
const MEM = (b) => (b >= 1024 ** 3 ? `${GB(b)} GB` : `${Math.max(1, Math.round(b / 1024 ** 2))} MB`);

let PROJECT = new URLSearchParams(location.search).get('project') || '';
const withProject = (path) => (PROJECT ? `${path}${path.includes('?') ? '&' : '?'}project=${encodeURIComponent(PROJECT)}` : path);
const TOKEN = (() => {
  const fromLink = new URLSearchParams(location.hash.slice(1)).get('t');
  try {
    if (fromLink) sessionStorage.setItem('ty_token', fromLink);
    return fromLink || sessionStorage.getItem('ty_token') || '';
  } catch {
    return fromLink || '';
  } finally {
    if (fromLink) history.replaceState(null, '', location.pathname + location.search);
  }
})();
const streamUrl = (path) => `${withProject(path)}${withProject(path).includes('?') ? '&' : '?'}t=${encodeURIComponent(TOKEN)}`;

async function api(path, body, method) {
  const headers = { 'x-ty-token': TOKEN };
  const r = await fetch(withProject(path), body === undefined && !method ? { headers } : { method: method ?? 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error ?? `${r.status} ${r.statusText}`), { data: j });
  return j;
}
const get = (p) => api(p);
const post = (p, b) => api(p, b ?? {});

function stream(opId, onEvent) {
  const es = new EventSource(streamUrl(`/api/ops/${opId}/events`));
  return new Promise((resolve) => {
    let result = null;
    let done = null;
    es.onmessage = (m) => {
      const e = JSON.parse(m.data);
      onEvent(e);
      if (e.type === 'done') done = e;
      if (e.type === 'result') {
        result = e.data;
        es.close();
        resolve({ done, result });
      }
    };
    es.onerror = () => {
      es.close();
      resolve({ done: done ?? { ok: false, error: 'Lost the connection to ty ui' }, result });
    };
  });
}

const ICON = {
  running: '<svg width="14" height="14" viewBox="0 0 14 14"><circle cx="7" cy="7" r="6" fill="none" stroke="var(--green)" stroke-width="1.5"/><circle cx="7" cy="7" r="3" fill="var(--green)"/></svg>',
  busy: '<svg class="spin" width="14" height="14" viewBox="0 0 14 14"><circle cx="7" cy="7" r="6" fill="none" stroke="var(--yellow)" stroke-width="1.5" stroke-dasharray="20 18"/></svg>',
  stopped: '<svg width="14" height="14" viewBox="0 0 14 14"><circle cx="7" cy="7" r="6" fill="none" stroke="var(--grey)" stroke-width="1.5"/><rect x="5" y="5" width="4" height="4" rx=".5" fill="var(--grey)"/></svg>',
  none: '<svg width="14" height="14" viewBox="0 0 14 14"><circle cx="7" cy="7" r="6" fill="none" stroke="var(--grey)" stroke-width="1.5" stroke-dasharray="2 2.2"/></svg>',
  orphan: '<svg width="14" height="14" viewBox="0 0 14 14"><circle cx="7" cy="7" r="6" fill="none" stroke="var(--red)" stroke-width="1.5"/><path d="M7 4v3.5M7 9.8v.1" stroke="var(--red)" stroke-width="1.6" stroke-linecap="round"/></svg>',
  ok: '<svg width="12" height="12" viewBox="0 0 12 12"><path d="m2.5 6.3 2.3 2.2 4.7-5" fill="none" stroke="var(--green)" stroke-width="1.6"/></svg>',
  fail: '<svg width="12" height="12" viewBox="0 0 12 12"><path d="m3 3 6 6M9 3 3 9" fill="none" stroke="var(--red)" stroke-width="1.6"/></svg>',
  more: '<svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor"><circle cx="3" cy="7" r="1.2"/><circle cx="7" cy="7" r="1.2"/><circle cx="11" cy="7" r="1.2"/></svg>',
  ext: '<svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M5 2H2v8h8V7M7 2h3v3M10 2 5.5 6.5"/></svg>',
  plus: '<svg width="12" height="12" viewBox="0 0 12 12" stroke="currentColor" stroke-width="1.6"><path d="M6 1.5v9M1.5 6h9"/></svg>',
  vsc: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="var(--blue)" stroke-width="1.6" stroke-linejoin="round"><path d="M11.5 1.8 14 3v10l-2.5 1.2L4.5 8z"/><path d="M11.5 1.8v12.4M4.5 8 2 6l1-1 8.5 6.5M2 10l1 1 8.5-6.5"/></svg>',
};
for (const k in ICON) ICON[k] = ICON[k].replace('<svg ', '<svg aria-hidden="true" focusable="false" ');
ICON.failed = ICON.orphan;
ICON.removing = ICON.orphan;
ICON.creating = ICON.busy;
const WARN = ICON.orphan.replaceAll('var(--red)', 'var(--yellow)');
const LABEL = { running: 'Running', busy: 'Working', stopped: 'Stopped', none: 'No stack', failed: 'Create unfinished', removing: 'Removal unfinished', creating: 'Creating' };
const REPO_COLORS = ['var(--blue)', 'var(--accent)', 'var(--green)', 'var(--yellow)', 'var(--red)'];

const S = {
  st: null,
  meta: null,
  view: 'worktrees',
  selected: null,
  tab: 'services',
  details: {},
  out: {},
  runs: {},
  justCreated: null,
  infraOpen: false,
  optOpen: false,
  logES: null,
  vsc: { mode: 'workspace', reuse: false },
  views: {},
  pat: {},
  cmdOut: {},
  prs: {},
  sig: '',
};
const ws = () => S.st?.workspaces ?? [];

// Where you are lives in the address (?view=agents, ?ws=SHOP-142&tab=tests), so a reload keeps it and a link opens it.
const VIEWS = ['worktrees', 'pulls', 'ports', 'config', 'main', 'orphans', 'caches', 'updates', 'agents', 'network'];
const START = new URLSearchParams(location.search);
if (VIEWS.includes(START.get('view'))) S.view = START.get('view');
if (START.get('ws')) S.selected = START.get('ws');
if (START.get('tab')) S.tab = START.get('tab');
function syncAddress() {
  const q = new URLSearchParams();
  if (PROJECT) q.set('project', PROJECT);
  if (S.view !== 'worktrees') q.set('view', S.view);
  else if (S.selected) {
    q.set('ws', S.selected);
    if (S.tab !== 'services') q.set('tab', S.tab);
  }
  const next = `/${q.size ? `?${q}` : ''}`;
  if (next !== location.pathname + location.search) history.replaceState(null, '', next);
}
const cur = () => ws().find((w) => w.key === S.selected);
// A network session: this page runs on another computer than Treeyard and its stacks.
const remote = () => !!S.st?.remote;
const ON_HOST = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const svcHost = () => (ON_HOST ? 'localhost' : location.hostname);
const svcNote = () => (!ON_HOST && !S.st?.network?.ports ? '<span class="note">These links work on the host only: forwarding stack ports is off (see Network).</span>' : '');
const ty = () => S.st?.project.ty ?? 'npx ty';
const repoNames = () => (S.meta?.repos ?? []).map((r) => r.name);
const repoColor = (name) => (name === 'root' ? 'var(--grey)' : REPO_COLORS[Math.max(0, repoNames().indexOf(name)) % REPO_COLORS.length]);
const repoChip = (r) => `<span class="chip"><span class="sq" style="background:${repoColor(r)}"></span>${esc(r)}</span>`;
const isRunning = (w) => w.state === 'running' || w.state === 'busy';
const hasStack = (w) => !!w.stack;
const when = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  const today = new Date();
  return d.toDateString() === today.toDateString() ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
};
const inMinutes = (iso) => {
  const m = Math.round((Date.parse(iso) - Date.now()) / 60000);
  if (m <= 0) return 'soon';
  return m >= 60 ? `in ${Math.floor(m / 60)} h ${m % 60} min` : `in ${m} min`;
};

function toast(msg, opts = {}) {
  const t = $('#toast');
  const text = String(msg).replace(/<[^>]+>/g, '');
  const err = opts.error ?? /fail|can’t|cannot|error|refused|blocked|isn’t|not /i.test(text);
  t.innerHTML = `<span>${msg}</span>${err ? '<button class="ibtn" type="button" aria-label="Dismiss">✕</button>' : ''}`;
  t.hidden = false;
  t.setAttribute('role', err ? 'alert' : 'status');
  clearTimeout(toast.t);
  if (err) t.querySelector('button').onclick = () => (t.hidden = true);
  else toast.t = setTimeout(() => (t.hidden = true), Math.min(8000, Math.max(2600, text.split(/\s+/).length * 320)));
}
const fail = (e) => toast(`${ICON.fail} ${esc(e.message ?? e)}`, { error: true });

async function copy(text, okMsg = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg);
  } catch {
    toast('Select the text and copy it');
  }
}

// ---------- data ----------

async function refresh() {
  try {
    S.st = await get('/api/state');
  } catch (e) {
    S.st = S.st ?? null;
    return renderOffline(e);
  }
  if (!PROJECT && S.st.projectId) PROJECT = S.st.projectId;
  if (!S.meta && !S.st.project.configError) S.meta = await get('/api/new').catch(() => null);
  if (S.selected && !ws().some((w) => w.key === S.selected)) S.selected = null;
  if (!S.selected && !narrow() && ws().length) S.selected = ws()[0].key;
  render(false);
  if (S.view === 'worktrees' && S.selected) loadDetail(S.selected);
}

function detailSig() {
  const w = cur();
  return JSON.stringify([S.view, S.tab, w, w && S.details[w.key], w && S.runs[w.key], S.justCreated, S.views[S.view], S.view === 'pulls' && PL, S.st?.network, S.st?.remote, S.view === 'updates' && S.st?.desktopUpdate]);
}

async function loadDetail(key) {
  try {
    S.details[key] = await get(`/api/workspaces/${encodeURIComponent(key)}`);
    if (S.selected === key && S.view === 'worktrees' && detailSig() !== S.sig) renderDetail();
  } catch {}
}

async function loadView(v) {
  try {
    if (v === 'ports') S.views.ports = await get('/api/ports');
    if (v === 'main') S.views.main = await get('/api/main');
    if (v === 'orphans') S.views.orphans = await get('/api/orphans');
    if (v === 'caches') S.views.caches = await get('/api/caches');
    if (v === 'agents' && !remote()) S.views.agents = await get('/api/agents');
    if (v === 'updates') S.views.updates = await get('/api/updates');
    if (v === 'pulls') S.views.pulls = await get('/api/pulls');
    if (v === 'network') S.views.network = await get('/api/network');
    if (v === 'config' && !remote() && !S.st?.project.configError && !(S.cfg && cfgOps().length)) await loadConfigView();
    if (S.view === v) render();
  } catch (e) {
    fail(e);
  }
}

function renderOffline(e) {
  if (e.data?.noProjects) {
    $('#paneList').innerHTML = `<div class="bar"><h1>Treeyard</h1></div><div class="callout" style="margin:12px 16px"><div class="grow"><b>No projects yet.</b> Add a git repository; Treeyard sets up its <span class="mono">treeyard.config.ts</span> if it has none.</div><button class="btn primary" type="button" id="offAdd">Add project…</button></div>`;
    $('#offAdd').onclick = () => openAddProject();
    return;
  }
  $('#paneList').innerHTML = `<div class="bar"><h1>Treeyard</h1></div><div class="callout err" style="margin:12px 16px">${ICON.orphan}<div class="grow"><b>Can’t reach ty ui.</b> ${esc(e.message)}. Start it again with <span class="mono">ty ui</span>.</div></div>`;
}

// ---------- sidebar ----------

function switchProject(id) {
  PROJECT = id;
  history.replaceState(null, '', `/?project=${encodeURIComponent(id)}`);
  Object.assign(S, { meta: null, cfg: null, selected: null, details: {}, out: {}, cmdOut: {}, prs: {}, views: {}, tab: 'services', view: 'worktrees' });
  refresh();
}

function openProjects(btn) {
  const m = $('#menu');
  const r = btn.getBoundingClientRect();
  const st = S.st;
  const machine = st.mode !== 'project';
  m.innerHTML =
    st.projects
      .map(
        (p) => `<button type="button" data-p="${esc(p.id)}"><span class="logo" style="width:18px;height:18px;border-radius:5px;display:grid;place-items:center;font-size:10px;font-weight:700;background:${p.compatible ? 'var(--accent)' : 'var(--yellow)'};color:var(--accent-fg);flex:none">${esc(p.name[0]?.toUpperCase() ?? '?')}</span><span style="display:grid;min-width:0"><span>${esc(p.name)}${p.compatible ? '' : ' <span class="note" style="color:var(--yellow)">version mismatch</span>'}</span><span class="note" style="overflow-wrap:anywhere">${esc(p.root)}${p.pinned ? ` · ${esc(p.pinned)}` : ''}</span></span>${p.id === st.projectId ? '<span class="kbd">✓</span>' : ''}</button>`,
      )
      .join('') +
    (machine && !st.remote ? '<hr><button type="button" data-p="add">Add or set up a project…</button>' : '') +
    `<div class="note" style="padding:6px 8px;border-top:1px solid var(--line);margin-top:4px">${machine ? `Machine service ${esc(st.machine?.version ?? st.version)} serves every registered project.` : `This is ${esc(st.project.name)}’s own UI. Run <span class="mono">ty service install</span> for one UI across projects.`}</div>`;
  m.hidden = false;
  m.style.top = r.bottom + 4 + 'px';
  m.style.left = r.left + 'px';
  m.style.width = '320px';
  m.querySelectorAll('[data-p]').forEach(
    (b) =>
      (b.onclick = () => {
        m.hidden = true;
        m.style.width = '';
        if (b.dataset.p === 'add') return openAddProject();
        if (b.dataset.p !== st.projectId) switchProject(b.dataset.p);
      }),
  );
}

const AP = { dir: null, det: null, form: null };
/** A port variable for a compose service: UPPER_CASE, never starting with a digit, unique among `used`. */
const envName = (svc, i, used) => {
  const stem = svc.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'SVC';
  const base = `${/^\d/.test(stem) ? 'S' + stem : stem}_PORT${i ? '_' + (i + 1) : ''}`;
  let n = base;
  for (let k = 2; used.has(n); k++) n = `${base}_${k}`;
  used.add(n);
  return n;
};

function apShell(title, body, foot) {
  modal(`<div class="mh">${title}</div><div class="mb">${body}</div><div class="mf"><span class="sp"></span>${foot}</div>`);
  $('#rmBox').style.width = 'min(860px, 100%)';
}

/** Add project: browse to a folder, then add its config or set Treeyard up in it. */
async function openAddProject(dir) {
  let l;
  try {
    l = await get(`/api/fs/list${dir ? `?dir=${encodeURIComponent(dir)}` : ''}`);
  } catch (e) {
    return fail(e);
  }
  AP.dir = l.dir;
  apShell(
    'Add project',
    `<div class="ap-path"><button class="btn" type="button" id="apUp" ${l.parent ? '' : 'disabled'} aria-label="Parent folder">↑</button><input class="nw-in mono" id="apPath" value="${esc(l.dir)}" spellcheck="false" aria-label="Folder"><button class="btn" type="button" id="apGo">Open</button></div>
    <div class="ap-list" role="list">${
      l.entries.length
        ? l.entries
            .map(
              (e) => `<button type="button" data-dir="${esc(e.path)}"><svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" style="color:var(--muted)"><path d="M2 4.5h4l1.5 1.5H14v6.5H2z"/></svg><span class="grow">${esc(e.name)}</span>${e.config ? '<span class="chip">treeyard</span>' : ''}${e.git ? '<span class="chip">git</span>' : ''}</button>`,
            )
            .join('')
        : '<div class="note" style="padding:10px">No folders here.</div>'
    }${l.truncated ? '<div class="note" style="padding:6px 10px">Showing the first 500 folders.</div>' : ''}</div>
    <div class="note">Choose the main checkout of a git repository. A folder with <span class="mono">treeyard.config.ts</span> is added as it is; any other folder gets a config set up from its submodules and compose files. CLI <span class="mono">ty project add &lt;path&gt;</span></div>`,
    `<button class="btn" type="button" id="mClose">Cancel</button><button class="btn primary" type="button" id="apPick">Use this folder</button>`,
  );
  $('#apUp').onclick = () => openAddProject(l.parent);
  $('#apGo').onclick = () => openAddProject($('#apPath').value.trim());
  $('#apPath').addEventListener('keydown', (e) => e.key === 'Enter' && openAddProject($('#apPath').value.trim()));
  $('#rmBox').querySelectorAll('[data-dir]').forEach((b) => (b.onclick = () => openAddProject(b.dataset.dir)));
  $('#apPick').onclick = () => apDetect($('#apPath').value.trim() || l.dir);
}

async function apDetect(dir) {
  let det;
  try {
    det = await get(`/api/projects/detect?dir=${encodeURIComponent(dir)}`);
  } catch (e) {
    return fail(e);
  }
  AP.det = det;
  if (det.hasConfig) {
    apShell(
      'Add project',
      `<div class="prop" style="grid-template-columns:70px minmax(0,1fr)"><span class="k">Folder</span><span class="v mono">${esc(det.root)}</span></div>
      <div class="callout warn">${WARN}<div class="grow"><b>This folder already has ${esc(det.hasConfig.split('/').pop())}.</b> Adding the project loads that file, which is code and runs on this computer. Add only projects you trust; Treeyard still asks before it runs their hooks.</div></div>`,
      `<button class="btn" type="button" id="apBack">Back</button><button class="btn primary" type="button" id="apAdd">Add project</button>`,
    );
    $('#apBack').onclick = () => openAddProject(det.root);
    $('#apAdd').onclick = async () => {
      try {
        const e = await post('/api/projects', { path: det.root });
        $('#rmScrim').hidden = true;
        toast(`${ICON.ok} Added ${esc(e.name)}`);
        switchProject(e.id);
      } catch (err) {
        fail(err);
      }
    };
    return;
  }
  let off = 0;
  const used = new Set();
  AP.form = {
    name: det.name,
    base: det.base,
    tracker: '',
    repos: det.repos.map((r) => ({ ...r, on: r.initialized, base: '' })),
    files: det.composeFiles.join(', '),
    services: det.services.map((s) => ({
      name: s.name,
      on: true,
      ports: s.published.slice(0, 3).map((p, i) => ({ env: envName(s.name, i, used), offset: ++off, target: p })),
      http: '',
      memory: '',
      by: s.repo ?? '@optional',
    })),
  };
  apSetupForm();
}

function apSetupForm() {
  const det = AP.det;
  const f = AP.form;
  // A service started by a repo that's unticked (or renamed away) is opt-in, and the select says so.
  for (const s of f.services) if (s.by !== '@optional' && !f.repos.some((r) => r.on && r.name === s.by)) s.by = '@optional';
  const repoOpts = (by) => f.repos.filter((r) => r.on).map((r) => `<option value="${esc(r.name)}" ${by === r.name ? 'selected' : ''}>${esc(r.name)}</option>`).join('') + `<option value="@optional" ${by === '@optional' ? 'selected' : ''}>opt-in per workspace</option>`;
  apShell(
    'Set up a new project',
    `<div class="note">No <span class="mono">treeyard.config.ts</span> in <span class="mono">${esc(det.root)}</span> yet. Treeyard read the folder without running anything; check what it found and adjust.</div>
    ${det.warnings.map((w) => `<div class="callout warn">${WARN}<div class="grow">${esc(w)}</div></div>`).join('')}
    <div class="cf-grid">
      ${cfField('Name', 'Lowercase letters, digits and dashes', `<input class="nw-in mono" id="apName" value="${esc(f.name)}" spellcheck="false">`)}
      ${cfField('Base branch', 'New branches start here', `<input class="nw-in mono" id="apBase" value="${esc(f.base)}" list="apBases" spellcheck="false"><datalist id="apBases">${det.bases.map((b) => `<option value="${esc(b)}">`).join('')}</datalist>`)}
      ${cfField('Ticket link', 'Optional; <span class="mono">{key}</span> is the workspace key', `<input class="nw-in" id="apTracker" value="${esc(f.tracker)}" placeholder="https://tracker.example.com/browse/{key}" spellcheck="false">`)}
      ${cfField('Compose files', det.composeFiles.length ? 'Found in the folder' : 'None found; leave empty for worktrees without a stack', `<input class="nw-in mono" id="apFiles" value="${esc(f.files)}" placeholder="docker-compose.yml" spellcheck="false">`)}
    </div>
    <div class="sect"><h3>Repos</h3>${
      f.repos.length
        ? `<div class="tablewrap"><table class="table cf-table"><thead><tr><th></th><th>Name</th><th>Path</th><th>Base</th></tr></thead><tbody>${f.repos
            .map((r, i) => `<tr><td><input type="checkbox" data-apr="${i}" ${r.on ? 'checked' : ''} aria-label="Include ${esc(r.name)}"></td><td><input class="nw-in mono" data-aprn="${i}" value="${esc(r.name)}"></td><td class="mono">${esc(r.path)}${r.initialized ? '' : ' <span class="note">not checked out</span>'}</td><td><input class="nw-in mono" data-aprb="${i}" value="${esc(r.base)}" placeholder="${esc(f.base)}"></td></tr>`)
            .join('')}</tbody></table></div>`
        : '<div class="note">No submodules: workspaces get a worktree of the root repo. Add nested repos later in Project settings.</div>'
    }</div>
    <div class="sect"><h3>Services</h3>${
      f.services.length
        ? `<div class="tablewrap"><table class="table cf-table"><thead><tr><th></th><th>Service</th><th>Ports (env = offset)</th><th>Link</th><th>Started by</th><th>Memory GB</th></tr></thead><tbody>${f.services
            .map(
              (s, i) => `<tr><td><input type="checkbox" data-aps="${i}" ${s.on ? 'checked' : ''} aria-label="Include ${esc(s.name)}"></td><td class="mono">${esc(s.name)}</td>
              <td><input class="nw-in mono" data-app="${i}" value="${esc(s.ports.map((p) => `${p.env}=${p.offset}`).join(', '))}" placeholder="none"></td>
              <td><select class="nw-in" data-aph="${i}"><option value="">—</option>${s.ports.map((p) => `<option ${s.http === p.env ? 'selected' : ''}>${esc(p.env)}</option>`).join('')}</select></td>
              <td><select class="nw-in" data-apb="${i}">${repoOpts(s.by)}</select></td>
              <td><input class="nw-in" data-apm="${i}" type="number" min="0" step="0.05" value="${esc(s.memory)}" style="width:70px"></td></tr>`,
            )
            .join('')}</tbody></table></div>
          <div class="note">Each port gets its own host port per workspace: the block start plus its offset. A service starts when a workspace includes the repo that turns it on; services nobody turns on are opt-in in the New workspace form.</div>`
        : '<div class="note">No compose services found.</div>'
    }</div>`,
    `<button class="btn" type="button" id="apBack">Back</button><button class="btn primary" type="button" id="apCreate">Create config and add project</button>`,
  );
  const bind = (sel, fn, ev = 'input') => $('#rmBox').querySelectorAll(sel).forEach((el) => el.addEventListener(ev, () => fn(el)));
  bind('#apName', (el) => (f.name = el.value.trim()));
  bind('#apBase', (el) => (f.base = el.value.trim()));
  bind('#apTracker', (el) => (f.tracker = el.value.trim()));
  bind('#apFiles', (el) => (f.files = el.value));
  bind('[data-apr]', (el) => ((f.repos[el.dataset.apr].on = el.checked), apSetupForm()), 'change');
  bind('[data-aprn]', (el) => {
    const r = f.repos[el.dataset.aprn];
    const name = el.value.trim();
    for (const s of f.services) if (s.by === r.name) s.by = name;
    r.name = name;
  });
  bind('[data-aprn]', () => apSetupForm(), 'change');
  bind('[data-aprb]', (el) => (f.repos[el.dataset.aprb].base = el.value.trim()));
  bind('[data-aps]', (el) => (f.services[el.dataset.aps].on = el.checked), 'change');
  bind(
    '[data-app]',
    (el) => {
      const s = f.services[el.dataset.app];
      s.ports = Object.entries(parsePorts(el.value)).map(([env, offset]) => ({ env, offset }));
      if (!s.ports.some((p) => p.env === s.http)) s.http = '';
      apSetupForm();
    },
    'change',
  );
  bind('[data-aph]', (el) => (f.services[el.dataset.aph].http = el.value), 'change');
  bind('[data-apb]', (el) => (f.services[el.dataset.apb].by = el.value), 'change');
  bind('[data-apm]', (el) => (f.services[el.dataset.apm].memory = el.value));
  $('#apBack').onclick = () => openAddProject(det.root);
  $('#apCreate').onclick = apCreate;
}

function apConfig() {
  const f = AP.form;
  const repos = f.repos.filter((r) => r.on);
  const svcs = f.services.filter((s) => s.on);
  const files = parseList(f.files);
  const config = { name: f.name, base: f.base || undefined, tracker: f.tracker || undefined };
  config.repos = Object.fromEntries(repos.map((r) => [r.name, { path: r.path, base: r.base || undefined, services: svcs.filter((s) => s.by === r.name).map((s) => s.name) }]));
  if (files.length)
    config.compose = {
      files,
      services: Object.fromEntries(
        svcs.map((s) => [
          s.name,
          {
            ports: s.ports.length ? Object.fromEntries(s.ports.map((p) => [p.env, p.offset])) : undefined,
            http: s.http || undefined,
            memory: s.memory === '' ? undefined : Number(s.memory),
            optional: s.by === '@optional' || !repos.some((r) => r.name === s.by) ? s.name : undefined,
          },
        ]),
      ),
    };
  return config;
}

async function apCreate() {
  try {
    const e = await post('/api/projects/setup', { path: AP.det.root, config: apConfig() });
    $('#rmScrim').hidden = true;
    toast(`${ICON.ok} Wrote treeyard.config.ts and added ${esc(e.name)}; review it in Project settings and commit it`);
    switchProject(e.id);
  } catch (err) {
    fail(err);
  }
}

function renderSide() {
  const st = S.st;
  if (st.remote && S.view === 'agents') S.view = 'worktrees';
  const agentsNav = $('.nav[data-view="agents"]');
  if (agentsNav) agentsNav.hidden = !!st.remote;
  document.querySelectorAll('.nav[data-view]').forEach((b) => b.setAttribute('aria-current', b.dataset.view === S.view ? 'page' : 'false'));
  $('#projName').textContent = st.project.name;
  $('#projMode').textContent = st.mode !== 'project' ? `${st.projects.length} project${st.projects.length === 1 ? '' : 's'}` : '';
  $('#projMode').hidden = st.mode === 'project';
  $('#projLogo').textContent = st.project.name[0]?.toUpperCase() ?? 'T';
  $('#mProj').textContent = st.project.name;
  $('#nProj').textContent = st.project.name;
  $('#cWt').textContent = ws().length;
  $('#cOrph').textContent = st.orphans || '';
  $('#cUpd').textContent = st.desktopUpdate?.status === 'ready' ? 'Restart' : st.update?.newer ? '1 new' : '';
  $('#cPorts').textContent = ws().filter((w) => w.block).length ? `${ws().filter((w) => w.block).length} blocks` : '';
  const caches = S.views.caches?.rows;
  $('#cCache').textContent = caches ? `${GB(caches.reduce((a, c) => a + c.size, 0))} GB` : '';
  const m = st.memory;
  const lim = st.limits;
  if (m.limit) {
    $('#memTxt').textContent = `${GB(m.used)} / ${GB(m.limit)} GB`;
    $('#memBar').style.width = Math.min(100, (m.used / m.limit) * 100) + '%';
    $('#memBar').className = m.used / m.limit > 0.75 ? 'hot' : '';
    const per = lim?.memoryPerStack ?? 2;
    const room = Math.max(0, Math.floor((m.limit - m.used) / 1024 ** 3 / per));
    const running = ws().filter(isRunning).length;
    $('#memNote').textContent = `Room for about ${room} more stack${room === 1 ? '' : 's'} · ${running} of ${lim?.maxRunning ?? 3} stacks running`;
  } else {
    $('#memTxt').textContent = '—';
    $('#memBar').style.width = '0';
    $('#memNote').textContent = 'Docker memory unknown';
  }
  const line = !st.docker.ok ? ['var(--red)', 'Docker isn’t running'] : st.registryError ? ['var(--yellow)', `Treeyard ${st.version} · version mismatch`] : st.project.configError ? ['var(--red)', 'treeyard.config has an error'] : ['var(--green)', `Treeyard ${st.version} · ${st.mode === 'desktop' ? 'desktop app' : st.mode === 'machine' ? 'machine service' : 'project install'}${st.remote ? ' · network session' : ''}`];
  $('#svcLine').innerHTML = `<span style="width:6px;height:6px;border-radius:50%;background:${line[0]};flex:none"></span>${esc(line[1])}`;
}

// ---------- list pane ----------

function banners() {
  const st = S.st;
  const items = [];
  if (!st.docker.ok) items.push(['err', `<b>Docker isn’t running.</b> Stacks can’t start or report status. Start Docker Desktop, OrbStack or Colima; Treeyard reconnects on its own.`, '']);
  const me = st.projects?.find((p) => p.id === st.projectId);
  if (me && !me.compatible) items.push(['warn', `<b>Version mismatch.</b> ${esc(st.project.name)} pins treeyard ${esc(me.pinned)}, outside this machine service’s ${esc(st.version)}. You can look, but changes are off; run <span class="mono">ty ui</span> in the project to use its own copy, or update one side.`, '']);
  if (st.registryError) items.push(['err', `<b>Version mismatch.</b> ${esc(st.registryError)}. Existing stacks keep running; update this project’s treeyard to manage them.`, '']);
  if (st.project.configError) items.push(['err', `<b>treeyard.config.ts doesn’t load:</b> <span class="mono">${esc(st.project.configError)}</span>. Existing stacks keep running; creating workspaces is off until it’s fixed.`, '<button class="btn" type="button" id="reloadCfg">Reload</button>']);
  return items;
}

function renderList() {
  const p = $('#paneList');
  p.classList.toggle('has-detail', !!S.selected && S.view === 'worktrees');
  if (S.view === 'worktrees') {
    const groups = [['running', 'Running'], ['busy', 'Working'], ['stopped', 'Stopped'], ['none', 'No stack'], ['failed', 'Unfinished'], ['removing', 'Removal unfinished']];
    const rows = groups
      .map(([st, lab]) => {
        const items = ws().filter((w) => w.state === st);
        if (!items.length) return '';
        return (
          `<div class="ghead">${ICON[st]} ${lab} <span class="n">${items.length}</span></div>` +
          items
            .map(
              (w) => `
          <button class="row row2" type="button" data-key="${esc(w.key)}" aria-current="${w.key === S.selected}" title="${esc(w.title)}"
            aria-label="${esc(w.key)}: ${esc(w.title)}. ${LABEL[w.state]}${w.lastTest ? '. Last test ' + esc(w.lastTest.summary) : ''}. Repos: ${esc(w.repos.map((r) => r.name).join(', ') || 'root only')}">
            <span class="si">${ICON[w.state]}</span>
            <span class="l1"><span class="id">${esc(w.key)}</span>${w.repos.map((r) => `<span class="rb"><span class="dot" style="background:${repoColor(r.name)}"></span>${esc(r.name)}</span>`).join('')}<span style="flex:1"></span>${w.lastTest ? `<span class="lt">${w.lastTest.ok ? ICON.ok : ICON.fail}</span>` : ''}</span>
            <span class="t">${esc(w.title)}</span>
          </button>`,
            )
            .join('')
        );
      })
      .join('');
    p.innerHTML = `<div class="bar"><h1>Workspaces</h1><span class="sp"></span>
      <button class="ibtn" type="button" id="newBtn" title="New workspace (C)" aria-label="New workspace" aria-keyshortcuts="C" ${S.st.project.configError ? 'disabled' : ''}>${ICON.plus}<span class="kbd">C</span></button></div>
      <div class="scroll">${rows || `<div class="empty" style="height:auto;padding:40px 24px">No workspaces yet.<br><button class="btn primary" type="button" id="emptyNew" style="margin-top:12px">New workspace</button><div class="cli" style="justify-content:center;margin-top:10px">CLI <code>${esc(ty())} add &lt;KEY&gt; &lt;repo&gt;=&lt;branch&gt;</code></div></div>`}</div>`;
    p.querySelectorAll('.row').forEach((b) => (b.onclick = () => select(b.dataset.key)));
    $('#newBtn').onclick = openNew;
    const en = $('#emptyNew');
    if (en) en.onclick = openNew;
    const sc = $('.scroll', p);
    const items = banners();
    const t = S.st.trust;
    if (t && !t.trusted) items.push(['warn', `<b>${t.firstTime ? 'Review the project’s hooks and compose files' : 'Hooks or compose files changed'}.</b> They won’t run until you review them${remote() ? ' in Treeyard on the host' : ''}.`, '<button class="btn" type="button" id="trustBtn">Review</button>']);
    if (S.st.merged.length) items.push(['ok', `<b>${esc(S.st.merged.join(', '))}</b>: branches merged or deleted on origin.`, '<button class="btn" type="button" id="mergedRm">Remove…</button>']);
    const sug = S.st.agents?.suggestion ?? [];
    if (sug.length) items.push(['ok', `<b>Use Treeyard from ${esc(agentNames(sug))}.</b> Your AI agents can then create workspaces, run tests in them and clean up.`, '<div class="attn-a"><button class="btn" type="button" id="agNo">Not now</button><button class="btn primary" type="button" id="agYes">Set up</button></div>']);
    for (const k of S.st.failed) items.push(['err', `<b>${esc(k)}</b> didn’t finish. Retry or roll back.`, `<button class="btn" type="button" data-goto="${esc(k)}">Show</button>`]);
    for (const r of S.st.rolledBack ?? [])
      items.push(['err', `<b>${esc(r.key)}</b>: creating it failed${r.step ? ` at “${esc(r.step)}”` : ''} and was rolled back. ${r.error ? `<span class="mono">${esc(r.error)}</span>` : ''}`, `<div class="attn-a"><button class="btn" type="button" data-rbdismiss="${esc(r.key)}">Dismiss</button><button class="btn" type="button" data-rblog="${esc(r.key)}">Log</button></div>`]);
    if (items.length)
      sc.insertAdjacentHTML(
        'afterbegin',
        `<section class="attn" aria-label="Needs attention"><div class="attn-h">Needs attention <span class="muted">${items.length}</span></div>
      ${items.map(([k, t, a]) => `<div class="attn-i">${k === 'ok' ? ICON.ok : k === 'warn' ? WARN : ICON.orphan}<div>${t}</div>${a}</div>`).join('')}</section>`,
      );
    const mr = $('#mergedRm');
    if (mr) mr.onclick = () => openRemove(S.st.merged[0]);
    const tb = $('#trustBtn');
    if (tb) tb.onclick = () => openTrust();
    const rc = $('#reloadCfg');
    if (rc) rc.onclick = reloadConfig;
    const ay = $('#agYes');
    if (ay) ay.onclick = () => setUpAgents(sug.map((x) => x.id));
    const an = $('#agNo');
    if (an)
      an.onclick = async () => {
        await post('/api/agents/dismiss', { ids: sug.map((x) => x.id) }).catch(fail);
        S.st.agents.suggestion = [];
        render();
      };
    sc.querySelectorAll('[data-goto]').forEach((b) => (b.onclick = () => select(b.dataset.goto)));
    sc.querySelectorAll('[data-rblog]').forEach((b) => (b.onclick = () => openRolledBackLog(b.dataset.rblog)));
    sc.querySelectorAll('[data-rbdismiss]').forEach(
      (b) =>
        (b.onclick = async () => {
          await post(`/api/workspaces/${encodeURIComponent(b.dataset.rbdismiss)}/dismiss`, {}).catch(fail);
          await refresh();
        }),
    );
    return;
  }
  const head = (t) => `<div class="bar"><h1>${t}</h1></div>`;
  const banner = banners()
    .map(([k, t]) => `<div class="callout ${k === 'warn' ? 'warn' : 'err'}" style="margin:12px 16px">${ICON.orphan}<div class="grow">${t}</div></div>`)
    .join('');
  if (S.view === 'ports') {
    const v = S.views.ports;
    p.innerHTML = `${head('Ports')}<div class="scroll" style="padding:16px;display:grid;gap:12px;align-content:start">${banner}
      <p class="muted" style="margin:0">Each workspace gets a block of 100 ports below 32768, outside Linux’s ephemeral range (32768–60999).</p><details class="more"><summary>How ports are assigned</summary><p class="muted">Blocks are reserved in a locked registry shared by every project on this machine; the real check is the bind when a service starts, and on failure Treeyard takes the next free port in the block.</p></details>
      <div class="tablewrap"><table class="table"><thead><tr><th>Range</th><th>Owner</th></tr></thead><tbody>
        ${v?.main.services.length ? `<tr><td class="mono">${esc(v.main.services.flatMap((s) => s.ports).sort((a, b) => a - b).join(', ') || '—')}</td><td>Main stack (fixed ports)</td></tr>` : ''}
        ${(v?.blocks ?? []).map((b) => `<tr><td class="mono">${b.lo}–${b.hi}</td><td>${b.project === S.st.project.name ? esc(b.owner) : `<span class="muted">${esc(b.project)} · ${esc(b.owner)}</span>`}</td></tr>`).join('')}
      </tbody></table></div>
      <p class="muted" style="margin:0">Every published port binds 127.0.0.1, because test databases use known passwords.</p><details class="more"><summary>When a port is taken</summary><p class="muted">When a bind fails, Treeyard takes the next free port in the block, re-renders the generated config and restarts what uses it. <span class="mono">lsof</span> (macOS) and <span class="mono">ss</span> (Linux) show who holds a port; Treeyard never stops it.</p></details></div>`;
  } else if (S.view === 'main') {
    p.innerHTML = `${head('Main stack')}<div class="scroll" style="padding:16px">${banner}<p class="muted" style="margin:0">The main checkout runs on its own fixed ports and is still managed with <span class="mono">docker compose</span>. Treeyard only reads it, so it can show its ports and keep workspace ports away from them.</p></div>`;
  } else if (S.view === 'updates') {
    const s = S.st.settings;
    p.innerHTML = `${head('Updates')}<div class="scroll" style="padding:16px;display:grid;gap:14px;align-content:start">${banner}
      <div class="prop" style="grid-template-columns:minmax(0,1fr) auto"><span>Install mode</span><span class="chip">${S.st.mode === 'desktop' ? 'Desktop app' : S.st.mode === 'machine' ? 'Machine service' : 'Project'}</span></div>
      <p class="muted" style="margin:0">${S.st.mode === 'desktop' ? 'Treeyard runs as a desktop app for every registered project. New versions download in the background from the GitHub releases and install when you restart it.' : S.st.mode === 'machine' ? 'Treeyard runs as a machine service for every registered project. It installs new versions next to the current one, checks their health before switching, and keeps the old one for rollback.' : 'Treeyard is a dev dependency of this project, pinned in <span class="mono">package.json</span>, so everyone runs the same version. Updating changes the project files; you commit that like any other change.'}</p>
      <div class="prop" style="grid-template-columns:minmax(0,1fr) auto"><span>Check for updates<div class="note">${S.st.mode === 'desktop' ? 'Asks GitHub for the newest release; never sends project names or paths' : 'Sends only the package name to your npm registry; never project names or paths'}</div></span><button class="switch" type="button" role="switch" id="uCheck" aria-checked="${s.updateCheck}" aria-label="Check for updates"></button></div>
      <div class="prop" style="grid-template-columns:minmax(0,1fr) auto"><span>Channel</span><span class="seg" role="group" aria-label="Channel"><button type="button" data-ch="stable" aria-pressed="${s.channel === 'stable'}">Stable</button><button type="button" data-ch="beta" aria-pressed="${s.channel === 'beta'}">Beta</button></span></div>
      <div class="prop" style="grid-template-columns:minmax(0,1fr) auto"><span>Install patch releases automatically<div class="note">${S.st.mode === 'machine' ? 'Patch releases only, never younger than 3 days, and only while nothing runs; minor and major versions always ask' : S.st.mode === 'desktop' ? 'The desktop app downloads every update in the background while update checks are on, and installs it when you restart' : 'Not available in a project: the version is pinned with the project'}</div></span><button class="switch" type="button" role="switch" id="uAuto" aria-checked="${S.st.mode === 'machine' && !!s.autoUpdate}" aria-label="Install patch releases automatically" ${S.st.mode === 'machine' ? '' : 'disabled'}></button></div>
      <p class="note" style="margin:0">Settings live in <span class="mono">~/.treeyard/config.json</span>.</p>
      ${S.st.machine?.history?.length ? `<div class="sect"><h3>History</h3><div class="files">${S.st.machine.history.map((h) => `<div><span class="mono" style="width:56px">${esc(h.version)}</span><span class="muted">${esc(new Date(h.at).toLocaleDateString())} · ${esc(h.status)}</span></div>`).join('')}</div></div>` : ''}</div>`;
    const ua = $('#uAuto');
    if (ua)
      ua.onclick = async () => {
        if (S.st.mode !== 'machine') return;
        await post('/api/settings', { autoUpdate: !S.st.settings.autoUpdate }).catch(fail);
        refresh();
      };
    p.querySelectorAll('[data-ch]').forEach(
      (b) =>
        (b.onclick = async () => {
          await post('/api/settings', { channel: b.dataset.ch }).catch(fail);
          toast(b.dataset.ch === 'beta' ? 'Beta channel: you get pre-releases first' : 'Stable channel');
          await refresh();
          loadView('updates');
        }),
    );
    $('#uCheck').onclick = async () => {
      const on = !S.st.settings.updateCheck;
      await post('/api/settings', { updateCheck: on }).catch(fail);
      toast(on ? 'Update checks on' : `Update checks off; check by hand with <span class="mono">${esc(ty())} update --check</span>`);
      refresh();
    };
  } else if (S.view === 'pulls') {
    renderPullsList(p, head, banner);
  } else if (S.view === 'network') {
    renderNetworkList(p, head, banner);
  } else if (S.view === 'config') {
    renderConfigList(p, head, banner);
  } else if (S.view === 'agents') {
    const v = S.views.agents;
    p.innerHTML = `${head('AI agents')}<div class="scroll" style="padding:16px;display:grid;gap:12px;align-content:start">${banner}
      <p class="muted" style="margin:0">AI agents such as Claude Code, Codex and Cursor can use Treeyard as an MCP server: create a workspace for a task, run its tests against its own stack, read logs and remove it. Everything stays on this computer.</p>
      ${v?.note ? `<div class="callout warn">${WARN}<div class="grow">${esc(v.note)}</div></div>` : ''}
      <details class="more"><summary>What agents can do</summary><p class="muted">List, plan, create and remove workspaces; read a workspace’s folders, branches, ports and URLs; start and stop its stack; run its tests, checks and named commands; read its logs and diff. Agents can’t trust a project’s hooks: a project you haven’t reviewed asks you to run <span class="mono">${esc(ty())} trust</span> first. Removal refuses uncommitted changes and keeps branches.</p></details>
      ${v?.command ? `<div class="prop" style="grid-template-columns:minmax(0,1fr)"><span>Agents start<div class="note mono" style="overflow-wrap:anywhere">${esc(v.command)}</div></span></div>` : ''}</div>`;
  } else if (S.view === 'caches') {
    const enabled = S.views.caches?.enabled ?? true;
    p.innerHTML = `${head('Caches')}<div class="scroll" style="padding:16px;display:grid;gap:12px;align-content:start">${banner}
      <p class="muted" style="margin:0">New stacks reuse service images built from the same inputs, and restore seeded data from snapshots taken after seeding.</p><details class="more"><summary>How caches stay correct</summary><p class="muted">Each image is tagged by a hash of its Dockerfile, input files, base image digest and platform; each snapshot by the service image, its input files (migrations, seeders) and the seed command. A branch that changes one gets a fresh build instead of stale data. Databases are restored into each stack, never shared live.</p></details>
      <div class="prop" style="grid-template-columns:minmax(0,1fr) auto"><span>Reuse caches for new stacks<div class="note">Set by <span class="mono">cache</span> in treeyard.config.ts</div></span><span class="chip">${enabled ? 'On' : 'Off'}</span></div>
      <p class="muted" style="margin:0">Turn caches off for one stack in its Caches tab, for this project in <span class="mono">treeyard.config.ts</span>, or for one command with <span class="mono">--no-cache</span>.</p></div>`;
  } else {
    const list = S.views.orphans ?? [];
    p.innerHTML = `${head('Orphaned')}<div class="scroll">${banner}${list.length ? list.map((o) => `<div class="row" style="grid-template-columns:16px minmax(0,1fr)">${ICON.orphan}<span class="t mono">${esc(o.composeProject)}</span></div>`).join('') : '<div class="empty">No orphaned stacks.</div>'}</div>`;
  }
}

// ---------- detail ----------

function renderDetail() {
  S.sig = detailSig();
  const d = $('#paneDetail');
  if (S.logES && (S.view !== 'worktrees' || S.tab !== 'logs')) {
    S.logES.close();
    S.logES = null;
  }
  if (S.view === 'ports') return renderPortsDetail();
  if (S.view === 'config') return renderConfigDetail();
  if (S.view === 'main') {
    const v = S.views.main;
    d.innerHTML = `<div class="main"><div class="bar"><div class="crumbs"><b>Main stack</b> <span class="mono">${esc(v?.project ?? '')}</span></div></div><div class="content">${
      v?.services.length
        ? `<div class="tablewrap"><table class="table"><thead><tr><th>Service</th><th>Port</th><th>State</th></tr></thead><tbody>${v.services.map((s) => `<tr><td>${esc(s.service)}</td><td class="mono">${esc(s.ports.join(', ') || '—')}</td><td class="muted">${esc(s.state)}</td></tr>`).join('')}</tbody></table></div>`
        : `<div class="empty" style="height:auto">No main stack is running under the compose project “${esc(v?.project ?? '')}”. Set <span class="mono">compose.mainProject</span> in treeyard.config.ts if it uses another name.</div>`
    }</div></div>`;
    return;
  }
  if (S.view === 'updates') return renderUpdatesDetail();
  if (S.view === 'caches') return renderCachesDetail();
  if (S.view === 'agents') return renderAgentsDetail();
  if (S.view === 'orphans') return renderOrphansDetail();
  if (S.view === 'pulls') return renderPullsDetail();
  if (S.view === 'network') return renderNetworkDetail();
  const w = cur();
  if (!w) {
    d.innerHTML = `<div class="empty">${ws().length ? 'Select a workspace' : 'Create a workspace to start'}</div>`;
    return;
  }
  const det = S.details[w.key] ?? w;
  const running = isRunning(w);
  const stack = hasStack(w);
  const unfinished = w.state === 'failed' || w.state === 'removing';
  const hasCommands = (det.env?.run ?? []).length > 0;
  const tabs = stack ? ['services', 'tests', 'commands', 'logs', 'caches', 'changes'] : ['services', ...(hasCommands ? ['commands'] : []), 'changes'];
  if (!tabs.includes(S.tab)) S.tab = 'services';
  const run = S.runs[w.key];
  const testable = !!S.meta && w.services.some((s) => s.runtime === 'docker');
  const block = w.block ? `${w.block.lo}–${w.block.hi}` : 'internal only';
  const memB = S.st.memory.perStack[w.stack] ?? 0;
  d.innerHTML = `
    <div class="main">
      <div class="bar">
        <button class="ibtn" type="button" id="backBtn" title="Back" aria-label="Back" style="display:none">←</button>
        <div class="crumbs"><span>Workspaces</span><span>›</span><b>${esc(w.key)}</b></div><span class="sp"></span>
        ${stack && !unfinished ? (running ? `<button class="btn" type="button" data-act="stop" ${w.state === 'busy' ? 'disabled' : ''}>Stop</button>` : `<button class="btn" type="button" data-act="start">Start</button>`) : ''}
        ${stack && !unfinished ? (run ? '<button class="btn" type="button" data-act="cancelrun">Cancel run</button>' : `<button class="btn primary" type="button" data-act="test" title="Run tests (T)" aria-keyshortcuts="T" ${running && testable ? '' : 'disabled'}>Run tests</button>`) : ''}
        <button class="btn" type="button" id="vscBtn" title="${remote() ? 'VS Code opens on the host only' : 'Open in VS Code (E)'}" aria-keyshortcuts="E" ${w.state === 'removing' || remote() ? 'disabled' : ''}>${ICON.vsc}VS Code</button>
        <button class="ibtn" type="button" id="moreBtn" aria-label="More actions" aria-haspopup="menu">${ICON.more}</button>
      </div>
      <div class="content">
        <div><h2 class="title">${esc(w.title)}</h2><div class="sub mono">${esc([w.root, ...w.repos].map((r) => r.branch ?? `${r.name} detached`).join(' · '))}</div></div>
        ${unfinished ? unfinishedCallout(w, det) : ''}
        ${S.justCreated?.k === w.key ? `<div class="callout ready">${ICON.ok}<div class="grow"><b>${esc(w.key)} is ready</b> <span class="muted">in ${S.justCreated.secs} s</span>. Where to next?
          <div class="acts"><button class="btn primary" type="button" id="rdyCode">Open in VS Code</button>${stack && testable ? '<button class="btn" type="button" id="rdyTest">Run tests</button>' : ''}<button class="btn" type="button" id="rdyEnv">Copy environment</button></div></div>
          <button class="ibtn" type="button" id="rdyX" aria-label="Dismiss">✕</button></div>` : ''}
        <div class="tabs" role="tablist" aria-label="Workspace sections">${tabs.map((t) => `<button class="tab" role="tab" type="button" id="tab-${t}" data-tab="${t}" aria-controls="tabBody" aria-selected="${t === S.tab}" tabindex="${t === S.tab ? 0 : -1}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div>
        <div id="tabBody" class="sect" role="tabpanel" aria-labelledby="tab-${S.tab}" style="gap:14px"></div>
      </div>
    </div>
    <aside class="props" aria-label="Properties">
      <div class="pgrp"><h4>Status</h4>
        <div class="prop"><span class="k">State</span><span class="v">${ICON[w.state]} ${LABEL[w.state]}</span></div>
        <div class="prop"><span class="k">Last test</span><span class="v">${w.lastTest ? `${w.lastTest.ok ? ICON.ok : ICON.fail} ${esc(w.lastTest.summary)} <span class="muted">${when(w.lastTest.at)}</span>` : '<span class="muted">Not run yet</span>'}</span></div>
        ${w.idleStopAt ? `<div class="prop"><span class="k">Idle stop</span><span class="v muted" title="Stops after ${S.st.limits?.idleStopMinutes ?? 120} min without activity">${inMinutes(w.idleStopAt)}</span></div>` : ''}
      </div>
      ${stack ? `<div class="pgrp"><h4>Stack</h4>
        <div class="prop"><span class="k">Name</span><span class="v mono">${esc(w.stack)}</span></div>
        <div class="prop"><span class="k">Ports</span><span class="v mono">${block}</span></div>
        <div class="prop"><span class="k">Memory</span><span class="v">${running && memB ? MEM(memB) : '—'}</span></div>
        <div class="prop"><span class="k">Disk</span><span class="v">${(() => { const dk = S.st.disk?.[w.key]; return dk ? `${MEM(dk.folder + dk.volumes)} <span class="muted">+ shared images</span>` : '<span class="muted">measuring…</span>'; })()}</span></div>
        <div class="prop"><span class="k">Caches</span><span class="v"><button class="link" type="button" id="shLink">${w.cache ? 'Images reused' : 'Built for this workspace'}</button></span></div>
        ${S.meta?.debug && !remote() ? `<div class="prop"><span class="k">Debug</span><span class="v"><button class="btn sm" type="button" id="dbgBtn">Write attach config</button></span></div>` : ''}
      </div>` : ''}
      <div class="pgrp"><h4>Branches<span style="margin-left:auto;display:flex;gap:6px"><button class="btn sm" type="button" id="pullBtn" title="Fast-forward each branch to what was pushed">Pull</button><button class="btn sm" type="button" id="fetchBtn">Fetch</button></span></h4>
        ${[det.root, ...det.repos]
          .map(
            (r) => `<div class="prop" style="align-items:start"><span class="k">${repoChip(r.name)}</span><span class="v muted" style="display:grid;gap:2px"><span class="mono" style="font-size:11.5px">${esc(r.branch ?? 'detached')}</span>
          ${r.baseRef ? `<span title="ahead and behind its base">${r.ahead ?? 0}↑ ${r.behind ?? 0}↓ ${esc(r.baseRef.replace(/^origin\//, ''))}${r.behind ? ' <span class="chip" style="color:var(--yellow)">base moved</span>' : ''}${r.changes?.length ? ` <span style="color:var(--yellow);white-space:nowrap">· ${r.changes.length} changed</span>` : ''}</span>` : ''}</span></div>`,
          )
          .join('')}
      </div>
      <div class="pgrp"><h4>Links</h4>
        ${w.services.filter((s) => s.runtime !== 'off').flatMap((s) => s.ports.filter((p) => p.http && p.port).map((p) => `<a class="link" style="text-align:left" href="http://${svcHost()}:${p.port}" target="_blank" rel="noopener">${esc(s.name)} · ${esc(svcHost())}:${p.port} ${ICON.ext}</a>`)).join('') || '<span class="muted">No exposed web ports</span>'}
        ${svcNote()}
        ${det.tracker ? `<a class="link" style="text-align:left" href="${esc(det.tracker)}" target="_blank" rel="noopener">${esc(w.key)} in the tracker ${ICON.ext}</a>` : ''}
        <span class="note" style="margin-top:6px">Created ${when(w.createdAt)}</span>
      </div>
    </aside>`;
  d.querySelectorAll('.tab').forEach(
    (b) =>
      (b.onclick = () => {
        S.tab = b.dataset.tab;
        renderDetail();
        syncAddress();
      }),
  );
  $('.tabs')?.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const i = tabs.indexOf(S.tab);
    const n = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    S.tab = tabs[n];
    renderDetail();
    $('#tab-' + S.tab).focus();
  });
  d.querySelectorAll('[data-act]').forEach((b) => (b.onclick = () => act(w, b.dataset.act)));
  $('#moreBtn').onclick = (e) => openMenu(e.currentTarget, w);
  $('#vscBtn').onclick = (e) => openVsc(e.currentTarget, w);
  if ($('#rdyX')) {
    $('#rdyX').onclick = () => {
      S.justCreated = null;
      renderDetail();
    };
    $('#rdyCode').onclick = (e) => openVsc(e.currentTarget, w);
    $('#rdyEnv').onclick = () => openEnv(w);
    const rt = $('#rdyTest');
    if (rt)
      rt.onclick = () => {
        S.justCreated = null;
        act(w, 'test');
      };
  }
  $('#pullBtn').onclick = async () => {
    $('#pullBtn').disabled = true;
    try {
      const r = await post(`/api/workspaces/${encodeURIComponent(w.key)}/pull`);
      toast(r.repos.map((x) => `${x.ok ? '' : ICON.fail + ' '}${esc(x.repo)}: ${esc(x.result)}`).join(' · '), { error: r.repos.some((x) => !x.ok) });
      loadDetail(w.key);
    } catch (e) {
      fail(e);
    }
    if ($('#pullBtn')) $('#pullBtn').disabled = false;
  };
  $('#fetchBtn').onclick = async () => {
    $('#fetchBtn').disabled = true;
    try {
      const r = await post(`/api/workspaces/${encodeURIComponent(w.key)}/fetch`);
      const behind = r.repos.filter((x) => x.behind);
      toast(`Fetched origin for ${r.repos.map((x) => esc(x.repo)).join(', ')}. ${behind.map((x) => `${esc(x.repo)} is ${x.behind} behind ${esc(x.base)}; rebase when ready`).join('. ') || 'Everything is up to date with its base.'}`);
      loadDetail(w.key);
    } catch (e) {
      fail(e);
    }
  };
  const dbg = $('#dbgBtn');
  if (dbg)
    dbg.onclick = () =>
      post(`/api/workspaces/${encodeURIComponent(w.key)}/debug`).then(
        (x) => toast(`${ICON.ok} Wrote ${x.configs.length} attach config${x.configs.length > 1 ? 's' : ''} into ${esc(w.key)}.code-workspace: ${x.configs.map((c) => esc(c.name)).join(', ')}`),
        fail,
      );
  const sl = $('#shLink');
  if (sl)
    sl.onclick = () => {
      S.tab = 'caches';
      renderDetail();
    };
  bindUnfinished(w);
  if (narrow()) {
    const bb = $('#backBtn');
    bb.style.display = '';
    bb.onclick = () => {
      S.selected = null;
      render();
    };
  }
  renderTab(w, det);
}

function unfinishedCallout(w, det) {
  const j = det.journal;
  if (w.state === 'removing')
    return `<div class="callout err">${ICON.fail}<div class="grow"><b>Removal stopped${j?.failedStep ? ` at “${esc(j.failedStep)}”` : ''}.</b> ${j?.error ? `<span class="mono">${esc(j.error)}</span>` : ''}
      <div class="note">The finished steps are saved; <span class="mono">${esc(ty())} rm ${esc(w.key)} --resume</span> continues here.</div>
      <div class="acts"><button class="btn" type="button" id="uResumeRm">Continue removal</button></div></div></div>`;
  return `<div class="callout err">${ICON.fail}<div class="grow"><b>${j?.failedStep ? `${esc(j.failedStep)} failed.` : 'Creating this workspace didn’t finish.'}</b> ${j?.error ? `<span class="mono">${esc(j.error)}</span>` : ''}
    <div class="note">The finished steps are kept until you choose · <span class="mono">${esc(ty())} add ${esc(w.key)} --resume</span> or <span class="mono">--rollback</span></div>
    <div class="acts"><button class="btn" type="button" id="uRetry">Retry from that step</button><button class="btn danger" type="button" id="uRollback">Roll back</button></div></div></div>`;
}

function bindUnfinished(w) {
  const k = encodeURIComponent(w.key);
  const r = $('#uRetry');
  if (r)
    r.onclick = () =>
      runOp(post(`/api/workspaces/${k}/resume`), `${w.key}`, (ok) => {
        toast(ok ? `${ICON.ok} ${esc(w.key)} is ready` : `${ICON.fail} ${esc(w.key)}: still failing; see the message above`);
      });
  const rb = $('#uRollback');
  if (rb)
    rb.onclick = () =>
      confirmBox('Roll back', `<p style="margin:0">Removes what creating <b>${esc(w.key)}</b> made so far: its stack and volumes, worktrees, new branches without commits, and the port block.</p>`, 'Roll back', () =>
        runOp(post(`/api/workspaces/${k}/rollback`), w.key, (ok, e) => toast(ok ? `Rolled back ${esc(w.key)}; nothing is left behind` : `${ICON.fail} Roll back failed: ${esc(e)}`)),
      );
  const rr = $('#uResumeRm');
  if (rr) rr.onclick = () => openRemove(w.key, true);
}

async function runOp(promise, key, done, onLine) {
  try {
    const { op } = await promise;
    S.runs[key] = op;
    render();
    const r = await stream(op, (e) => {
      if (e.type === 'line' && onLine) onLine(e.line);
    });
    delete S.runs[key];
    done?.(r.done?.ok, r.done?.error, r.result);
  } catch (e) {
    delete S.runs[key];
    fail(e);
  }
  await refresh();
}

async function act(w, a) {
  const k = encodeURIComponent(w.key);
  if (a === 'cancelrun') {
    const op = S.runs[w.key];
    if (op) await post(`/api/ops/${op}/cancel`).catch(fail);
    return;
  }
  if (a === 'stop') return runOp(post(`/api/workspaces/${k}/stop`), w.key, (ok, e) => toast(ok ? `Stopped ${esc(w.stack)}. Data and the port block are kept.` : `${ICON.fail} ${esc(e)}`));
  if (a === 'start') {
    toast(`${ICON.busy} Starting ${esc(w.stack)}…`);
    return runOp(
      post(`/api/workspaces/${k}/start`),
      w.key,
      (ok, e) => {
        if (!ok && /trusted/.test(e ?? '')) return openTrust(w.key);
        toast(ok ? `${ICON.ok} ${esc(w.stack)} is up; all services answer` : `${ICON.fail} ${esc(e)}`);
      },
      (l) => pushOut(w.key, l),
    );
  }
  if (a === 'test') {
    S.tab = 'tests';
    renderDetail();
    return runTests(w, (S.pat[w.key] ?? w.lastTest?.pattern ?? '').trim());
  }
  if (a === 'seed') {
    toast(`${ICON.busy} Re-seeding ${esc(w.key)}…`);
    return runOp(post(`/api/workspaces/${k}/seed`), w.key, (ok, e) => toast(ok ? `${ICON.ok} Re-seeded ${esc(w.key)}` : `${ICON.fail} Seeding failed: ${esc(e)}`), (l) => pushOut(w.key, l));
  }
}

function colorLine(l) {
  const e = esc(l);
  if (/✕|\bnot ok\b|FAIL|failed|Error/i.test(l) && !/# fail 0/.test(l)) return `<span class="r">${e}</span>`;
  if (/✓|\bok \d|PASS|passed|# pass/.test(l)) return `<span class="g">${e}</span>`;
  if (/^\$ |^#/.test(l)) return `<span class="d">${e}</span>`;
  return e;
}
function pushOut(key, line) {
  (S.out[key] ??= []).push(line);
  if (S.out[key].length > 4000) S.out[key].splice(0, S.out[key].length - 4000);
  const t = $('#term');
  if (t && S.selected === key && S.tab === 'tests') {
    t.insertAdjacentHTML('beforeend', (t.dataset.empty ? '' : '\n') + colorLine(line));
    delete t.dataset.empty;
    t.scrollTop = 1e9;
  }
}

function splitArgs(raw) {
  return [...raw.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

function runCommand(w, name, args) {
  const k = encodeURIComponent(w.key);
  S.tab = 'commands';
  S.cmdOut[w.key] = [`$ ${ty()} run ${w.key} ${name} ${args.join(' ')}`.trim()];
  renderDetail();
  const push = (l) => {
    S.cmdOut[w.key].push(l);
    const t = $('#cmdTerm');
    if (t && S.selected === w.key) {
      t.insertAdjacentHTML('beforeend', '\n' + colorLine(l));
      t.scrollTop = 1e9;
    }
  };
  runOp(
    post(`/api/workspaces/${k}/run`, { name, args }),
    w.key,
    (ok, e, res) => {
      const good = ok && res?.ok !== false;
      toast(good ? `${ICON.ok} ${esc(w.key)}: ${esc(name)} finished` : `${ICON.fail} ${esc(w.key)}: ${esc(name)} ${esc(e ?? (res?.summary || `exited with ${res?.code}`))}`, { error: !good });
    },
    push,
  );
}

function runTests(w, pattern, check = false) {
  const k = encodeURIComponent(w.key);
  S.out[w.key] = [check ? `$ ${ty()} check ${w.key}` : `$ ${ty()} test ${w.key} ${pattern}`.trim()];
  renderDetail();
  runOp(
    post(`/api/workspaces/${k}/${check ? 'check' : 'test'}`, check ? {} : { pattern }),
    w.key,
    async (ok, e) => {
      const st = await get(`/api/workspaces/${k}`).catch(() => null);
      if (e && !/exited|failed/.test(e)) pushOut(w.key, `✕ ${e}`);
      if (check) toast(ok ? `${ICON.ok} ${esc(w.key)}: all checks passed` : `${ICON.fail} ${esc(w.key)}: checks failed`);
      else if (st?.lastTest) toast(`${st.lastTest.ok ? ICON.ok : ICON.fail} ${esc(w.key)}: ${esc(st.lastTest.summary)}`);
      else toast('Test run cancelled');
    },
    (l) => pushOut(w.key, l),
  );
}

function renderTab(w, det) {
  const b = $('#tabBody');
  const running = isRunning(w);
  const k = encodeURIComponent(w.key);
  if (S.logES && S.tab !== 'logs') {
    S.logES.close();
    S.logES = null;
  }
  if (S.tab === 'services') {
    if (!w.services.length) {
      b.innerHTML = `<div class="empty" style="height:auto">Root only: no services. Add a repo from the ⋯ menu.</div>`;
      return;
    }
    const hostSvc = w.services.filter((s) => s.runtime === 'host');
    const metaSvc = Object.fromEntries((S.meta?.services ?? []).map((s) => [s.name, s]));
    const row = (s) => {
      const off = s.runtime === 'off';
      const canHost = !!metaSvc[s.name]?.host;
      const canOff = s.role !== 'infra';
      const seg =
        s.role === 'infra'
          ? `<span class="muted">Docker</span>`
          : `<span class="seg" role="group" aria-label="${esc(s.name)} runtime">
          <button type="button" data-rt="${esc(s.name)}:docker" aria-pressed="${s.runtime === 'docker'}">Docker</button>
          ${canHost ? `<button type="button" data-rt="${esc(s.name)}:host" aria-pressed="${s.runtime === 'host'}">Host</button>` : ''}
          ${canOff ? `<button type="button" data-rt="${esc(s.name)}:off" aria-pressed="${off}">Off</button>` : ''}</span>`;
      const ports = s.ports.filter((p) => p.port);
      const http = ports.find((p) => p.http);
      return `<tr class="${off ? 'offrow' : ''}">
        <td>${esc(s.name)}${s.optional ? `<div class="note">${esc(s.optional)} · opt-in</div>` : ''}${s.state && s.state !== 'running' && !off ? `<div class="note">${esc(s.state)}</div>` : ''}</td>
        <td data-label="Runs">${seg}</td>
        <td data-label="Host port">${off ? '<span class="muted">—</span>' : ports.length ? ports.map((p) => `<div><input class="portin" value="${p.port}" data-port="${esc(p.env)}" data-was="${p.port}" inputmode="numeric" aria-label="${esc(s.name)} host port ${esc(p.env)}" title="${esc(p.env)} · block ${w.block ? `${w.block.lo}–${w.block.hi}` : ''}; Escape reverts"></div>`).join('') : `<span class="muted" style="white-space:nowrap">${w.block ? 'internal' : 'internal only'}</span>`}</td>
        <td>${http && !off && running && s.runtime === 'docker' && s.state === 'running' ? `<a class="link" href="http://${svcHost()}:${http.port}" target="_blank" rel="noopener">Open ${ICON.ext}</a>` : ''}</td></tr>`;
    };
    const G = [
      ['App', w.services.filter((s) => s.role === 'app')],
      ['Infrastructure', w.services.filter((s) => s.role === 'infra')],
      ['Optional', w.services.filter((s) => s.role === 'optional')],
    ];
    b.innerHTML = `
      ${hostSvc.map((s) => `<div class="callout">${ICON.none}<div class="grow"><b>${esc(s.name)}</b> runs on your machine${s.state === 'running' ? ', started and watched by Treeyard; its output is in the Logs tab' : '; Treeyard starts it with the stack'}. The command it runs:<div class="vsc" style="padding:0;width:auto;margin-top:6px"><div class="cmd"><code>${esc(s.hostCommand ?? '')}</code><button class="btn" type="button" data-copy="${esc(s.hostCommand ?? '')}">Copy</button></div></div></div></div>`).join('')}
      <div class="tablewrap"><table class="table"><thead><tr><th>Service</th><th>Runs</th><th>Host port</th><th></th></tr></thead><tbody>
      ${G.map(([g, list]) => {
        if (!list.length) return '';
        const infra = g === 'Infrastructure';
        const optional = g === 'Optional';
        const open = (!infra && !optional) || (infra ? S.infraOpen : optional ? S.optOpen || list.some((x) => x.runtime !== 'off') : true);
        const note = infra ? ` · <span style="font-weight:400">${list.length} service${list.length > 1 ? 's' : ''} in Docker</span> <button class="link" type="button" id="infraTgl" aria-expanded="${open}" style="font-size:11.5px">${open ? 'Hide' : 'Show'}</button>` : optional ? ` · <span style="font-weight:400">${list.filter((x) => x.runtime !== 'off').length} of ${list.length} on</span> <button class="link" type="button" id="optTgl" aria-expanded="${open}" style="font-size:11.5px">${open ? 'Hide' : 'Show'}</button>` : '';
        return `<tr class="grp"><td colspan="4">${g}${note}</td></tr>` + (open ? list.map(row).join('') : '');
      }).join('')}</tbody></table></div>
      <div class="cli">CLI <code>${esc(ty())} set ${esc(w.key)} &lt;service&gt; --run docker|host|off</code></div>`;
    b.querySelectorAll('[data-copy]').forEach((x) => (x.onclick = () => copy(x.dataset.copy, 'Command copied')));
    b.querySelectorAll('[data-rt]').forEach(
      (x) =>
        (x.onclick = async () => {
          const [svc, rt] = x.dataset.rt.split(':');
          try {
            await post(`/api/workspaces/${k}/set`, { service: svc, runtime: rt });
            const how = rt === 'off' ? 'off' : rt === 'host' ? 'runs on your machine' : 'runs in Docker';
            if (running) {
              toast(`${ICON.busy} ${esc(w.key)}: ${esc(svc)} now ${how}; applying…`);
              runOp(post(`/api/workspaces/${k}/start`), w.key, (ok, e) => toast(ok ? `${ICON.ok} ${esc(w.key)}: ${esc(svc)} now ${how}` : `${ICON.fail} ${esc(e)}`));
            } else {
              toast(`${esc(w.key)}: ${esc(svc)} now ${how}; applies on the next start`);
              refresh();
            }
          } catch (e) {
            fail(e);
          }
        }),
    );
    b.querySelectorAll('[data-port]').forEach((x) => {
      const err = (msg) => {
        x.classList.add('bad');
        x.setAttribute('aria-invalid', 'true');
        let n = x.nextElementSibling;
        if (!n || !n.classList.contains('perr')) {
          n = document.createElement('div');
          n.className = 'perr';
          n.id = 'perr-' + x.dataset.port;
          x.after(n);
          x.setAttribute('aria-describedby', n.id);
        }
        n.textContent = msg;
      };
      x.onkeydown = (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          x.value = x.dataset.was;
          x.classList.remove('bad');
          x.removeAttribute('aria-invalid');
          if (x.nextElementSibling?.classList.contains('perr')) x.nextElementSibling.remove();
        }
        if (e.key === 'Enter') x.blur();
      };
      x.onchange = async () => {
        const v = Number((x.value.match(/(\d{2,5})\s*$/) || [])[1]);
        if (!v) return err(`Enter a port in this workspace’s block, ${w.block.lo}–${w.block.hi}`);
        try {
          await post(`/api/workspaces/${k}/port`, { env: x.dataset.port, port: v });
          if (running) {
            toast(`${ICON.busy} ${esc(x.dataset.port)} moves to :${v}; restarting what uses it…`);
            runOp(post(`/api/workspaces/${k}/start`), w.key, (ok, e) => toast(ok ? `${ICON.ok} ${esc(w.key)}: ${esc(x.dataset.port)} answers on :${v}` : `${ICON.fail} ${esc(e)}`));
          } else {
            toast(`${esc(x.dataset.port)} is now :${v}; applies on the next start`);
            refresh();
          }
        } catch (e) {
          err(e.message);
        }
      };
    });
    const it = $('#infraTgl');
    if (it)
      it.onclick = () => {
        S.infraOpen = !S.infraOpen;
        renderTab(w, det);
        $('#infraTgl')?.focus();
      };
    const ot = $('#optTgl');
    if (ot)
      ot.onclick = () => {
        S.optOpen = !S.optOpen;
        renderTab(w, det);
        $('#optTgl')?.focus();
      };
  } else if (S.tab === 'tests') {
    const pat = S.pat[w.key] ?? w.lastTest?.pattern ?? '';
    const run = S.runs[w.key];
    const lines = S.out[w.key];
    b.innerHTML = `<div class="inline"><input class="text" id="pattern" value="${esc(pat)}" aria-label="Test pattern" placeholder="pattern (empty runs every test)" spellcheck="false">
        ${run ? '<button class="btn" type="button" id="cancelRun">Cancel run</button>' : `<button class="btn primary" type="button" id="runBtn" ${running ? '' : 'disabled'}>${pat ? 'Run tests' : 'Run all tests'}</button>`}
        <button class="btn" type="button" id="checkBtn" ${running && !run ? '' : 'disabled'} title="Lint, typecheck and tests for every repo">Run all checks</button>
        <button class="btn" type="button" id="seedBtn" ${running && !run ? '' : 'disabled'}>Re-seed</button></div>
      ${running ? '<span class="note">An empty pattern runs every test.</span>' : '<span class="muted">Start the stack to run tests.</span>'}
      <div class="term" id="term" ${lines?.length ? '' : 'data-empty="1"'}>${lines?.length ? lines.map(colorLine).join('\n') : '<span class="d">No output yet. Run tests to see results here; leave the pattern empty to run every test.</span>'}</div>
      <div class="cli">CLI <code id="tCli">${esc(ty())} test ${esc(w.key)} ${esc(pat)}</code> · <code>${esc(ty())} check ${esc(w.key)}</code></div>
      <div class="sect"><h3 style="display:flex;gap:6px;align-items:center">Snapshots<span class="sp" style="flex:1"></span>
        <input class="portin" style="width:150px" id="snapName" aria-label="Snapshot name" placeholder="name" spellcheck="false">
        <button class="btn" type="button" id="snapSave" ${running && !run ? '' : 'disabled'}>Save snapshot</button></h3>
        <div class="tablewrap"><table class="table"><tbody id="snapRows"><tr><td class="muted">Loading…</td></tr></tbody></table></div>
        <div class="note">A snapshot copies every volume of the stack; the stack pauses while it copies. CLI <span class="mono">${esc(ty())} snapshot save|restore ${esc(w.key)} &lt;name&gt;</span></div></div>`;
    $('#term').scrollTop = 1e9;
    $('#pattern').oninput = (e) => {
      S.pat[w.key] = e.target.value;
      $('#tCli').textContent = `${ty()} test ${w.key} ${e.target.value}`;
      const rb = $('#runBtn');
      if (rb) rb.textContent = e.target.value ? 'Run tests' : 'Run all tests';
    };
    $('#pattern').onkeydown = (e) => {
      if (e.key === 'Enter' && $('#runBtn') && !$('#runBtn').disabled) runTests(w, $('#pattern').value.trim());
    };
    const rb = $('#runBtn');
    if (rb) rb.onclick = () => runTests(w, $('#pattern').value.trim());
    const cr = $('#cancelRun');
    if (cr) cr.onclick = () => act(w, 'cancelrun');
    $('#checkBtn').onclick = () => runTests(w, '', true);
    const snapOp = (path, body, msg) =>
      runOp(post(`/api/workspaces/${k}/${path}`, body), w.key, (ok, e) => {
        toast(ok ? msg : `${ICON.fail} ${esc(e)}`, { error: !ok });
        S.snapList = null;
        if (S.tab === 'tests' && S.selected === w.key) renderDetail();
      });
    $('#snapSave').onclick = () => {
      const name = $('#snapName').value.trim() || `snap-${new Date().toISOString().slice(5, 16).replace(/[-:T]/g, '')}`;
      toast(`${ICON.busy} Saving snapshot “${esc(name)}”; the stack pauses meanwhile…`);
      snapOp('snapshot-save', { name }, `${ICON.ok} Saved snapshot “${esc(name)}”`);
    };
    get(`/api/workspaces/${k}/snapshots`)
      .then((list) => {
        const body = $('#snapRows');
        if (!body) return;
        const seeded = Object.entries(w.snapshots ?? {});
        body.innerHTML =
          (seeded.length || S.meta?.services
            ? `<tr><td>after seed <span class="note">${seeded.length ? `base, ${seeded.map(([n, x]) => `${esc(n)} ${esc(x.key.slice(0, 6))}`).join(', ')}` : 'runs the seed command'}</span></td><td class="muted">${seeded.some(([, x]) => x.restored) ? 'restored from cache' : ''}</td><td><button class="btn sm" type="button" id="snapReset" ${running && !S.runs[w.key] ? '' : 'disabled'}>Reset to seed</button></td></tr>`
            : '') +
          list.map((x, i) => `<tr><td>${esc(x.name)} <span class="note">${esc(x.volumes.join(', '))}</span></td><td class="muted">${esc(new Date(x.created).toLocaleString())}</td><td style="white-space:nowrap"><button class="btn sm" type="button" data-snap="${i}" ${running && !S.runs[w.key] ? '' : 'disabled'}>Restore</button> <button class="btn sm danger" type="button" data-snaprm="${i}">Remove</button></td></tr>`).join('');
        const rs = $('#snapReset');
        if (rs)
          rs.onclick = () => {
            toast(`${ICON.busy} Resetting ${esc(w.key)} to its seeded data…`);
            runOp(post(`/api/workspaces/${k}/seed`), w.key, (ok, e) => toast(ok ? `${ICON.ok} ${esc(w.key)} is back to its seeded data` : `${ICON.fail} ${esc(e)}`, { error: !ok }), (l) => pushOut(w.key, l));
          };
        body.querySelectorAll('[data-snap]').forEach((b) => (b.onclick = () => snapOp('snapshot-restore', { name: list[+b.dataset.snap].name }, `${ICON.ok} Restored “${esc(list[+b.dataset.snap].name)}”`)));
        body.querySelectorAll('[data-snaprm]').forEach(
          (b) =>
            (b.onclick = () =>
              confirmBox('Remove snapshot', `<p style="margin:0">Removes the snapshot “${esc(list[+b.dataset.snaprm].name)}” of ${esc(w.key)}. The stack’s current data stays.</p>`, 'Remove', async () => {
                await post(`/api/workspaces/${k}/snapshot-rm`, { name: list[+b.dataset.snaprm].name }).catch(fail);
                renderDetail();
              })),
        );
      })
      .catch(() => {});
    $('#seedBtn').onclick = () => act(w, 'seed');
    if (!lines?.length && w.lastTest)
      get(`/api/workspaces/${k}/last-test`)
        .then(({ lines: last }) => {
          if (!last.length || S.out[w.key]?.length) return;
          S.out[w.key] = [`$ ${ty()} test ${w.key} ${w.lastTest.pattern ?? ''}`.trim(), ...last];
          const term = $('#term');
          if (!term || S.tab !== 'tests' || S.selected !== w.key) return;
          term.removeAttribute('data-empty');
          term.innerHTML = S.out[w.key].map(colorLine).join('\n');
          term.scrollTop = 1e9;
        })
        .catch(() => {});
  } else if (S.tab === 'logs') {
    const svcs = w.services.filter((s) => s.runtime === 'docker' || (s.runtime === 'host' && s.state));
    const sel = S.logSvc && svcs.some((s) => s.name === S.logSvc) ? S.logSvc : svcs[0]?.name;
    b.innerHTML = `<div class="inline"><label class="pick">Service <select id="logSel">${svcs.map((s) => `<option ${s.name === sel ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
      <label class="pick"><input type="checkbox" ${S.logFollow === false ? '' : 'checked'} id="follow"> Follow</label></div>
      <div class="term" id="logTerm"></div><div class="cli">CLI <code id="lCli"></code></div>`;
    const show = () => {
      const n = $('#logSel').value;
      S.logSvc = n;
      S.logFollow = $('#follow').checked;
      $('#lCli').textContent = `${ty()} logs ${w.key} ${n}${S.logFollow ? ' -f' : ''}`;
      if (S.logES) S.logES.close();
      const term = $('#logTerm');
      term.innerHTML = '';
      const es = new EventSource(streamUrl(`/api/workspaces/${k}/logs?service=${encodeURIComponent(n)}&follow=${S.logFollow ? 1 : 0}`));
      S.logES = es;
      let any = false;
      es.onmessage = (m) => {
        const e = JSON.parse(m.data);
        if (e.end || e.error) {
          es.close();
          if (!any) term.innerHTML = `<span class="d">${esc(e.error ?? 'No output yet.')}</span>`;
          return;
        }
        any = true;
        const line = e.line.replace(/^(\S+\s+\|\s+)(\d{4}-\d\d-\d\dT(\d\d:\d\d:\d\d)\S*)\s?/, '$3 ');
        const stick = term.scrollTop + term.clientHeight >= term.scrollHeight - 8;
        term.insertAdjacentHTML('beforeend', (term.childNodes.length ? '\n' : '') + `<span class="d">${esc(line.slice(0, 8))}</span>${esc(line.slice(8))}`);
        if (stick) term.scrollTop = 1e9;
      };
      es.onerror = () => es.close();
    };
    if (svcs.length) {
      $('#logSel').onchange = show;
      $('#follow').onchange = show;
      show();
    } else $('#logTerm').innerHTML = '<span class="d">No services run in Docker.</span>';
  } else if (S.tab === 'commands') {
    const cmds = det.env?.run ?? [];
    const run = S.runs[w.key];
    const lines = S.cmdOut[w.key];
    b.innerHTML = cmds.length
      ? `<div class="tablewrap"><table class="table"><thead><tr><th>Command</th><th>Runs</th><th></th></tr></thead><tbody>
      ${cmds
        .map(
          (x, i) => `<tr class="${x.available ? '' : 'offrow'}"><td><span class="mono">${esc(x.name)}</span>${x.description ? `<div class="note">${esc(x.description)}</div>` : ''}${x.available ? '' : `<div class="note">${esc(x.reason)}</div>`}</td>
        <td class="mono muted" style="font-size:11.5px">${x.steps.map(esc).join('<br>')}</td>
        <td style="white-space:nowrap"><span class="inline" style="flex-wrap:nowrap"><input class="portin" style="width:140px" data-cargs="${i}" aria-label="Arguments for ${esc(x.name)}" placeholder="arguments" spellcheck="false">
          <button class="btn sm" type="button" data-crun="${i}" ${x.available && !run ? '' : 'disabled'}>Run</button></span></td></tr>`,
        )
        .join('')}</tbody></table></div>
      <div class="term" id="cmdTerm">${lines?.length ? lines.map(colorLine).join('\n') : '<span class="d">Output appears here.</span>'}</div>
      ${run ? '<div class="inline"><button class="btn" type="button" id="cmdCancel">Cancel run</button></div>' : ''}
      <div class="cli">CLI <code>${esc(ty())} run ${esc(w.key)} &lt;name&gt; [arguments]</code> · define them under <span class="mono">commands</span> in treeyard.config.ts</div>`
      : `<div class="empty" style="height:auto">No commands yet. Add them under <span class="mono">commands</span> in treeyard.config.ts; they show up here, in <span class="mono">${esc(ty())} run</span> and in <span class="mono">ty env --json</span>.</div>`;
    const t = $('#cmdTerm');
    if (t) t.scrollTop = 1e9;
    b.querySelectorAll('[data-cargs]').forEach((x) => (x.onkeydown = (e) => e.key === 'Enter' && b.querySelector(`[data-crun="${x.dataset.cargs}"]`)?.click()));
    b.querySelectorAll('[data-crun]').forEach(
      (x) =>
        (x.onclick = () => {
          const cmd = cmds[+x.dataset.crun];
          const raw = b.querySelector(`[data-cargs="${x.dataset.crun}"]`).value;
          runCommand(w, cmd.name, splitArgs(raw));
        }),
    );
    const cc = $('#cmdCancel');
    if (cc) cc.onclick = () => act(w, 'cancelrun');
  } else if (S.tab === 'caches') {
    const images = Object.entries(w.images ?? {});
    b.innerHTML = `<div class="callout"><div class="grow"><b>Reuse caches for this stack</b><div class="note">Off is the same as <span class="mono">--no-cache</span>: images are built for this workspace only. Applies on the next start.</div></div>
        <button class="switch" type="button" role="switch" id="shAll" aria-checked="${w.cache}" aria-label="Reuse caches for this stack"></button></div>
      <div class="tablewrap"><table class="table wrap"><thead><tr><th>Item</th><th>Comes from</th><th>Active key</th><th>Next start</th></tr></thead><tbody>
      ${images.length ? images.map(([n, tag]) => `<tr><td>${esc(n)} image<div class="note">Read-only: containers start from it. Never the main stack’s own image tag</div></td><td class="muted">${w.cache ? 'Built by Treeyard; shared by workspaces with the same hash' : 'This workspace only'}</td><td class="mono muted">${esc(tag.split(':')[1] ?? tag)}</td><td class="mono muted" data-next="image:${esc(n)}">…</td></tr>`).join('') : '<tr><td colspan="4" class="muted">No images built for this workspace.</td></tr>'}
      ${Object.entries(w.snapshots ?? {}).map(([n, x]) => `<tr><td>${esc(n)} snapshot<div class="note">${x.restored ? 'Restored from the cached snapshot into fresh storage for this stack' : 'Seeded in this stack; saved for stacks with the same inputs'}</div></td><td class="muted">${w.cache ? 'Snapshot after seeding, keyed on image, inputs and seed command' : 'This workspace only'}</td><td class="mono muted">${esc(x.key)}</td><td class="mono muted" data-next="snapshot:${esc(n)}">…</td></tr>`).join('')}
      <tr><td>Package manager cache<div class="note">Your package manager’s own cache; hooks see <span class="mono">TY_NO_CACHE=1</span> when caches are off</div></td><td class="muted">Shared by every project on this machine</td><td class="mono muted">content-addressed</td><td></td></tr>
      </tbody></table></div>
      <div class="cli">CLI <code>${esc(ty())} start ${esc(w.key)} --no-cache</code> · <code>${esc(ty())} cache ls</code></div>`;
    get(`/api/workspaces/${k}/cache-keys`)
      .then((keys) => {
        for (const x of keys) {
          const el = b.querySelector(`[data-next="${CSS.escape(`${x.kind}:${x.name}`)}"]`);
          if (!el) continue;
          el.innerHTML = !x.next ? '—' : x.next.startsWith(x.current ?? '\0') || x.next === x.current ? 'same' : `<span style="color:var(--yellow)">${esc(x.next.slice(0, 16))}</span><div class="note">${x.kind === 'image' ? 'Dockerfile, inputs or base image changed: builds again' : 'image, inputs or seed command changed: seeds again'}</div>`;
        }
        b.querySelectorAll('[data-next]').forEach((el) => el.textContent === '…' && (el.textContent = '—'));
      })
      .catch(() => {});
    $('#shAll').onclick = async () => {
      try {
        await post(`/api/workspaces/${k}/cache`, { cache: !w.cache });
        toast(!w.cache ? `${esc(w.key)} reuses caches from the next start` : `${esc(w.key)} builds everything from the next start`);
        refresh();
      } catch (e) {
        fail(e);
      }
    };
  } else {
    const files = (ch) => (ch?.length ? `<div class="files">${ch.map((c) => `<div><span class="m">${esc(c.code)}</span>${esc(c.file)}</div>`).join('')}</div>` : '<span class="muted">Clean</span>');
    const pr = (name) => `<span data-pr="${esc(name)}"></span>`;
    b.innerHTML =
      `<div class="inline"><button class="btn" type="button" id="diffBtn">Diff against base, all repos</button></div>` +
      `<div class="sect"><h3>root <span class="muted">· ${esc(det.root.branch ?? 'detached')}</span> ${pr('root')} <span class="note">submodule pointers ignored</span></h3>${files(det.root.changes)}</div>` +
      det.repos.map((r) => `<div class="sect"><h3>${esc(r.name)} <span class="muted">· ${esc(r.branch ?? 'detached')}</span>${r.unpushed ? ` <span class="chip">${r.unpushed} unpushed</span>` : ''} ${pr(r.name)}</h3>${files(r.changes)}</div>`).join('') +
      `<div class="cli">CLI <code>${esc(ty())} diff ${esc(w.key)}</code> · <code>${esc(ty())} pr ${esc(w.key)}</code></div><p class="note" style="margin:0">Commits, pushes and pull requests stay with you; Treeyard never writes to git beyond worktrees.</p>`;
    $('#diffBtn').onclick = () => openDiff(w);
    (S.prs[w.key] ? Promise.resolve(S.prs[w.key]) : get(`/api/workspaces/${k}/prs`).then((x) => (S.prs[w.key] = x)))
      .then((list) => {
        for (const x of list) {
          const el = b.querySelector(`[data-pr="${CSS.escape(x.repo)}"]`);
          if (el) el.innerHTML = x.pr ? `<a class="chip" href="${esc(x.pr.url)}" target="_blank" rel="noopener">PR #${x.pr.number} · ${esc(x.pr.state)} · ${esc(x.pr.checks)}${x.pr.review ? ` · ${esc(x.pr.review)}` : ''} ${ICON.ext}</a>` : '<span class="note">no PR yet</span>';
        }
      })
      .catch(() => {});
  }
}

// ---------- ports, caches, orphans, updates ----------

function renderPortsDetail() {
  const v = S.views.ports;
  const d = $('#paneDetail');
  if (!v) {
    d.innerHTML = '<div class="empty">Scanning ports…</div>';
    return;
  }
  const conflicts = v.rows.filter((r) => r.state === 'conflict');
  const CHIP = {
    listening: '<span class="chip"><span class="sq" style="background:var(--green)"></span>Listening</span>',
    reserved: '<span class="chip"><span class="sq" style="background:var(--grey)"></span>Reserved</span>',
    conflict: '<span class="chip" style="border-color:var(--red);color:var(--red)"><span class="sq" style="background:var(--red)"></span>In use by another process</span>',
    orphan: '<span class="chip" style="color:var(--red)"><span class="sq" style="background:var(--red)"></span>Orphaned</span>',
  };
  d.innerHTML = `<div class="main"><div class="bar"><div class="crumbs"><b>All ports</b></div><span class="sp"></span><button class="btn" type="button" id="scanBtn">Scan again</button></div>
    <div class="content">
      ${conflicts.map((c) => `<div class="callout err">${ICON.orphan}<div class="grow"><b>Port ${c.port} is taken.</b> ${esc(c.owner)} wants it for ${esc(c.service)}, but ${esc(c.holder?.process ?? 'another process')}${c.holder?.pid ? ` (pid ${c.holder.pid})` : ''} already listens on it and was not started by Treeyard, so Treeyard won’t stop it.
        <div class="acts"><button class="btn" type="button" data-fix="${esc(c.owner)}">Start ${esc(c.owner)} on a free port</button></div></div></div>`).join('')}
      <div class="tablewrap"><table class="table"><thead><tr><th>Port</th><th>Service</th><th>Owner</th><th>State</th><th></th></tr></thead><tbody>
      ${v.rows.map((p) => `<tr><td class="mono">${p.owner === 'Main stack' ? '' : '127.0.0.1:'}${p.port}</td><td>${esc(p.service)}</td><td>${p.owner === 'Main stack' ? '<span class="muted">Main stack</span>' : esc(p.owner)}</td><td>${CHIP[p.state]}</td>
        <td>${p.http && p.state === 'listening' ? `<a class="link" href="http://${svcHost()}:${p.port}" target="_blank" rel="noopener">${esc(svcHost())}:${p.port} ${ICON.ext}</a>` : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No ports in use.</td></tr>'}
      </tbody></table></div>
      <div class="cli">CLI <code>${esc(ty())} ports</code></div>
    </div></div>`;
  $('#scanBtn').onclick = async () => {
    await loadView('ports');
    toast(`Scanned ${S.views.ports.rows.length} ports`);
  };
  d.querySelectorAll('[data-fix]').forEach(
    (b) =>
      (b.onclick = () => {
        const key = b.dataset.fix;
        toast(`${ICON.busy} ${esc(key)}: moving to a free port in its block and starting…`);
        runOp(post(`/api/workspaces/${encodeURIComponent(key)}/start`), key, (ok, e) => {
          toast(ok ? `${ICON.ok} ${esc(key)} is up on free ports` : `${ICON.fail} ${esc(e)}`);
          loadView('ports');
        });
      }),
  );
}

function renderCachesDetail() {
  const d = $('#paneDetail');
  const rows = S.views.caches?.rows ?? [];
  const unused = rows.filter((c) => !c.usedBy.length && !c.base);
  d.innerHTML = `<div class="main"><div class="bar"><div class="crumbs"><b>Caches</b></div><span class="sp"></span>
    ${unused.length ? `<button class="btn" type="button" id="clrUnused">Remove unused (${GB(unused.reduce((a, c) => a + c.size, 0))} GB)</button>` : ''}</div>
    <div class="content"><div class="tablewrap"><table class="table"><thead><tr><th>Cache</th><th>Built from</th><th>Size</th><th>Used by</th><th>Created</th><th></th></tr></thead><tbody>
    ${rows.map((c, i) => `<tr><td>${esc(c.name)} ${c.kind === 'snapshot' ? 'snapshot' : 'image'}${c.private ? ' <span class="note">private</span>' : ''}${c.base ? ' <span class="note">base, kept</span>' : ''}</td><td class="mono muted">${esc(c.key)}</td><td class="mono">${GB(c.size)} GB</td>
      <td>${c.usedBy.length ? c.usedBy.map((k) => `<span class="chip">${esc(k)}</span>`).join(' ') : '<span class="chip" style="color:var(--yellow)">Unused</span>'}</td>
      <td class="muted">${esc(c.created)}</td><td>${c.usedBy.length || c.base ? '' : `<button class="btn sm" type="button" data-clr="${i}">Remove</button>`}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No caches yet. Images appear here after the first start.</td></tr>'}
    </tbody></table></div>
    <p class="muted" style="margin:0">Workspaces with the same image hash share one image; a workspace with caches off builds its own, removed with the workspace.</p>
    <div class="cli">CLI <code>${esc(ty())} cache ls</code> · <code>${esc(ty())} cache prune</code></div></div></div>`;
  const rm = (list) =>
    confirmBox('Remove unused caches', `<p style="margin:0">${list.map((c) => `${esc(c.name)} image <span class="mono">${esc(c.key)}</span>, ${GB(c.size)} GB`).join('<br>')}</p><p class="note" style="margin:0">No workspace uses these. A stack that needs one later builds it again.</p>`, 'Remove', async () => {
      try {
        await post('/api/caches/remove', { ids: list.map((c) => c.id) });
        toast('Removed unused caches');
      } catch (e) {
        fail(e);
      }
      loadView('caches');
    });
  const cu = $('#clrUnused');
  if (cu) cu.onclick = () => rm(unused);
  d.querySelectorAll('[data-clr]').forEach((b) => (b.onclick = () => rm([rows[+b.dataset.clr]])));
}

const agentNames = (list) => (list.length <= 1 ? (list[0]?.name ?? '') : `${list.slice(0, -1).map((x) => x.name).join(', ')} and ${list[list.length - 1].name}`);

/** Registers Treeyard in these agents and says how it went, like Settings › AI Agents in Snaptern. */
async function setUpAgents(ids) {
  try {
    const { results } = await post('/api/agents/register', { ids });
    const ok = results.filter((r) => r.ok);
    const bad = results.filter((r) => !r.ok);
    if (bad.length === 1) toast(`${ICON.fail} Couldn’t change the settings of ${esc(bad[0].name)}: ${esc(bad[0].error)}`, { error: true });
    else if (bad.length) toast(`${ICON.fail} Some agents couldn’t be set up; see AI agents`, { error: true });
    else if (ok.length) toast(`${ICON.ok} ${esc(agentNames(ok))} can use Treeyard; restart ${ok.length === 1 ? 'it' : 'them'}`);
  } catch (e) {
    fail(e);
  }
  if (S.st?.agents) S.st.agents.suggestion = [];
  if (S.view === 'agents') loadView('agents');
  else render();
}

function renderAgentsDetail() {
  const d = $('#paneDetail');
  const v = S.views.agents;
  const label = { 'not-set-up': 'Set up', ready: 'Remove', 'other-copy': 'Update', moved: 'Update' };
  const dot = { 'not-set-up': 'var(--grey)', ready: 'var(--green)', 'other-copy': 'var(--yellow)', moved: 'var(--yellow)', unreadable: 'var(--red)' };
  const rows = v?.rows ?? [];
  d.innerHTML = `<div class="main"><div class="bar"><div class="crumbs"><b>AI agents</b></div><span class="sp"></span>
    ${v?.available && v.pending ? '<button class="btn primary" type="button" id="agAll">Set up all</button>' : ''}</div>
    <div class="content">
    <div class="sect"><h3>Agents on this computer</h3>
    ${
      !v
        ? '<div class="muted">Looking for AI agents…</div>'
        : rows.length
          ? `<div class="tablewrap"><table class="table"><tbody>${rows
              .map(
                (r) => `<tr><td style="width:36%"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${dot[r.state]};margin-right:8px"></span>${esc(r.name)}</td>
              <td class="muted">${esc(r.detail)}<div class="note mono">${esc(r.config)}</div></td>
              <td style="text-align:right">${r.state === 'unreadable' ? '' : `<button class="btn sm${r.state === 'ready' ? '' : ' primary'}" type="button" data-ag="${esc(r.id)}" data-st="${r.state}" ${v.available ? '' : 'disabled'}>${label[r.state]}</button>`}</td></tr>`,
              )
              .join('')}</tbody></table></div>`
          : '<div class="muted">No AI agents found. To use Treeyard with another agent, add the setup below to its MCP settings.</div>'
    }
    <p class="note" style="margin:8px 0 0">Restart an agent after setting it up. Treeyard edits only its own entry in each agent’s settings file, keeps a backup of the original next to it, and keeps agents pointing at it when Treeyard or Node moves.</p></div>
    <div class="sect"><h3>Manual setup</h3><p class="muted" style="margin:0 0 8px">Most agents that support MCP accept this in their MCP settings file.</p>
    <pre class="term" style="height:auto;margin:0">${esc(v?.snippet ?? '')}</pre><div class="acts" style="margin-top:8px"><button class="btn" type="button" id="agCopy">Copy</button></div></div>
    <div class="cli">CLI <code>${esc(ty())} agents</code> · <code>${esc(ty())} agents add --all</code> · <code>${esc(ty())} agents rm &lt;id&gt;</code></div></div></div>`;
  const all = $('#agAll');
  if (all) all.onclick = () => setUpAgents(rows.filter((r) => ['not-set-up', 'other-copy', 'moved'].includes(r.state)).map((r) => r.id));
  $('#agCopy').onclick = () => copy(v?.snippet ?? '');
  d.querySelectorAll('[data-ag]').forEach(
    (b) =>
      (b.onclick = async () => {
        if (b.dataset.st !== 'ready') return setUpAgents([b.dataset.ag]);
        const r = rows.find((x) => x.id === b.dataset.ag);
        try {
          await post('/api/agents/unregister', { id: r.id });
          toast(`Removed Treeyard from ${esc(r.name)}`);
        } catch (e) {
          fail(e);
        }
        loadView('agents');
      }),
  );
}

// ---------- pull requests ----------

const PL = { sel: null, tab: null, details: {}, filter: {}, filterFor: null };
const pullGroups = () => S.views.pulls?.groups ?? [];
const pullId = (x) => `${x.repo}#${x.number}`;
const pullKey = (x) => `${PROJECT}:${pullId(x)}`;
const PR_STATE = { open: 'var(--green)', merged: 'var(--accent)', closed: 'var(--red)' };

// Filters mirror matchPull in src/core/pulls.ts; they stay per project for this browser.
const PF_KEYS = ['repo', 'label', 'review', 'me', 'draft'];
const PF_OPTS = {
  review: [['', 'Any review'], ['not-mine', 'Not reviewed by me'], ['mine', 'Reviewed by me'], ['pending', 'Awaiting decision'], ['approved', 'Approved'], ['changes-requested', 'Changes requested']],
  me: [['', 'Anyone’s'], ['involved', 'Involving me'], ['assigned', 'Assigned to me'], ['requested', 'My review requested'], ['author', 'Opened by me']],
  draft: [['', 'Drafts and ready'], ['ready', 'Ready for review'], ['draft', 'Drafts only']],
};
const pfStore = () => `ty.pulls.filter.${PROJECT}`;
function pullFilter() {
  if (PL.filterFor !== PROJECT) {
    PL.filterFor = PROJECT;
    PL.filter = {};
    try {
      const saved = JSON.parse(localStorage.getItem(pfStore()) ?? '{}');
      for (const k of PF_KEYS) if (typeof saved[k] === 'string') PL.filter[k] = saved[k];
    } catch {}
  }
  return PL.filter;
}
function setPullFilter(k, val) {
  const f = pullFilter();
  if (val) f[k] = val;
  else delete f[k];
  try {
    localStorage.setItem(pfStore(), JSON.stringify(f));
  } catch {}
}
function matchPull(x, f, me) {
  const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
  const mine = (list) => (list ?? []).some((l) => same(l, me));
  if (f.repo && x.repo !== f.repo) return false;
  if (f.label && !(x.labels ?? []).some((l) => same(l, f.label))) return false;
  if (f.draft && x.draft !== (f.draft === 'draft')) return false;
  if (f.review === 'mine' && !mine(x.reviewers)) return false;
  if (f.review === 'not-mine' && (mine(x.reviewers) || same(x.author, me))) return false;
  if (f.review === 'approved' && x.review !== 'approved') return false;
  if (f.review === 'changes-requested' && x.review !== 'changes requested') return false;
  if (f.review === 'pending' && ['approved', 'changes requested'].includes(x.review)) return false;
  if (f.me === 'assigned' && !mine(x.assignees)) return false;
  if (f.me === 'requested' && !mine(x.requested)) return false;
  if (f.me === 'author' && !same(x.author, me)) return false;
  if (f.me === 'involved' && !(mine(x.assignees) || mine(x.requested) || same(x.author, me))) return false;
  return true;
}
const shownPulls = () => {
  const f = pullFilter();
  return pullGroups().filter((g) => g.pulls.some((x) => matchPull(x, f, S.views.pulls?.me ?? '')));
};

function pullFilterBar() {
  const f = pullFilter();
  const all = pullGroups().flatMap((g) => g.pulls);
  const repos = [...new Set([...repoNames(), ...all.map((x) => x.repo)])];
  const labels = [...new Set(all.flatMap((x) => x.labels ?? []))].sort((a, b) => a.localeCompare(b));
  if (f.label && !labels.includes(f.label)) labels.unshift(f.label);
  const opts = {
    repo: [['', 'All repos'], ...['root', ...repos.filter((r) => r !== 'root')].map((r) => [r, r])],
    label: [['', 'Any label'], ...labels.map((l) => [l, l])],
    ...PF_OPTS,
  };
  const names = { repo: 'Repo', label: 'Label', review: 'Review', me: 'Whose', draft: 'Draft' };
  const sel = (k) => `<label class="pick${f[k] ? ' on' : ''}"><select data-pf="${k}" aria-label="Filter by ${names[k].toLowerCase()}">${opts[k].map(([val, text]) => `<option value="${esc(val)}" ${(f[k] ?? '') === val ? 'selected' : ''}>${esc(text)}</option>`).join('')}</select></label>`;
  const active = PF_KEYS.some((k) => f[k]);
  return `<div class="fieldrow pfilter" role="group" aria-label="Filter pull requests">${PF_KEYS.map(sel).join('')}${active ? '<button class="link" type="button" id="pfClear">Clear</button>' : ''}</div>`;
}

function renderPullsList(p, head, banner) {
  const v = S.views.pulls;
  const groups = shownPulls();
  const total = pullGroups().length;
  $('#cPulls').textContent = total || '';
  if (!groups.some((g) => g.query === PL.sel)) PL.sel = narrow() ? null : (groups[0]?.query ?? null);
  const rows = groups
    .map(
      (g) => `<button class="row row2" type="button" data-pull="${esc(g.query)}" aria-current="${g.query === PL.sel}" title="${esc(g.title)}"
        aria-label="${esc(g.title)}, ${esc(g.pulls.map(pullId).join(', '))}${g.workspace ? `, open in workspace ${esc(g.workspace)}` : ''}">
        <span class="si">${g.workspace ? ICON.running : ICON.none}</span>
        <span class="l1"><span class="id">${esc(g.pulls.map((x) => '#' + x.number).join(' '))}</span>${g.pulls.map((x) => `<span class="rb"><span class="dot" style="background:${repoColor(x.repo)}"></span>${esc(x.repo)}</span>`).join('')}<span style="flex:1"></span><span class="lt muted">${esc(g.author)}</span></span>
        <span class="t">${g.pulls.every((x) => x.draft) ? '<span class="chip">draft</span> ' : ''}${esc(g.title)}${[...new Set(g.pulls.flatMap((x) => x.labels ?? []))].map((l) => ` <span class="chip">${esc(l)}</span>`).join('')}</span>
      </button>`,
    )
    .join('');
  const empty = !v
    ? `<div class="empty" style="height:auto;padding:40px 24px">${ICON.busy} Loading pull requests…</div>`
    : !v.gh
      ? `<div class="callout warn" style="margin:12px 16px">${WARN}<div class="grow"><b>The GitHub CLI isn’t installed.</b> Install <span class="mono">gh</span> and run <span class="mono">gh auth login</span> to list pull requests here. A pasted link or a branch name works without it.</div></div>`
      : groups.length
        ? ''
        : total
          ? '<div class="empty" style="height:auto;padding:40px 24px">No open pull request matches these filters.</div>'
          : '<div class="empty" style="height:auto;padding:40px 24px">No open pull requests.</div>';
  const meNote = v?.gh && !v.me && (pullFilter().me || ['mine', 'not-mine'].includes(pullFilter().review)) ? `<div class="callout warn" style="margin:12px 16px">${WARN}<div class="grow"><b>gh doesn’t know who you are.</b> Run <span class="mono">gh auth login</span> to filter by your reviews and assignments.</div></div>` : '';
  const filters = v?.gh && total ? `${pullFilterBar()}${groups.length < total ? `<div class="note pfcount">${groups.length} of ${total} shown</div>` : ''}` : '';
  const errors = (v?.errors ?? []).map((e) => `<div class="callout warn" style="margin:12px 16px">${WARN}<div class="grow">${esc(e)}</div></div>`).join('');
  p.innerHTML = `<div class="bar"><h1 style="white-space:nowrap">Pull requests</h1><span class="sp"></span><button class="btn sm" type="button" id="plFrom">From link…</button><button class="btn sm" type="button" id="plReload">Reload</button></div>
    ${filters}<div class="scroll">${banner}${errors}${meNote}${rows}${empty}</div>`;
  p.querySelectorAll('[data-pf]').forEach(
    (el) =>
      (el.onchange = () => {
        setPullFilter(el.dataset.pf, el.value);
        render();
        p.querySelector(`[data-pf="${el.dataset.pf}"]`)?.focus();
      }),
  );
  const clear = $('#pfClear');
  if (clear)
    clear.onclick = () => {
      for (const k of PF_KEYS) setPullFilter(k, '');
      render();
    };
  p.querySelectorAll('[data-pull]').forEach(
    (b) =>
      (b.onclick = () => {
        PL.sel = b.dataset.pull;
        PL.tab = null;
        render();
      }),
  );
  $('#plFrom').onclick = () => openNew({ from: '' });
  $('#plReload').onclick = () => {
    PL.details = {};
    S.views.pulls = null;
    render();
    loadView('pulls');
  };
}

async function loadPull(x) {
  const id = pullKey(x);
  if (PL.details[id]) return;
  PL.details[id] = { loading: true };
  try {
    PL.details[id] = await get(`/api/pulls/detail?repo=${encodeURIComponent(x.repo)}&number=${x.number}`);
  } catch (e) {
    PL.details[id] = { error: e.message };
  }
  if (S.view === 'pulls') render(false);
}

function renderPullsDetail() {
  const d = $('#paneDetail');
  const g = shownPulls().find((x) => x.query === PL.sel);
  if (!g) {
    d.innerHTML = `<div class="empty">${shownPulls().length ? 'Select a pull request' : pullGroups().length ? 'No open pull request matches these filters' : 'Open a pull request or a colleague’s branch as a workspace: every repo that has the branch gets it checked out, with its own stack.'}</div>`;
    return;
  }
  const pull = g.pulls.find((x) => pullId(x) === PL.tab) ?? g.pulls[0];
  const det = PL.details[pullKey(pull)];
  if (!det) loadPull(pull);
  const lines = det?.patch ? det.patch.split('\n') : [];
  const body = !det || det.loading
    ? `<div class="muted">${ICON.busy} Loading ${esc(pullId(pull))}…</div>`
    : det.error
      ? `<div class="callout err">${ICON.orphan}<div class="grow">${esc(det.error)}</div></div>`
      : `<div class="sect"><h3>Description</h3><div class="prbody">${det.body.trim() ? esc(det.body.trim()) : '<span class="muted">No description.</span>'}</div></div>
         <div class="sect"><h3>Files changed <span class="muted">· ${det.files.length} · <span style="color:var(--green)">+${det.additions}</span> <span style="color:var(--red)">−${det.deletions}</span></span></h3>
           <div class="files">${det.files.map((f) => `<div><span class="m" style="width:auto;min-width:64px"><span style="color:var(--green)">+${f.additions}</span> <span style="color:var(--red)">−${f.deletions}</span></span>${esc(f.path)}</div>`).join('') || '<span class="muted">None</span>'}</div></div>
         <div class="sect"><h3>Diff</h3>${lines.length ? `<pre class="term" style="height:auto;max-height:70vh;margin:0">${lines.slice(0, 4000).map(diffLine).join('\n')}</pre>${det.truncated || lines.length > 4000 ? `<p class="note" style="margin:0">The diff is long; the rest is on <a class="link" href="${esc(pull.url)}/files" target="_blank" rel="noopener">GitHub ${ICON.ext}</a>.</p>` : ''}` : '<span class="muted">No diff.</span>'}</div>`;
  d.innerHTML = `<div class="main"><div class="bar"><div class="crumbs"><b>${esc(g.title)}</b> <span class="mono">${esc(g.branch)}</span></div><span class="sp"></span>
      ${g.workspace ? `<button class="btn" type="button" id="plGo">Open workspace ${esc(g.workspace)}</button>` : '<button class="btn primary" type="button" id="plNew">Create workspace…</button>'}</div>
    <div class="content">
      <div class="tablewrap"><table class="table"><thead><tr><th>Repo</th><th>Pull request</th><th>Into</th><th>Checks</th><th>Review</th><th>Author</th></tr></thead><tbody>${g.pulls
        .map(
          (x) => `<tr><td>${repoChip(x.repo)}</td>
            <td><a class="link" href="${esc(x.url)}" target="_blank" rel="noopener">#${x.number} ${ICON.ext}</a> <span class="chip"><span class="sq" style="background:${PR_STATE[x.state] ?? 'var(--grey)'}"></span>${x.draft ? 'draft' : esc(x.state)}</span>${x.fork ? ' <span class="chip">fork</span>' : ''}</td>
            <td class="mono">${esc(x.base)}</td><td class="muted">${esc(x.checks)}</td><td class="muted">${esc(x.review || '—')}</td><td class="muted">${esc(x.author)}</td></tr>`,
        )
        .join('')}</tbody></table></div>
      ${g.pulls.length > 1 ? `<div><span class="seg">${g.pulls.map((x) => `<button type="button" data-pltab="${esc(pullId(x))}" aria-pressed="${x === pull}">${esc(pullId(x))}</button>`).join('')}</span></div>` : ''}
      ${body}
      <div class="cli">CLI <code>${esc(ty())} review ${esc(shq(g.query))}</code></div>
    </div></div>`;
  d.querySelectorAll('[data-pltab]').forEach(
    (b) =>
      (b.onclick = () => {
        PL.tab = b.dataset.pltab;
        render();
      }),
  );
  const open = $('#plGo');
  if (open) open.onclick = () => select(g.workspace);
  const nw = $('#plNew');
  if (nw) nw.onclick = () => openNew({ from: g.query });
}

// ---------- network ----------

const NET_WARNING = 'Treeyard serves plain HTTP, without encryption: use this only on a network you trust, or over a VPN such as Tailscale. Anyone with the link controls the workspaces on this machine.';

async function setNetwork(patch) {
  try {
    S.views.network = await post('/api/network', patch);
    await refresh();
    render();
  } catch (e) {
    fail(e);
  }
}

function renderNetworkList(p, head, banner) {
  const v = S.views.network;
  const on = v?.enabled ?? !!S.st.network?.enabled;
  const ports = v?.ports ?? !!S.st.network?.ports;
  const prop = (label, note, id, checked, enabled) =>
    `<div class="prop" style="grid-template-columns:minmax(0,1fr) auto"><span>${label}<div class="note">${note}</div></span><button class="switch" type="button" role="switch" id="${id}" aria-checked="${checked}" aria-label="${label}" ${enabled ? '' : 'disabled'}></button></div>`;
  p.innerHTML = `${head('Network')}<div class="scroll" style="padding:16px;display:grid;gap:12px;align-content:start">${banner}
    <p class="muted" style="margin:0">Use this Treeyard from another computer on the same network: the stacks run here, the browser runs there.</p>
    ${remote() ? `<div class="callout">${ICON.ok}<div class="grow"><b>This is a network session.</b> Treeyard and its stacks run on <span class="mono">${esc(location.hostname)}</span>. Opening VS Code or a terminal, debug configs, trusting hooks, AI agents, adding projects and these settings work on that computer only.</div></div>` : ''}
    ${prop('Network access', 'Other computers open Treeyard with the network link. Off: only this computer.', 'nwOn', on, !remote())}
    ${prop('Forward stack ports', 'Makes the ports of running stacks reachable at this computer’s network addresses, so service links open from other computers. Forwarded ports have no password.', 'nwPorts', on && ports, on && !remote())}
    <div class="callout warn">${WARN}<div class="grow">${esc(v?.warning ?? NET_WARNING)}</div></div>
    ${remote() ? '' : '<p class="note" style="margin:0">Settings live in <span class="mono">~/.treeyard/config.json</span>; the token of the link in <span class="mono">~/.treeyard/network.json</span>.</p>'}</div>`;
  $('#nwOn').onclick = () => {
    if (on) return setNetwork({ enabled: false });
    confirmBox('Turn on network access', `<p style="margin:0">${esc(NET_WARNING)}</p>`, 'Turn on', () => setNetwork({ enabled: true }));
  };
  $('#nwPorts').onclick = () => {
    if (ports) return setNetwork({ ports: false });
    confirmBox('Forward stack ports', '<p style="margin:0">Every device on the network can then open the ports of running stacks (web apps, databases) without a password. Use this only on a network you trust.</p>', 'Forward ports', () => setNetwork({ ports: true }));
  };
}

function renderNetworkDetail() {
  const d = $('#paneDetail');
  const v = S.views.network;
  const links = v?.links ?? [];
  const body = remote()
    ? `<div class="muted">You opened Treeyard on <span class="mono">${esc(location.hostname)}</span> over the network. Its links are shown on that computer only.</div>`
    : !v
      ? '<div class="muted">Loading…</div>'
      : !v.enabled
        ? '<div class="muted">Network access is off: Treeyard answers only on this computer.</div>'
        : links.length
          ? `<div class="tablewrap"><table class="table"><tbody>${links.map((l, i) => `<tr><td class="mono" style="overflow-wrap:anywhere">${esc(l)}</td><td style="text-align:right"><button class="btn sm" type="button" data-nl="${i}">Copy</button></td></tr>`).join('')}</tbody></table></div>
            <p class="note" style="margin:8px 0 0">One link per network address of this computer. A link carries the access token; a new browser tab needs the link again. “New link” replaces the token and signs out every other computer.</p>`
          : `<div class="callout warn">${WARN}<div class="grow">This computer has no network address right now. Connect it to a network and the links appear here.</div></div>`;
  d.innerHTML = `<div class="main"><div class="bar"><div class="crumbs"><b>Network</b></div><span class="sp"></span>
    ${v?.enabled && !remote() ? '<button class="btn" type="button" id="nwRotate">New link…</button>' : ''}</div>
    <div class="content">
    <div class="sect"><h3>Links for other computers</h3>${body}</div>
    ${v?.hosts?.length ? `<div class="sect"><h3>Accepted addresses</h3><div class="note mono" style="overflow-wrap:anywhere">${esc(v.hosts.join(' · '))}</div><p class="note" style="margin:0">Treeyard refuses other names. To use one (a DNS alias, a Tailscale name), add it to <span class="mono">networkHosts</span> in <span class="mono">~/.treeyard/config.json</span>.</p></div>` : ''}
    <div class="sect"><h3>Service links</h3><p class="muted" style="margin:0">${(v?.enabled ?? S.st.network?.enabled) && (v?.ports ?? S.st.network?.ports) ? 'Stack ports are forwarded: service links open from other computers, without a password.' : 'Stack ports stay on the host: from another computer you manage workspaces, but their service links open on the host only.'}</p></div>
    <div class="cli">CLI <code>${esc(ty())} ui --network</code></div></div></div>`;
  d.querySelectorAll('[data-nl]').forEach((b) => (b.onclick = () => copy(links[Number(b.dataset.nl)], 'Copied the network link')));
  const rot = $('#nwRotate');
  if (rot)
    rot.onclick = () =>
      confirmBox('Make a new network link', '<p style="margin:0">The current link stops working and every other computer is signed out. Send them the new link.</p>', 'Make new link', async () => {
        try {
          S.views.network = await post('/api/network/rotate');
          render();
        } catch (e) {
          fail(e);
        }
      });
}

function renderOrphansDetail() {
  const d = $('#paneDetail');
  const list = S.views.orphans ?? [];
  d.innerHTML = `<div class="main"><div class="bar"><div class="crumbs"><b>Orphaned stacks</b></div></div><div class="content">${
    list.length
      ? list
          .map(
            (o, i) => `<div class="callout warn">${ICON.orphan}<div class="grow"><b>${esc(o.composeProject)}</b> is ${o.running ? 'still running' : 'stopped'}, but ${esc(o.reason)}. ${o.ports.length ? `It holds ports ${esc(o.ports.join(', '))}.` : ''}
      <div class="acts"><button class="btn danger" type="button" data-prune="${i}">Remove stack and its data</button><span class="note">Labelled as owned by Treeyard; nothing else is touched.</span></div><div class="cli" style="margin-top:8px">CLI <code>${esc(ty())} prune</code></div></div></div>`,
          )
          .join('')
      : '<div class="empty">Nothing to clean up.</div>'
  }</div></div>`;
  d.querySelectorAll('[data-prune]').forEach(
    (b) =>
      (b.onclick = () => {
        const o = list[+b.dataset.prune];
        confirmBox('Remove orphaned stack', `<p style="margin:0">Removes <span class="mono">${esc(o.composeProject)}</span>: its containers, volumes (test data) and network${o.ports.length ? `, freeing ports ${esc(o.ports.join(', '))}` : ''}.</p>`, 'Remove stack', async () => {
          try {
            await post('/api/orphans/prune', { project: o.composeProject });
            toast(`Removed ${esc(o.composeProject)}`);
          } catch (e) {
            fail(e);
          }
          await loadView('orphans');
          refresh();
        });
      }),
  );
}

function renderUpdatesDetail() {
  const d = $('#paneDetail');
  const u = S.views.updates ?? S.st.update;
  const du = S.st.mode === 'desktop' ? S.st.desktopUpdate : null;
  const otaBusy = du?.supported && ['downloading', 'ready'].includes(du.status);
  d.innerHTML = `<div class="main"><div class="bar"><div class="crumbs"><b>Updates</b></div><span class="sp"></span><button class="btn" type="button" id="uNow">Check now</button></div>
    <div class="content">
      <div class="prop"><span class="k">Running</span><span class="v mono">${esc(S.st.version)}</span></div>
      ${
        otaBusy
          ? `<div class="callout"><div class="grow"><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><b style="font-size:14px">Treeyard ${esc(du.version ?? '')}</b>${u?.notes && u.latest === du.version ? `<a class="link" href="${esc(u.notes)}" target="_blank" rel="noopener">Release notes ${ICON.ext}</a>` : ''}</div>
            ${
              du.status === 'ready'
                ? `<p style="margin:8px 0">${ICON.ok} Downloaded. Restart Treeyard to finish the update${du.kind === 'deb' ? '; your system asks for your password to install the package' : ''}.</p>
              <div class="acts"><button class="btn primary" type="button" id="uRestart">Restart to update</button></div>
              <div class="note">Workspaces, stacks and settings stay as they are.${du.kind === 'deb' ? '' : ' Quitting Treeyard installs it too.'}</div>`
                : `<p style="margin:8px 0">${ICON.busy} Downloading in the background… ${esc(String(du.percent))}%</p><div class="note">Treeyard keeps working meanwhile.</div>`
            }</div></div>`
          : !u?.checked
          ? '<div class="callout"><div class="grow">Update checks are off.</div></div>'
          : u.error
            ? `<div class="callout"><div class="grow">${esc(u.error)}. That’s not a failure; Treeyard keeps working.</div></div>`
            : !u.newer
              ? `<div class="callout"><div class="grow">${ICON.ok} You’re on the latest ${esc(u.channel)} version.</div></div>`
              : `<div class="callout"><div class="grow"><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><b style="font-size:14px">Treeyard ${esc(u.latest)}</b><span class="chip">${esc(u.channel)}</span>${u.notes ? `<a class="link" href="${esc(u.notes)}" target="_blank" rel="noopener">Release notes ${ICON.ext}</a>` : ''}</div>
            ${u.breaking ? `<div class="callout warn" style="margin-top:8px">${ICON.orphan}<div class="grow"><b>Breaking change.</b> ${esc(u.latest)} may need changes to treeyard.config.ts; read the release notes first.<label class="note" style="display:flex;gap:6px;align-items:center;margin-top:6px"><input type="checkbox" id="uAck"> I’ve read the breaking change</label></div></div>` : '<p style="margin:8px 0">Read the release notes before updating.</p>'}
            ${
              S.st.mode === 'desktop'
                ? du?.supported && du.status !== 'error'
                  ? `<div class="acts"><button class="btn primary" type="button" id="uOta">Update to ${esc(u.latest)}</button></div>
              <div class="note">Downloads in the background, then asks you to restart. Workspaces, stacks and settings stay as they are.</div>`
                  : `${du?.status === 'error' ? `<div class="note" style="color:var(--yellow)">The update couldn’t be installed from here: ${esc(du.error ?? 'unknown error')}.</div>` : ''}<div class="acts"><a class="btn primary" href="${esc(u.download ?? u.notes ?? '')}" target="_blank" rel="noopener">Download ${esc(u.latest)}</a></div>
              <div class="note">Install the download over this version. Workspaces, stacks and settings stay as they are.</div>`
                : S.st.mode === 'machine'
                ? `<div class="note" style="margin-top:8px">${S.st.ops.length ? `<span style="color:var(--yellow)">Waiting: ${S.st.ops.length} operation${S.st.ops.length > 1 ? 's are' : ' is'} running. Stacks keep running either way.</span>` : 'Running stacks keep running.'}</div>
              <ol class="steps" id="uSteps" style="margin-top:10px" hidden>${['Verify signatures and provenance; install scripts are skipped', `Install ${u.latest} next to ${S.st.version}`, 'Health check: the new version loads every project', 'Back up the registry; the new version reads its format', 'Switch over and restart the service'].map((x) => `<li>${ICON.none}<span>${esc(x)}</span></li>`).join('')}</ol>
              <div class="term" id="uLog" style="height:auto;max-height:200px" hidden></div>
              <div id="uPrep"></div>
              <div class="acts"><button class="btn primary" type="button" id="uGo" ${u.breaking || S.st.ops.length ? 'disabled' : ''}>Prepare ${esc(u.latest)}</button></div>`
                : `<div class="sect" style="margin-top:6px"><h3>Update this project</h3>
              <div class="vsc" style="padding:0;width:auto"><div class="cmd"><code id="uCmd">${esc(u.command ?? '')}</code><button class="btn" type="button" id="uCopy" ${u.breaking ? 'disabled' : ''}>Copy</button></div></div>
              <div class="note">Run it in the main checkout, then <span class="mono">${esc(ty())} migrate</span>, and commit <span class="mono">package.json</span>, the lock file and the migrated <span class="mono">treeyard.config.ts</span>. Other root worktrees keep their own pinned version until they merge it.</div>
              <div class="acts"><button class="btn" type="button" id="uPreview">Preview the config change</button></div><div id="uPrep"></div></div>`
            }</div></div>`
      }
      ${S.st.machine?.previous ? `<div class="callout"><div class="grow">Previous version <span class="mono">${esc(S.st.machine.previous)}</span> is still installed.<div class="acts"><button class="btn" type="button" id="uBack">Roll back to ${esc(S.st.machine.previous)}</button></div></div></div>` : ''}
      <div class="cli">CLI <code>${S.st.mode === 'machine' ? 'ty service update · ty service rollback' : `${esc(ty())} update --check`}</code></div>
    </div></div>`;
  const ack = $('#uAck');
  const go = $('#uGo');
  if (ack)
    ack.onchange = () => {
      if (go) go.disabled = !ack.checked || S.st.ops.length > 0;
      if ($('#uCopy')) $('#uCopy').disabled = !ack.checked;
    };
  const machineOp = (path, body, okMsg) => {
    modalBusy = false;
    if (go) go.disabled = true;
    $('#uLog').hidden = false;
    $('#uLog').textContent = '';
    post(path, body)
      .then(({ op }) =>
        stream(op, (e) => {
          if (e.type === 'line') {
            $('#uLog').textContent += e.line + '\n';
            const lis = $('#uSteps')?.querySelectorAll('li') ?? [];
            const idx = /verif|install/.test(e.line) ? (/verif/.test(e.line) ? 0 : 1) : /health/.test(e.line) ? 2 : /backed up/.test(e.line) ? 3 : /switched|rolled back/.test(e.line) ? 4 : -1;
            for (let i = 0; i <= idx && $('#uSteps'); i++) lis[i].firstElementChild.outerHTML = ICON.ok;
          }
        }),
      )
      .then(({ done }) => {
        toast(done?.ok ? okMsg : `${ICON.fail} ${esc(done?.error ?? 'Update failed')}; Treeyard stayed on ${esc(S.st.version)}`, { error: !done?.ok });
        setTimeout(() => location.reload(), done?.ok ? 4000 : 0);
      }, fail);
  };
  const diffHtml = (changes) =>
    changes
      .map(
        (ch) => `<div class="sect" style="margin-top:8px"><h3>${esc(ch.name ?? 'This project')}: treeyard.config.ts</h3>${ch.applied.map((a) => `<div class="note">${esc(a.describe)}</div>`).join('')}
        <pre class="term" style="height:auto;max-height:30vh;margin:0">${ch.diff.map((l) => (l.t === '+' ? `<span class="g">+ ${esc(l.s)}</span>` : l.t === '-' ? `<span class="r">- ${esc(l.s)}</span>` : `<span class="d">  ${esc(l.s)}</span>`)).join('\n')}</pre></div>`,
      )
      .join('');
  const pv = $('#uPreview');
  if (pv)
    pv.onclick = async () => {
      pv.disabled = true;
      $('#uPrep').innerHTML = `<div class="note">${ICON.busy} Asking ${esc(u.latest)} how it would rewrite treeyard.config.ts…</div>`;
      try {
        const r = await get(`/api/updates/preview?version=${encodeURIComponent(u.latest)}`);
        $('#uPrep').innerHTML = r.error ? `<div class="note">${esc(r.error)}</div>` : r.applied.length ? diffHtml([{ name: S.st.project.name, ...r }]) : `<div class="note">${ICON.ok} ${esc(u.latest)} doesn’t change treeyard.config.ts.</div>`;
      } catch (e) {
        fail(e);
      }
      pv.disabled = false;
    };
  if (go)
    go.onclick = async () => {
      $('#uSteps').hidden = false;
      go.disabled = true;
      $('#uLog').hidden = false;
      $('#uLog').textContent = '';
      try {
        const { op } = await post('/api/machine/prepare', { version: u.latest });
        const { done, result } = await stream(op, (e) => e.type === 'line' && ($('#uLog').textContent += e.line + '\n'));
        if (!done?.ok) return toast(`${ICON.fail} ${esc(done?.error ?? 'Preparing failed')}; Treeyard stays on ${esc(S.st.version)}`, { error: true });
        const lis = $('#uSteps').querySelectorAll('li');
        for (let i = 0; i < 3; i++) lis[i].firstElementChild.outerHTML = ICON.ok;
        const needAck = result.breaking || result.changes.length;
        $('#uPrep').innerHTML = `${result.changes.length ? diffHtml(result.changes) + '<div class="note">Run <span class="mono">ty migrate</span> in each project after switching, and commit the result.</div>' : `<div class="note">${ICON.ok} No project’s treeyard.config.ts changes.</div>`}
          ${needAck ? `<label class="note" style="display:flex;gap:6px;align-items:center;margin-top:8px"><input type="checkbox" id="uAck2"> I’ve read the ${result.breaking ? 'breaking change and ' : ''}config diff</label>` : ''}
          <div class="acts"><button class="btn primary" type="button" id="uSwitch" ${needAck ? 'disabled' : ''}>Switch to ${esc(result.version)}</button></div>`;
        const a2 = $('#uAck2');
        if (a2) a2.onchange = () => ($('#uSwitch').disabled = !a2.checked);
        $('#uSwitch').onclick = () => machineOp('/api/machine/update', { version: result.version, ack: !!a2?.checked || !needAck }, `${ICON.ok} Updated to ${esc(result.version)}; the service restarts`);
      } catch (e) {
        fail(e);
      }
    };
  const back = $('#uBack');
  if (back) back.onclick = () => machineOp('/api/machine/rollback', {}, `${ICON.ok} Rolled back to ${esc(S.st.machine.previous)}; workspaces created meanwhile are kept`);
  if ($('#uOta'))
    $('#uOta').onclick = () => {
      $('#uOta').disabled = true;
      post('/api/desktop/update', { action: 'check' }).then(() => toast('Downloading the update in the background'), fail);
    };
  if ($('#uRestart'))
    $('#uRestart').onclick = () => {
      $('#uRestart').disabled = true;
      post('/api/desktop/update', { action: 'install' }).then(() => toast('Restarting to install the update…'), (e) => (($('#uRestart').disabled = false), fail(e)));
    };
  $('#uNow').onclick = async () => {
    if (S.st.mode === 'desktop' && S.st.desktopUpdate?.supported) post('/api/desktop/update', { action: 'check' }).catch(() => {});
    try {
      S.views.updates = await get('/api/updates?force=1');
      const x = S.views.updates;
      toast(!x.checked ? 'Update checks are off' : x.error ? esc(x.error) : x.newer ? `${esc(x.latest)} is available` : `Checked ${S.st.mode === 'desktop' ? 'GitHub' : 'npm'}: no newer version`);
      render();
    } catch (e) {
      fail(e);
    }
  };
  const cp = $('#uCopy');
  if (cp) cp.onclick = () => copy(u.command, 'Command copied');
}

// ---------- menus and dialogs ----------

let modalBusy = false;
function modal(html) {
  $('#rmBox').style.width = '';
  $('#rmBox').innerHTML = html;
  $('#rmScrim').hidden = false;
  const c = $('#mClose');
  if (c) c.onclick = () => ($('#rmScrim').hidden = true);
}
$('#rmScrim').onclick = (e) => {
  if (e.target.id === 'rmScrim' && !modalBusy) $('#rmScrim').hidden = true;
};
function confirmBox(title, body, okLabel, onOk) {
  modal(`<div class="mh">${esc(title)}</div><div class="mb">${body}</div><div class="mf"><span class="sp"></span><button class="btn" type="button" id="mClose">Cancel</button><button class="btn danger solid" type="button" id="mOk">${esc(okLabel)}</button></div>`);
  $('#mOk').onclick = () => {
    $('#rmScrim').hidden = true;
    onOk();
  };
}

function openMenu(btn, w) {
  const m = $('#menu');
  const r = btn.getBoundingClientRect();
  const stack = hasStack(w);
  m.innerHTML = `${remote() ? '' : `<button type="button" data-m="editor">Open in VS Code…<span class="kbd">E</span></button>
    <button type="button" data-m="agent">Open agent here</button>
    <button type="button" data-m="term">Open terminal here</button><hr>`}
    <button type="button" data-m="env">Copy environment as JSON</button>
    <button type="button" data-m="copy">Copy folder path</button><hr>
    ${stack && S.meta ? '<button type="button" data-m="seed">Re-seed test data</button>' : ''}
    <button type="button" data-m="addrepo">Add a repo…</button><hr>
    <button type="button" class="danger" data-m="rm">Remove workspace…</button>`;
  m.hidden = false;
  m.style.width = '';
  m.style.top = r.bottom + 4 + 'px';
  m.style.left = Math.max(8, r.right - 220) + 'px';
  m.querySelectorAll('button').forEach(
    (b) =>
      (b.onclick = () => {
        m.hidden = true;
        const k = b.dataset.m;
        if (k === 'editor') setTimeout(() => openVsc($('#vscBtn'), w));
        if (k === 'agent') openAgent(w);
        if (k === 'term') post(`/api/workspaces/${encodeURIComponent(w.key)}/terminal`).then((x) => toast(`Opened a terminal in ${esc(w.key)}: <span class="mono">${esc(x.command)}</span>`), fail);
        if (k === 'env') openEnv(w);
        if (k === 'seed') act(w, 'seed');
        if (k === 'addrepo') openAddRepo(w);
        if (k === 'copy') copy(w.path, 'Copied folder path');
        if (k === 'rm') openRemove(w.key);
      }),
  );
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('#menu') && !e.target.closest('#moreBtn') && !e.target.closest('#projBtn')) $('#menu').hidden = true;
  if (!e.target.closest('#vsc') && !e.target.closest('#vscBtn') && !e.target.closest('#rdyCode') && !e.target.closest('[data-m="editor"]')) $('#vsc').hidden = true;
});

async function openRolledBackLog(key) {
  try {
    const { lines } = await get(`/api/workspaces/${encodeURIComponent(key)}/rolled-back-log`);
    modal(`<div class="mh">Create log of ${esc(key)}</div><div class="mb"><pre class="term" style="height:auto;max-height:60vh;margin:0">${lines.map(colorLine).join('\n') || '<span class="muted">The log is empty.</span>'}</pre></div><div class="mf"><span class="sp"></span><button class="btn" type="button" id="mClose">Close</button></div>`);
  } catch (e) {
    fail(e);
  }
}

async function openEnv(w) {
  try {
    const env = await get(`/api/workspaces/${encodeURIComponent(w.key)}/env`);
    const text = JSON.stringify(env, null, 2);
    modal(`<div class="mh">Environment for agents and scripts</div><div class="mb"><pre class="term" style="height:auto;max-height:50vh;margin:0">${esc(text)}</pre>
      <div class="cli">CLI <code>${esc(ty())} env ${esc(w.key)} --json</code></div></div><div class="mf"><span class="sp"></span><button class="btn" type="button" id="mClose">Close</button><button class="btn primary" type="button" id="envCopy">Copy</button></div>`);
    $('#envCopy').onclick = () => copy(text);
  } catch (e) {
    fail(e);
  }
}

/** One shell word, quoted when it needs it, for commands people copy. */
const shq = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);

const diffLine = (l) => (l.startsWith('+') && !l.startsWith('+++') ? `<span class="g">${esc(l)}</span>` : l.startsWith('-') && !l.startsWith('---') ? `<span class="r">${esc(l)}</span>` : l.startsWith('@@') || l.startsWith('diff ') ? `<span class="d">${esc(l)}</span>` : esc(l));

async function openDiff(w) {
  modal(`<div class="mh">Diff of ${esc(w.key)} against each base</div><div class="mb"><div class="muted">${ICON.busy} Collecting…</div></div><div class="mf"><span class="sp"></span><button class="btn" type="button" id="mClose">Close</button></div>`);
  try {
    const list = await get(`/api/workspaces/${encodeURIComponent(w.key)}/diff`);
    const color = diffLine;
    const body = list.map((d) => `<div class="sect"><h3>${esc(d.repo)} <span class="muted">against ${esc(d.base)}</span></h3>${d.patch ? `<pre class="term" style="height:auto;max-height:45vh;margin:0">${d.patch.split('\n').slice(0, 4000).map(color).join('\n')}</pre>` : '<span class="muted">No changes</span>'}</div>`).join('');
    if ($('#rmScrim').hidden) return;
    modal(`<div class="mh">Diff of ${esc(w.key)} against each base</div><div class="mb">${body}<div class="cli">CLI <code>${esc(ty())} diff ${esc(w.key)}</code></div></div><div class="mf"><span class="sp"></span><button class="btn" type="button" id="mClose">Close</button></div>`);
    $('#rmBox').style.width = 'min(1000px, 100%)';
  } catch (e) {
    fail(e);
  }
}

async function openAgent(w) {
  try {
    const a = await post(`/api/workspaces/${encodeURIComponent(w.key)}/agent`);
    modal(`<div class="mh">Open agent here</div><div class="mb"><p style="margin:0">Start the agent in the root worktree, so this branch’s agent instructions, skills and hooks load. Run in a terminal:</p>
      <div class="vsc" style="padding:0;width:auto"><div class="cmd"><code>${esc(a.command)}</code><button class="btn" type="button" id="agCopy">Copy</button></div></div>
      <div class="note">Set the command with <span class="mono">agent.run</span> in treeyard.config.ts. CLI: <span class="mono">${esc(ty())} agent ${esc(w.key)}</span></div></div>
      <div class="mf"><span class="sp"></span><button class="btn" type="button" id="mClose">Close</button></div>`);
    $('#agCopy').onclick = () => copy(a.command, 'Command copied');
  } catch (e) {
    fail(e);
  }
}

function openAddRepo(w) {
  const avail = (S.meta?.repos ?? []).filter((r) => !w.repos.some((x) => x.name === r.name));
  if (!avail.length) return toast('Every repo from treeyard.config.ts is already in this workspace');
  modal(`<div class="mh">Add a repo to ${esc(w.key)}</div><div class="mb">
    <div class="nw-rows">${avail
      .map(
        (r, i) => `<div class="nw-row"><label class="nw-name"><input type="radio" name="arRepo" value="${esc(r.name)}" ${i ? '' : 'checked'} ${r.available ? '' : 'disabled'}><span class="mono">${esc(r.name)}</span></label>
      <input class="nw-in mono" id="ar_b_${i}" aria-label="${esc(r.name)} branch" spellcheck="false" value="${esc(`feature/${w.key}`)}">
      <select id="ar_x_${i}" aria-label="${esc(r.name)} base">${r.bases.map((b) => `<option value="${esc(b)}">from ${esc(b)}</option>`).join('')}${r.bases.map((b) => `<option value="@detached:${esc(b)}">detached at ${esc(b)}, no branch</option>`).join('')}</select>
      ${r.available ? '' : `<div class="nw-msg note">No checkout in the main project; run <span class="mono">git submodule update --init ${esc(r.path)}</span> there first.</div>`}</div>`,
      )
      .join('')}</div>
    <div class="note">The stack restarts with the repo’s services on the next start.</div></div>
    <div class="mf"><span class="sp"></span><button class="btn" type="button" id="mClose">Cancel</button><button class="btn primary" type="button" id="arGo">Add repo</button></div>`);
  $('#arGo').onclick = async () => {
    const sel = document.querySelector('input[name="arRepo"]:checked');
    if (!sel) return;
    const i = avail.findIndex((r) => r.name === sel.value);
    const pick = $(`#ar_x_${i}`).value;
    const at = pick.startsWith('@detached:') ? pick.slice(10) : null;
    const branch = normBranch($(`#ar_b_${i}`).value);
    // Detached at a base, or no branch typed: check the base out as is, without a new branch.
    const body = at !== null || !branch ? { name: sel.value, detached: true, base: at ?? pick } : { name: sel.value, branch, base: pick };
    $('#rmScrim').hidden = true;
    runOp(post(`/api/workspaces/${encodeURIComponent(w.key)}/add-repo`, body), w.key, (ok, e) => toast(ok ? `${ICON.ok} Added ${esc(body.name)} to ${esc(w.key)}${isRunning(w) ? '; start the stack again to run its services' : ''}` : `${ICON.fail} ${esc(e)}`));
  };
}

function openKeys() {
  const K = [['C', 'New workspace'], ['E', 'Open in VS Code'], ['T', 'Run tests'], ['J / K', 'Next / previous workspace'], ['P', 'Ports'], ['R', 'Pull requests'], ['⌘K / Ctrl K', 'Command menu'], ['Esc', 'Close dialog or menu'], ['?', 'This list']];
  modal(`<div class="mh">Keyboard shortcuts</div><div class="mb"><div class="files" style="font-family:var(--sans);font-size:13px;gap:8px">${K.map(([k, d]) => `<div><span class="kbd" style="min-width:70px;text-align:center">${k}</span><span>${d}</span></div>`).join('')}</div></div><div class="mf"><span class="sp"></span><button class="btn" type="button" id="mClose">Close</button></div>`);
}

async function openDoctor() {
  modal(`<div class="mh">Doctor</div><div class="mb"><div class="muted">${ICON.busy} Checking Docker, Git, memory, ports and the config…</div></div><div class="mf"><span class="sp"></span><button class="btn" type="button" id="mClose">Close</button></div>`);
  try {
    const checks = await get('/api/doctor');
    if ($('#rmScrim').hidden) return;
    modal(`<div class="mh">Doctor</div><div class="mb"><div class="files" style="font-family:var(--sans);font-size:13px;gap:6px">${checks
      .map((c) => `<div style="align-items:flex-start">${c.ok && !c.warn ? ICON.ok : c.ok ? WARN : ICON.fail}<b style="width:110px;flex:none">${esc(c.name)}</b><span class="muted">${esc(c.detail)}${c.fix && (!c.ok || c.warn) ? `<br><span class="note">${esc(c.fix)}</span>` : ''}</span>${c.name === 'Trust' && !c.ok ? ' <button class="link" type="button" id="docTrust">Review</button>' : ''}</div>`)
      .join('')}</div>
      <div class="cli">CLI <code>${esc(ty())} doctor</code></div></div><div class="mf"><span class="sp"></span><button class="btn" type="button" id="mClose">Close</button></div>`);
    const dt = $('#docTrust');
    if (dt) dt.onclick = () => openTrust();
  } catch (e) {
    fail(e);
  }
}

async function openTrust(key, ref, after) {
  try {
    const r = await get(`/api/trust${key ? `?key=${encodeURIComponent(key)}` : ref ? `?ref=${encodeURIComponent(ref)}` : ''}`);
    if (!r) return;
    if (r.trusted) return toast('Already trusted');
    modal(`<div class="mh">Review before Treeyard runs it</div><div class="mb">
      <p style="margin:0">${key ? `Files on ${esc(key)}’s branch. ` : ref ? `Files at ${esc(ref)}, which the new workspace checks out. ` : ''}${r.firstTime ? 'Treeyard runs these files from the repo: hooks and commands in the config, compose files and templates.' : 'These files changed since you last trusted them.'} Treeyard won’t run them until you trust this version.</p>
      ${r.changes.map((c) => `<div class="sect"><h3 class="mono">${esc(c.file)}</h3><pre class="term" style="height:auto;max-height:40vh;margin:0">${c.diff.map((l) => (l.t === '+' ? `<span class="g">+ ${esc(l.s)}</span>` : l.t === '-' ? `<span class="r">- ${esc(l.s)}</span>` : `<span class="d">  ${esc(l.s)}</span>`)).join('\n')}</pre></div>`).join('')}
    </div><div class="mf"><span class="sp"></span><button class="btn" type="button" id="mClose">Not now</button>${remote() ? '<span class="note">Trust is given in Treeyard on the host only.</span>' : '<button class="btn primary" type="button" id="trustOk">Trust this version</button>'}</div>`);
    ($('#trustOk') ?? {}).onclick = async () => {
      try {
        await post('/api/trust', key ? { key } : ref ? { ref } : {});
        $('#rmScrim').hidden = true;
        toast('Trusted; Treeyard asks again if these files change');
        if (after) after();
        else refresh();
      } catch (e) {
        fail(e);
      }
    };
  } catch (e) {
    fail(e);
  }
}

async function openRemove(key, resume = false) {
  const k = encodeURIComponent(key);
  let plan;
  try {
    plan = await get(`/api/workspaces/${k}/remove-plan`);
  } catch (e) {
    return fail(e);
  }
  const dirty = resume ? [] : plan.dirty;
  modal(`<div class="mh">Remove workspace</div><div class="mb">
    <div style="font-size:16px;font-weight:600">${esc(plan.key)}${plan.title !== plan.key ? ` · ${esc(plan.title)}` : ''}</div>
    ${plan.merged ? `<div class="callout">${ICON.ok}<div class="grow">Its branches were merged or deleted on origin.</div></div>` : ''}
    ${dirty.length ? `<div class="callout err">${ICON.fail}<div class="grow"><b>Can’t remove: uncommitted changes.</b> Commit, stash or discard them first. Submodule pointers in the root are ignored.
      <div class="files" style="margin-top:6px">${dirty.flatMap((d) => d.changes.map((c) => `<div><span class="m">${esc(c.code)}</span>${d.repo === 'root' ? '' : esc(d.repo) + '/'}${esc(c.file)}</div>`)).join('')}</div></div></div>` : ''}
    ${plan.unpushed.length ? `<div class="callout warn">${ICON.orphan}<div class="grow"><b>Unpushed commits:</b> ${plan.unpushed.map((u) => `${esc(u.repo)} is ${u.count} ahead`).join(', ')}. Branches stay in git; only the folders go.</div></div>` : ''}
    <div class="note mono">${esc(plan.path)}${plan.volumes.length ? ` · volumes ${esc(plan.volumes.join(', '))}` : ''}</div>
    <div class="sect"><h3>Removes, in this order</h3><ol class="steps" id="rmSteps">${plan.steps.map((x) => `<li>${ICON.none}<span>${esc(x)}</span></li>`).join('')}</ol></div>
    <div id="rmFail"></div>
    <div class="cli">CLI <code>${esc(ty())} rm ${esc(plan.key)}${resume ? ' --resume' : ''}</code></div></div>
    <div class="mf"><span class="sp"></span>
      <button class="btn" type="button" id="mClose">Cancel</button><button class="btn danger solid" type="button" id="rmGo" ${dirty.length ? 'disabled' : ''}>${resume ? 'Continue removal' : 'Remove workspace'}</button></div>`);
  const go = async (res) => {
    modalBusy = true;
    $('#rmGo').disabled = true;
    $('#mClose').disabled = true;
    $('#rmFail').innerHTML = '';
    const lis = $('#rmSteps').querySelectorAll('li');
    try {
      const { op } = await post(`/api/workspaces/${k}/remove`, { resume: res });
      const r = await stream(op, (e) => {
        if (e.type === 'step') {
          const li = lis[e.index];
          if (!li) return;
          li.className = e.status === 'running' ? 'doing' : e.status === 'done' ? 'done' : 'doing';
          li.firstElementChild.outerHTML = e.status === 'running' ? ICON.busy : e.status === 'done' ? ICON.ok : ICON.fail;
        }
      });
      modalBusy = false;
      if (r.done?.ok) {
        $('#rmScrim').hidden = true;
        if (S.selected === key) S.selected = null;
        toast(`Removed ${esc(key)}`);
      } else {
        $('#mClose').disabled = false;
        $('#rmFail').innerHTML = `<div class="callout err">${ICON.fail}<div class="grow"><b>${esc(r.done?.error ?? 'Removal failed')}</b>
          <div class="note">The finished steps are saved, so <span class="mono">${esc(ty())} rm ${esc(key)} --resume</span> continues here.${r.done?.logFile ? ` Log: ${esc(r.done.logFile)}` : ''}</div>
          <div class="acts"><button class="btn" type="button" id="rmRetry">Retry from that step</button></div></div></div>`;
        $('#rmRetry').onclick = () => go(true);
      }
    } catch (e) {
      modalBusy = false;
      $('#mClose').disabled = false;
      fail(e);
    }
    refresh();
  };
  $('#rmGo').onclick = () => go(resume);
}

// ---------- VS Code ----------

async function openVsc(btn, w) {
  if (remote()) return toast('VS Code opens on the host only');
  const p = $('#vsc');
  const r = btn.getBoundingClientRect();
  const k = encodeURIComponent(w.key);
  const draw = async () => {
    const info = await post(`/api/workspaces/${k}/code`, { mode: S.vsc.mode, reuse: S.vsc.reuse, open: false }).catch((e) => ({ error: e.message }));
    const folders = w.repos.map((x) => `${w.key}/${x.name}`);
    p.innerHTML = `<h5>Open ${esc(w.key)} in VS Code</h5>
      <label class="opt"><input type="radio" name="vscMode" value="workspace" ${S.vsc.mode === 'workspace' ? 'checked' : ''}><span>Workspace</span>
        <small>Root worktree${folders.length ? ' + ' + esc(folders.join(', ')) : ''}, so agent instructions and launch configs come from this branch. File: ${esc(w.key)}/${esc(w.key)}.code-workspace</small></label>
      <label class="opt"><input type="radio" name="vscMode" value="folder" ${S.vsc.mode === 'folder' ? 'checked' : ''}><span>Worktree folder only</span>
        <small>${esc(folders[0] ?? w.key)}${folders.length > 1 ? ` (the other ${folders.length - 1} repo${folders.length > 2 ? 's are' : ' is'} left out)` : ''}</small></label>
      <label class="chk"><input type="checkbox" id="vscReuse" ${S.vsc.reuse ? 'checked' : ''}> Reuse the current window</label>
      <div class="cmd"><code id="vscCmd">${esc(info.command ?? info.error ?? '')}</code><button class="btn" type="button" id="vscCopy">Copy</button></div>
      ${
        info.codePath
          ? `<div class="status">${ICON.ok}<span><span class="mono">code</span> found at <span class="mono">${esc(info.codePath)}</span></span></div>`
          : `<div class="status">${ICON.fail}<span><span class="mono">code</span> isn’t on your PATH, so Treeyard can’t start VS Code. Copy the command and run it after you install the CLI:<br>
            <span class="muted">macOS: in VS Code run “Shell Command: Install ‘code’ command in PATH”.<br>Linux: the .deb, .rpm and snap packages add it; check with <span class="mono">which code</span>.</span></span></div>`
      }
      <div class="row2"><button class="btn primary" type="button" id="vscOpen" ${info.codePath ? '' : 'disabled'}>Open VS Code</button></div>`;
    p.querySelectorAll('input[name="vscMode"]').forEach(
      (i) =>
        (i.onchange = async () => {
          S.vsc.mode = i.value;
          await draw();
          p.querySelector(`input[name="vscMode"][value="${S.vsc.mode}"]`)?.focus();
        }),
    );
    $('#vscReuse').onchange = async (e) => {
      S.vsc.reuse = e.target.checked;
      await draw();
      $('#vscReuse').focus();
    };
    $('#vscCopy').onclick = () => copy(info.command ?? '', 'Command copied');
    $('#vscOpen').onclick = async () => {
      p.hidden = true;
      try {
        const x = await post(`/api/workspaces/${k}/code`, { mode: S.vsc.mode, reuse: S.vsc.reuse, open: true });
        toast(x.opened ? `${ICON.ok} Opened ${S.vsc.mode === 'folder' ? esc(folders[0] ?? w.key) : esc(w.key) + '.code-workspace'} in VS Code` : 'Copy the command; code isn’t on your PATH');
      } catch (e) {
        fail(e);
      }
    };
  };
  await draw();
  p.hidden = false;
  const left = Math.min(Math.max(8, r.right - p.offsetWidth), innerWidth - p.offsetWidth - 8);
  p.style.left = Math.max(8, left) + 'px';
  p.style.top = Math.max(8, Math.min(r.bottom + 4, innerHeight - p.offsetHeight - 8)) + 'px';
}

// ---------- project settings (treeyard.config.ts) ----------

const CF_SECTIONS = [
  ['general', 'General', 'Name, base branch and ticket links'],
  ['workspaces', 'Workspaces', 'Folder and key pattern'],
  ['repos', 'Repos', 'Submodules and nested repos a workspace can include'],
  ['services', 'Services', 'Compose files, ports and memory'],
  ['tools', 'Tools', 'Agent and terminal commands'],
  ['limits', 'Limits', 'Running stacks, memory and caches'],
];
const CF_LIMITS = [
  ['maxRunning', 'Stacks running at once', '3'],
  ['memoryPerStack', 'GB per stack without declared memory', '2'],
  ['idleStopMinutes', 'Stop idle stacks after (minutes, 0 = never)', '120'],
  ['cacheMaxAgeDays', 'Evict unused caches after (days)', '30'],
  ['cacheMaxGb', 'Keep caches under (GB)', '20'],
];
const clone = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const portsText = (ports) => Object.entries(ports ?? {}).map(([k, v]) => `${k}=${v}`).join(', ');
const parsePorts = (t) => {
  const out = {};
  for (const part of t.split(/[,\s]+/).filter(Boolean)) {
    const [k, v] = part.split('=');
    out[k.trim()] = Number(v);
  }
  return out;
};
const listText = (l) => (l ?? []).join(', ');
const parseList = (t) => t.split(/[,\n]+/).map((x) => x.trim()).filter(Boolean);

async function loadConfigView() {
  const c = await get('/api/config');
  S.cfg = { loaded: c, draft: clone(c.values), error: null, saving: false };
}

/** The edits between what was loaded and the draft, as path/value operations for the server. */
function cfgOps() {
  const a = S.cfg.loaded.values;
  const b = S.cfg.draft;
  const ops = [];
  const set = (path, from, to, empty = (v) => v === '' || v === null || v === undefined) => {
    if (same(from, to)) return;
    ops.push(empty(to) ? { path } : { path, value: to });
  };
  set(['name'], a.name, b.name);
  set(['base'], a.base, b.base);
  set(['tracker'], a.tracker, b.tracker);
  if (a.cache !== b.cache) ops.push(b.cache ? { path: ['cache'] } : { path: ['cache'], value: false });
  set(['workspaces', 'dir'], a.workspaces.dir, b.workspaces.dir);
  set(['workspaces', 'keyPattern'], a.workspaces.keyPattern, b.workspaces.keyPattern);
  for (const [k] of CF_LIMITS) set(['limits', k], a.limits[k], b.limits[k]);
  for (const k of ['agent', 'terminal']) if (!same(a[k], b[k])) ops.push(b[k].length ? { path: [k, 'run'], value: b[k] } : { path: [k] });
  const ra = a.repos;
  const rb = b.repos;
  for (const n of Object.keys(ra)) if (!rb[n]) ops.push({ path: ['repos', n] });
  for (const [n, r] of Object.entries(rb)) {
    if (!ra[n]) {
      ops.push({ path: ['repos', n], value: Object.fromEntries(Object.entries(r).filter(([, v]) => v !== '' && !(Array.isArray(v) && !v.length))) });
      continue;
    }
    set(['repos', n, 'path'], ra[n].path, r.path);
    set(['repos', n, 'base'], ra[n].base, r.base);
    set(['repos', n, 'services'], ra[n].services, r.services, (v) => !v.length);
  }
  if (!a.compose && b.compose?.files.length) ops.push({ path: ['compose'], value: { files: b.compose.files, ...(b.compose.mainProject ? { mainProject: b.compose.mainProject } : {}), services: b.compose.services } });
  else if (a.compose && !b.compose?.files.length) ops.push({ path: ['compose'] });
  else if (a.compose && b.compose) {
    set(['compose', 'files'], a.compose.files, b.compose.files);
    set(['compose', 'mainProject'], a.compose.mainProject, b.compose.mainProject);
    const sa = a.compose.services;
    const sb = b.compose.services;
    for (const n of Object.keys(sa)) if (!sb[n]) ops.push({ path: ['compose', 'services', n] });
    for (const [n, s] of Object.entries(sb)) {
      if (!sa[n]) {
        ops.push({ path: ['compose', 'services', n], value: Object.fromEntries(Object.entries(s).filter(([, v]) => v !== '' && v !== null && !(typeof v === 'object' && !Object.keys(v).length))) });
        continue;
      }
      set(['compose', 'services', n, 'ports'], sa[n].ports, s.ports, (v) => !Object.keys(v).length);
      set(['compose', 'services', n, 'http'], sa[n].http, s.http);
      set(['compose', 'services', n, 'memory'], sa[n].memory, s.memory);
      set(['compose', 'services', n, 'optional'], sa[n].optional, s.optional);
    }
  }
  return ops;
}

function renderConfigList(p, head, banner) {
  const c = S.cfg;
  p.innerHTML = `${head('Project settings')}<div class="scroll">${banner}${CF_SECTIONS.map(
    ([id, t, note]) => `<button class="row cf-nav" type="button" data-cfs="${id}" style="grid-template-columns:minmax(0,1fr);height:auto;padding:10px 16px"><span style="display:grid"><span>${t}</span><span class="note">${note}</span></span></button>`,
  ).join('')}
    ${c?.loaded ? `<div class="note" style="padding:12px 16px">Saved to <span class="mono" style="overflow-wrap:anywhere">${esc(c.loaded.file)}</span>. Commands, checks and hooks stay in the file; this page leaves them as written, comments included.</div>` : ''}</div>`;
  p.querySelectorAll('[data-cfs]').forEach(
    (b) =>
      (b.onclick = () => {
        const t = $(`#cf-${b.dataset.cfs}`);
        if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }),
  );
}

function cfField(label, note, input) {
  return `<label class="cf-f"><span>${label}${note ? `<span class="note">${note}</span>` : ''}</span>${input}</label>`;
}
const cfIn = (path, value, attrs = '') => `<input ${attrs.includes('class=') ? '' : 'class="nw-in"'} data-cf="${esc(path)}" value="${esc(value ?? '')}" spellcheck="false" autocomplete="off" ${attrs}>`;

function renderConfigDetail() {
  const d = $('#paneDetail');
  const c = S.cfg;
  if (!c) {
    const msg = remote() ? `<div class="callout warn">${WARN}<div class="grow">Project settings open in Treeyard on the host only.</div></div>` : `<div class="muted">${S.st.project.configError ? 'treeyard.config.ts doesn’t load; fix it in the file first.' : 'Loading…'}</div>`;
    d.innerHTML = `<div class="main"><div class="bar"><div class="crumbs"><b>Project settings</b></div></div><div class="content">${msg}</div></div>`;
    return;
  }
  const v = c.draft;
  const ro = c.loaded.readOnly || remote();
  const dirty = cfgOps().length;
  const repoNames = Object.keys(v.repos);
  const svcNames = Object.keys(v.compose?.services ?? {});
  const repoRows = Object.entries(v.repos)
    .map(
      ([n, r]) => `<tr><td class="mono">${esc(n)}</td><td>${cfIn(`repos.${n}.path`, r.path, 'placeholder="services/api"')}</td><td>${cfIn(`repos.${n}.base`, r.base, `placeholder="${esc(v.base || 'main')}"`)}</td>
      <td><div class="cf-chips">${svcNames.map((s) => `<label class="pick${r.services.includes(s) ? ' on' : ''}"><input type="checkbox" data-cfrs="${esc(n)}" value="${esc(s)}" ${r.services.includes(s) ? 'checked' : ''}>${esc(s)}</label>`).join('') || '<span class="note">No services</span>'}</div></td>
      <td><button class="ibtn" type="button" data-cfdel="repos.${esc(n)}" aria-label="Remove ${esc(n)}">✕</button></td></tr>`,
    )
    .join('');
  const svcRows = Object.entries(v.compose?.services ?? {})
    .map(
      ([n, s]) => `<tr><td class="mono">${esc(n)}</td><td>${cfIn(`svc.${n}.ports`, portsText(s.ports), 'placeholder="API_PORT=1" class="nw-in mono"')}</td>
      <td><select class="nw-in" data-cf="svc.${esc(n)}.http"><option value="">—</option>${Object.keys(s.ports).map((k) => `<option ${s.http === k ? 'selected' : ''}>${esc(k)}</option>`).join('')}</select></td>
      <td>${cfIn(`svc.${n}.memory`, s.memory ?? '', 'type="number" min="0" step="0.05" placeholder="GB" style="width:80px"')}</td>
      <td>${cfIn(`svc.${n}.optional`, s.optional, 'placeholder="Always on"')}</td>
      <td><button class="ibtn" type="button" data-cfdel="svc.${esc(n)}" aria-label="Remove ${esc(n)}">✕</button></td></tr>`,
    )
    .join('');
  d.innerHTML = `<div class="main"><div class="bar"><div class="crumbs"><b>Project settings</b> <span class="mono muted">${esc(c.loaded.file.split('/').pop())}</span></div><span class="sp"></span>
    <span class="note" id="cfDirty">${dirty ? `${dirty} unsaved change${dirty > 1 ? 's' : ''}` : 'Saved'}</span>
    <button class="btn" type="button" id="cfReset" ${dirty ? '' : 'disabled'}>Discard</button>
    <button class="btn primary" type="button" id="cfSave" ${dirty && !ro && !c.saving ? '' : 'disabled'}>${c.saving ? 'Saving…' : 'Save'}</button></div>
    <div class="content cf">
    ${c.error ? `<div class="callout err">${ICON.fail}<div class="grow"><b>Not saved.</b> <span style="white-space:pre-wrap">${esc(c.error)}</span></div></div>` : ''}
    ${c.loaded.readOnly ? `<div class="callout warn">${WARN}<div class="grow"><b>Read only.</b> ${esc(c.loaded.readOnly)}; edit treeyard.config.ts in your editor.</div></div>` : ''}
    ${remote() ? `<div class="callout warn">${WARN}<div class="grow">Project settings can be changed in Treeyard on the host only.</div></div>` : ''}
    <fieldset class="cf-body" ${ro ? 'disabled' : ''}>
    <div class="sect" id="cf-general"><h3>General</h3><div class="cf-grid">
      ${cfField('Name', 'Stack and image names; lowercase letters, digits and dashes', cfIn('name', v.name, 'class="nw-in mono"'))}
      ${cfField('Base branch', 'New branches start here', cfIn('base', v.base, 'placeholder="main" class="nw-in mono"'))}
      ${cfField('Ticket link', '<span class="mono">{key}</span> is replaced by the workspace key', cfIn('tracker', v.tracker, 'placeholder="https://tracker.example.com/browse/{key}"'))}
      ${cfField('Reuse caches', 'Images and seeded snapshots from the same inputs', `<span><button class="switch" type="button" role="switch" id="cfCache" aria-checked="${v.cache}" aria-label="Reuse caches"></button></span>`)}
    </div></div>
    <div class="sect" id="cf-workspaces"><h3>Workspaces</h3><div class="cf-grid">
      ${cfField('Folder', 'Relative to the main checkout', cfIn('workspaces.dir', v.workspaces.dir, `placeholder="../treeyard/${esc(v.name)}" class="nw-in mono"`))}
      ${cfField('Key pattern', 'Regular expression; empty accepts ABC-123 or a lowercase slug', cfIn('workspaces.keyPattern', v.workspaces.keyPattern, 'placeholder="^[A-Z]+-\\d+$" class="nw-in mono"'))}
    </div></div>
    <div class="sect" id="cf-repos"><h3>Repos</h3>
      <div class="tablewrap"><table class="table cf-table"><thead><tr><th>Name</th><th>Path</th><th>Base</th><th>Turns on</th><th></th></tr></thead><tbody>${repoRows || '<tr><td colspan="5" class="muted">Root only. Add the submodules or nested repos a workspace can include.</td></tr>'}</tbody></table></div>
      <div class="cf-add"><input class="nw-in mono" id="cfNewRepo" placeholder="New repo name, e.g. api" spellcheck="false"><button class="btn sm" type="button" id="cfAddRepo">Add repo</button></div>
    </div>
    <div class="sect" id="cf-services"><h3>Services</h3><div class="cf-grid">
      ${cfField('Compose files', 'Relative to the root worktree, in merge order', cfIn('compose.files', listText(v.compose?.files), 'placeholder="docker-compose.treeyard.yml" class="nw-in mono"'))}
      ${cfField('Main stack project', 'Compose project of the main checkout’s own stack', cfIn('compose.mainProject', v.compose?.mainProject ?? '', `placeholder="${esc(S.st.project.root?.split('/').pop() ?? '')}" class="nw-in mono"`))}
    </div>
      <div class="tablewrap"><table class="table cf-table"><thead><tr><th>Service</th><th>Ports (env = offset 1–99)</th><th>Link</th><th>Memory</th><th>Optional label</th><th></th></tr></thead><tbody>${svcRows || '<tr><td colspan="6" class="muted">No services yet.</td></tr>'}</tbody></table></div>
      <div class="cf-add"><input class="nw-in mono" id="cfNewSvc" placeholder="Service name from the compose file" spellcheck="false" ${v.compose?.files.length ? '' : 'disabled'}><button class="btn sm" type="button" id="cfAddSvc" ${v.compose?.files.length ? '' : 'disabled'}>Add service</button></div>
    </div>
    <div class="sect" id="cf-tools"><h3>Tools</h3><div class="cf-grid">
      ${cfField('Agent command', 'For “Open agent here”, run in the root worktree', cfIn('agent', v.agent.map(shq).join(' '), 'placeholder="claude" class="nw-in mono"'))}
      ${cfField('Terminal command', '<span class="mono">{{TY_ROOT}}</span> is the root worktree; empty uses the system terminal', cfIn('terminal', v.terminal.map(shq).join(' '), 'placeholder="system terminal" class="nw-in mono"'))}
    </div></div>
    <div class="sect" id="cf-limits"><h3>Limits</h3><div class="cf-grid">
      ${CF_LIMITS.map(([k, label, def]) => cfField(label, '', cfIn(`limits.${k}`, v.limits[k] ?? '', `type="number" min="0" step="any" placeholder="${def}"`))).join('')}
    </div></div>
    </fieldset>
    <div class="cli">Saves to <code>${esc(c.loaded.file)}</code>; review the change with <code>git diff</code> and commit it like any other.</div>
    </div></div>`;
  bindConfig(d);
}

/** Splits a data-cf path: kind, then a name that may itself hold dots, then the field (repos.<name>.path). */
function cfPath(path) {
  const i = path.indexOf('.');
  if (i < 0) return [path];
  const a = path.slice(0, i);
  if (a !== 'repos' && a !== 'svc') return [a, path.slice(i + 1)];
  const j = path.lastIndexOf('.');
  return [a, path.slice(i + 1, j), path.slice(j + 1)];
}

function cfSetPath(path, raw) {
  const v = S.cfg.draft;
  const [a, b, c] = cfPath(path);
  const num = (x) => (x === '' ? null : Number(x));
  if (a === 'name' || a === 'base' || a === 'tracker') v[a] = raw.trim();
  else if (a === 'workspaces') v.workspaces[b] = raw.trim();
  else if (a === 'limits') v.limits[b] = num(raw);
  else if (a === 'agent' || a === 'terminal') v[a] = splitArgs(raw);
  else if (a === 'repos') v.repos[b][c] = raw.trim();
  else if (a === 'compose') {
    v.compose ??= { files: [], mainProject: '', services: {} };
    if (b === 'files') v.compose.files = parseList(raw);
    else v.compose.mainProject = raw.trim();
  } else if (a === 'svc') {
    const s = v.compose.services[b];
    if (c === 'ports') {
      s.ports = parsePorts(raw);
      // A link to a port that's gone would fail validation while the select shows none.
      if (s.http && !(s.http in s.ports)) s.http = '';
    }
    else if (c === 'memory') s.memory = num(raw);
    else s[c] = raw.trim();
  }
}

function cfDirtyNote() {
  const n = cfgOps().length;
  $('#cfDirty').textContent = n ? `${n} unsaved change${n > 1 ? 's' : ''}` : 'Saved';
  $('#cfReset').disabled = !n;
  $('#cfSave').disabled = !n || !!S.cfg.loaded.readOnly || remote() || S.cfg.saving;
}

function bindConfig(d) {
  d.querySelectorAll('[data-cf]').forEach((el) =>
    el.addEventListener('input', () => {
      cfSetPath(el.dataset.cf, el.value);
      cfDirtyNote();
    }),
  );
  // Ports decide which link options exist: refresh that row's select in place, so focus and clicks aren't lost.
  d.querySelectorAll('[data-cf$=".ports"]').forEach((el) =>
    el.addEventListener('change', () => {
      const name = cfPath(el.dataset.cf)[1];
      const s = S.cfg.draft.compose.services[name];
      const sel = [...d.querySelectorAll('select[data-cf]')].find((x) => x.dataset.cf === `svc.${name}.http`);
      if (sel) sel.innerHTML = `<option value="">—</option>${Object.keys(s.ports).map((k) => `<option ${s.http === k ? 'selected' : ''}>${esc(k)}</option>`).join('')}`;
    }),
  );
  // Adding a service needs compose files; typing them enables it without a re-render.
  d.querySelectorAll('[data-cf="compose.files"]').forEach((el) =>
    el.addEventListener('input', () => {
      const off = !S.cfg.draft.compose?.files.length;
      $('#cfNewSvc').disabled = off;
      $('#cfAddSvc').disabled = off;
    }),
  );
  d.querySelectorAll('[data-cfrs]').forEach(
    (el) =>
      (el.onchange = () => {
        const r = S.cfg.draft.repos[el.dataset.cfrs];
        r.services = el.checked ? [...new Set([...r.services, el.value])] : r.services.filter((s) => s !== el.value);
        el.parentElement.classList.toggle('on', el.checked);
        cfDirtyNote();
      }),
  );
  d.querySelectorAll('[data-cfdel]').forEach(
    (b) =>
      (b.onclick = () => {
        const i = b.dataset.cfdel.indexOf('.');
        const kind = b.dataset.cfdel.slice(0, i);
        const name = b.dataset.cfdel.slice(i + 1);
        if (kind === 'repos') delete S.cfg.draft.repos[name];
        else {
          delete S.cfg.draft.compose.services[name];
          for (const r of Object.values(S.cfg.draft.repos)) r.services = r.services.filter((s) => s !== name);
        }
        renderConfigDetail();
      }),
  );
  $('#cfCache').onclick = () => {
    S.cfg.draft.cache = !S.cfg.draft.cache;
    $('#cfCache').setAttribute('aria-checked', String(S.cfg.draft.cache));
    cfDirtyNote();
  };
  const add = (inp, fn) => {
    const n = $(inp).value.trim();
    if (!/^[a-zA-Z0-9][\w.-]*$/.test(n) || n === 'root' || n in Object.prototype) return toast(`Use letters, digits, “.”, “_” or “-”; “${esc(n)}” is reserved or not allowed`, { error: true });
    fn(n);
    renderConfigDetail();
  };
  $('#cfAddRepo').onclick = () => add('#cfNewRepo', (n) => (S.cfg.draft.repos[n] ??= { path: '', base: '', services: [] }));
  $('#cfAddSvc').onclick = () =>
    add('#cfNewSvc', (n) => {
      S.cfg.draft.compose ??= { files: [], mainProject: '', services: {} };
      S.cfg.draft.compose.services[n] ??= { ports: {}, http: '', memory: null, optional: '' };
    });
  $('#cfReset').onclick = () => {
    S.cfg.draft = clone(S.cfg.loaded.values);
    S.cfg.error = null;
    renderConfigDetail();
  };
  $('#cfSave').onclick = saveConfigView;
}

async function saveConfigView() {
  const c = S.cfg;
  c.saving = true;
  c.error = null;
  renderConfigDetail();
  let r;
  try {
    r = await post('/api/config', { hash: c.loaded.hash, ops: cfgOps() });
  } catch (e) {
    c.saving = false;
    c.error = e.message;
    return renderConfigDetail();
  }
  // Saved: what follows is reading it back, and a failure there isn't a failed save.
  toast(`${ICON.ok} Saved treeyard.config.ts${r.configError ? '; it doesn’t load: ' + esc(r.configError) : ''}`, { error: !!r.configError });
  S.cfg = null;
  S.meta = null;
  if (!r.configError) await loadConfigView().catch(fail);
  await refresh();
  renderConfigDetail();
}

// ---------- new workspace ----------

const N = { op: null, opener: null, timer: null, plan: null, seq: 0, fromSeq: 0, pref: {} };
const normKey = () => {
  const raw = $('#nKey').value.trim();
  const m = raw.match(/([A-Za-z][A-Za-z0-9]*-\d+)(?!.*[A-Za-z][A-Za-z0-9]*-\d+)/);
  const k = /[/\s]/.test(raw) && m ? m[1] : raw;
  return /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(k) ? k.toUpperCase() : k;
};
const slug = (t) =>
  t
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .split('-')
    .slice(0, 4)
    .join('-');
const normBranch = (b) => b.trim().replace(/^refs\/heads\//, '').replace(/^origin\//, '');

function nRows() {
  const meta = S.meta;
  const rows = [{ id: 'root', name: 'root', fixed: true, bases: meta.rootBases, available: true }, ...meta.repos.map((r) => ({ id: r.name, ...r }))];
  return rows;
}

function nBuild() {
  const rows = nRows();
  $('#nRepos').innerHTML = rows
    .map((r, i) =>
      !r.available
        ? `<div class="nw-row off" data-r="${i}"><span class="nw-name"><input type="checkbox" disabled aria-label="${esc(r.name)} has no checkout"><span class="mono">${esc(r.name)}</span></span><div class="note" style="grid-column:2 / -1">No checkout in the main project; run <span class="mono">git submodule update --init ${esc(r.path)}</span> there to use it.</div></div>`
        : `<div class="nw-row" data-r="${i}"><label class="nw-name"><input type="checkbox" id="r_${i}" ${r.fixed ? 'checked disabled' : ''} aria-label="Include ${esc(r.name)}"><span class="mono">${esc(r.name)}</span></label>
       <input class="nw-in mono" id="b_${i}" aria-label="${esc(r.name)} branch" spellcheck="false" autocomplete="off">
       <select id="x_${i}" aria-label="${esc(r.name)} base"><optgroup label="New or existing branch">${r.bases.map((b) => `<option value="${esc(b)}">${r.fixed ? 'new from' : 'from'} ${esc(b)}</option>`).join('')}</optgroup><optgroup label="No branch, for review">${r.bases.map((b) => `<option value="@detached:${esc(b)}">detached at ${esc(b)}</option>`).join('')}</optgroup></select>
       <div class="nw-msg note" id="m_${i}"></div></div>`,
    )
    .join('');
  rows.forEach((r, i) => {
    if (!r.available) return;
    $('#b_' + i).addEventListener('input', (e) => {
      e.target.dataset.touched = '1';
      nPreview();
    });
    $('#x_' + i).addEventListener('input', () => nDetach(i));
    if (!r.fixed) $('#r_' + i).addEventListener('input', nPreview);
  });
  const svcs = S.meta.services;
  const hostable = svcs.filter((s) => s.host);
  const optional = svcs.filter((s) => s.optional);
  $('#nOpts').innerHTML =
    hostable.map((s) => `<label class="nw-opt"><span>${esc(s.name)}</span><select data-rt="${esc(s.name)}"><option value="docker">Docker</option><option value="host">Host (prints command)</option><option value="off">Off</option></select></label>`).join('') +
    optional.map((s) => `<label class="nw-opt"><span>${esc(s.optional)}</span><select data-opt="${esc(s.name)}"><option value="off">Off</option><option value="on">On</option></select></label>`).join('') +
    `<label class="nw-opt"><span>Ports</span><select id="nPorts"><option value="auto">Port block</option><option value="none">Internal only</option></select></label>
     <label class="nw-opt"><span>Caches</span><select id="nShare"><option value="on">Reuse</option><option value="off">Build everything</option></select></label>`;
  $('#nOpts').querySelectorAll('select').forEach((s) => s.addEventListener('input', nPreview));
}

/** A "detached at <base>" choice checks out the base itself, so the row needs no branch name. */
function nDetach(i) {
  const b = $('#b_' + i);
  const at = $('#x_' + i).value.startsWith('@detached:');
  if (at && b.dataset.saved === undefined) {
    b.dataset.saved = b.dataset.touched ? b.value : '';
    b.value = '';
  } else if (!at && b.dataset.saved !== undefined) {
    b.value = b.dataset.saved;
    delete b.dataset.saved;
  }
  nPreview();
}

function nState() {
  const key = normKey();
  const title = $('#nTitle').value.trim();
  const rows = nRows().map((r, i) => {
    if (!r.available) return { ...r, i, on: false };
    const b = $('#b_' + i);
    const sel = $('#x_' + i).value;
    const ref = sel === '@pr';
    const at = sel.startsWith('@detached:') ? sel.slice(10) : null;
    const branch = normBranch(b.value);
    // Untouched: the server names the branch (feature/<key>-<title>). Cleared: no branch, detached at the base.
    const auto = !b.dataset.touched && at === null && !ref;
    const detached = ref || at !== null || (!auto && !branch);
    return { ...r, i, on: !!r.fixed || $('#r_' + i).checked, branch: auto ? undefined : branch, base: at ?? (ref ? r.bases[0] : sel), detached, ref, auto, at };
  });
  const root = rows[0];
  const repos = rows.slice(1).filter((r) => r.on);
  const choice = (r) => (r.ref ? { detached: true, branch: r.branch } : r.detached ? { detached: true, base: r.base } : { branch: r.branch, base: r.base });
  const runtimes = {};
  $('#nOpts')
    .querySelectorAll('[data-rt]')
    .forEach((s) => {
      if (s.value !== 'docker') runtimes[s.dataset.rt] = s.value;
    });
  const optional = [...$('#nOpts').querySelectorAll('[data-opt]')].filter((s) => s.value === 'on').map((s) => s.dataset.opt);
  const input = {
    key,
    title: title || undefined,
    root: choice(root),
    repos: repos.map((r) => ({ name: r.name, ...choice(r) })),
    runtimes,
    optional,
    ports: $('#nPorts').value === 'auto',
    cache: $('#nShare').value === 'on',
  };
  return { key, title, rows, root, repos, input };
}

/** The CLI form of the dialog; `planned` names the branches the server picked for untouched rows. */
function nCli(st, planned = {}) {
  const def = (r) => r.bases[0];
  const spec = (r) => (r.ref ? `${r.branch}@detached` : r.detached ? `${r.base === def(r) ? '' : r.base}@detached` : `${r.branch ?? planned[r.name]?.branch ?? ''}${r.base !== def(r) ? '@' + r.base : ''}`);
  const rootSpec = spec(st.root);
  return (
    `${ty()} add${st.key ? ' ' + shq(st.key) : ''}` +
    (st.title ? ` --title ${/^[^"$\`\\!]*$/.test(st.title) ? `"${st.title}"` : shq(st.title)}` : '') +
    (rootSpec ? ` ${shq(`root=${rootSpec}`)}` : '') +
    st.repos.map((r) => ` ${shq(spec(r) ? `${r.name}=${spec(r)}` : r.name)}`).join('') +
    Object.entries(st.input.runtimes)
      .map(([s, v]) => ` --run ${s}=${v}`)
      .join('') +
    (st.input.optional.length ? ` --with ${st.input.optional.join(',')}` : '') +
    (st.input.ports ? '' : ' --no-ports') +
    (st.input.cache ? '' : ' --no-cache')
  );
}

function nPreview() {
  const st = nState();
  $('#nCli').textContent = nCli(st);
  st.rows.forEach((r) => {
    if (!r.available) return;
    $(`.nw-row[data-r="${r.i}"]`).classList.toggle('off', !r.on);
    const b = $('#b_' + r.i);
    b.disabled = !r.on || r.ref || r.at !== null;
    b.placeholder = r.detached ? 'No branch: checks out the base' : 'Branch (empty: no new branch)';
    $('#x_' + r.i).disabled = !r.on;
  });
  const sum = [st.input.ports ? 'port block' : 'internal only', st.input.cache ? 'reuse caches' : 'build everything', ...Object.entries(st.input.runtimes).map(([s, v]) => `${s} ${v === 'host' ? 'on host' : 'off'}`), ...st.input.optional.map((o) => `${o} on`)];
  $('#nRunSum').textContent = sum.join(' · ');
  $('#nOptNote').textContent = st.input.ports ? '' : 'Internal only: no host ports; tests run inside the stack.';
  clearTimeout(N.timer);
  $('#nCreate').disabled = true;
  N.timer = setTimeout(() => nPlan(st), 220);
}

async function nPlan(st) {
  const seq = ++N.seq;
  let plan;
  try {
    plan = await post('/api/plan', st.input);
  } catch (e) {
    plan = { problems: [e.message], root: {}, repos: [], services: [], hostServices: [], steps: [] };
  }
  if (seq !== N.seq || N.op) return;
  N.plan = plan;
  const typedKey = $('#nKey').value.trim() !== '';
  $('#nKey').classList.toggle('bad', !!plan.keyError);
  $('#nKey').placeholder = plan.autoKey ? plan.key : 'ABC-123 (optional)';
  $('#nKeyMsg').textContent = plan.keyError ? plan.keyError : plan.key ? `${plan.autoKey ? 'Automatic key · ' : ''}Folder ${plan.folder} · stack ${plan.stack}` : 'Optional: a ticket key or a short slug';
  $('#nKeyMsg').style.color = plan.keyError ? 'var(--red)' : '';
  const byName = Object.fromEntries([plan.root, ...plan.repos].filter((x) => x?.name).map((x) => [x.name, x]));
  $('#nCli').textContent = nCli({ ...st, key: st.key || (plan.autoKey ? '' : plan.key) }, byName);
  st.rows.forEach((r) => {
    if (!r.available) return;
    const p = byName[r.name];
    const m = $('#m_' + r.i);
    const b = $('#b_' + r.i);
    if (r.auto && p?.branch && !b.dataset.touched) b.value = p.branch;
    $('#b_' + r.i).classList.toggle('bad', !!p?.error);
    m.innerHTML = !r.on ? 'Not in this workspace' : p?.error ? `<span style="color:var(--red)">${esc(p.error)}</span>` : esc(p?.describe ?? '');
  });
  const L = [];
  L.push(`Root${st.repos.map((r) => ' + ' + esc(r.name)).join('')}${st.repos.length ? '.' : ' only: no stack starts; add a repo later from the workspace menu.'}`);
  if (plan.services.length || plan.hostServices.length) {
    L.push(plan.block ? `Ports ${plan.block.lo}–${plan.block.hi} on 127.0.0.1 · stack ${esc(plan.stack)}: ${esc(plan.services.join(', '))}.` : `Internal only: no host ports · stack ${esc(plan.stack)}: ${esc(plan.services.join(', '))}.`);
    if (plan.hostServices.length) L.push(`${esc(plan.hostServices.join(', '))} run${plan.hostServices.length > 1 ? '' : 's'} on your machine; Treeyard prints the command.`);
    L.push(st.input.cache ? 'Reuses images built from the same inputs.' : 'Builds images for this workspace only.');
    const free = S.meta.memoryFree;
    if (plan.memoryNeeded && free != null) {
      const freeGb = free / 1024 ** 3;
      L.push(`<span class="${plan.memoryNeeded > freeGb ? 'err' : ''}">Needs about ${plan.memoryNeeded.toFixed(1)} GB of Docker memory; ${freeGb.toFixed(1)} GB free.</span>`);
    }
  }
  const probs = plan.problems;
  if (probs.length) L.push(`<span class="err"><b>Can’t create yet:</b> ${esc(probs[0])}${probs.length > 1 ? ` (and ${probs.length - 1} more, shown above)` : ''}</span>${plan.trusted === false && plan.trustRef ? ' <button class="link" type="button" id="nTrust">Review…</button>' : ''}`);
  $('#nPreview').innerHTML = L.map((x) => `<div>${x}</div>`).join('');
  const nt = $('#nTrust');
  if (nt)
    nt.onclick = () => {
      $('#newScrim').hidden = true;
      openTrust(null, plan.trustRef, () => {
        $('#newScrim').hidden = false;
        nPreview();
      });
    };
  $('#nCreate').disabled = !!plan.problems.length || !!N.op;
}

/** Fills the dialog from a pull request link or a branch: repos that have the branch are ticked with it. */
async function nResolve() {
  const q = $('#nFrom').value.trim();
  const msg = $('#nFromMsg');
  if (!q || N.op) return;
  const seq = ++N.fromSeq;
  $('#nFromBtn').disabled = true;
  msg.hidden = false;
  msg.style.color = '';
  msg.innerHTML = `${ICON.busy} Looking for the branch in every repo…`;
  try {
    const t = await post('/api/pulls/resolve', { query: q });
    if (seq !== N.fromSeq) return;
    $('#nTitle').value = t.title;
    $('#nKey').value = t.key;
    const option = (sel, value, label) => {
      if (![...sel.options].some((o) => o.value === value)) sel.add(new Option(label, value));
      sel.value = value;
    };
    nRows().forEach((r, i) => {
      if (!r.available) return;
      const x = t.repos.find((y) => y.name === r.name);
      const b = $('#b_' + i);
      const sel = $('#x_' + i);
      if (!r.fixed) $('#r_' + i).checked = !!x?.hasBranch;
      b.dataset.touched = '1';
      delete b.dataset.saved;
      if (x?.hasBranch) {
        b.value = x.branch;
        if (!x.detached) option(sel, x.base, `from ${x.base}`);
        else option(sel, '@pr', `detached at ${x.branch}`);
      } else {
        // Not part of the change: when included anyway, it stands at its base, detached.
        b.value = '';
        sel.value = `@detached:${r.bases[0]}`;
      }
    });
    const has = t.repos.filter((r) => r.hasBranch);
    const prs = has.filter((r) => r.pr).map((r) => `<a class="link" href="${esc(r.pr.url)}" target="_blank" rel="noopener">${esc(r.name)}#${r.pr.number} ${ICON.ext}</a>`);
    msg.innerHTML =
      `Found <span class="mono">${esc(t.branch)}</span> in ${esc(has.map((r) => r.name).join(', '))}${prs.length ? ` · ${prs.join(' ')}` : ''}. Tick the repos to check out.` +
      (t.workspace ? `<div style="color:var(--yellow)">Already checked out in the workspace ${esc(t.workspace)}. <button class="link" type="button" id="nFromOpen">Open it</button></div>` : '') +
      t.warnings.map((w) => `<div style="color:var(--yellow)">${esc(w)}</div>`).join('');
    const open = $('#nFromOpen');
    if (open)
      open.onclick = () => {
        closeNew();
        select(t.workspace);
      };
    nPreview();
  } catch (e) {
    if (seq !== N.fromSeq) return;
    msg.style.color = 'var(--red)';
    msg.textContent = e.message;
  } finally {
    $('#nFromBtn').disabled = false;
  }
}
$('#nFromBtn').onclick = nResolve;
$('#nFrom').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    nResolve();
  }
});
$('#nFrom').addEventListener('paste', () => setTimeout(nResolve));

function nFreeze(on) {
  $('#nCreate').hidden = on;
  $('#nFields').hidden = on;
  $('#nPreview').hidden = on;
  $('.nw-cli').hidden = on;
  $('#nFields').disabled = on;
  $('#nX').disabled = on;
}
function resetNew() {
  nFreeze(false);
  $('#nProg').hidden = true;
  $('#nRunBox').open = false;
  $('#nSteps').hidden = true;
  $('#nSteps').innerHTML = '';
  $('#nFail').hidden = true;
  $('#nFail').innerHTML = '';
  $('#nCancel').textContent = 'Cancel';
  $('#nCancel').hidden = false;
  $('#nCancel').disabled = false;
}
async function openNew(opts) {
  if (N.op) {
    $('#newScrim').hidden = false;
    return;
  }
  if (S.st?.project.configError) return toast('Fix treeyard.config.ts first; creating workspaces is off until it loads', { error: true });
  S.meta = await get('/api/new').catch((e) => (fail(e), null));
  if (!S.meta) return;
  N.opener = document.activeElement;
  resetNew();
  nBuild();
  $('#nTitle').value = '';
  $('#nKey').value = '';
  $('#nShare').value = S.meta.cache ? 'on' : 'off';
  const from = typeof opts?.from === 'string' ? opts.from : null;
  N.fromSeq++;
  $('#nFrom').value = from ?? '';
  $('#nFromMsg').hidden = true;
  $('#newScrim').hidden = false;
  nPreview();
  $(from === null ? '#nTitle' : '#nFrom').focus();
  if (from) nResolve();
}
function closeNew(force) {
  if (N.op && !force) return;
  $('#newScrim').hidden = true;
  if (N.opener && document.contains(N.opener)) N.opener.focus();
}
['#nTitle', '#nKey'].forEach((x) => $(x).addEventListener('input', nPreview));
$('#nKey').addEventListener('blur', () => {
  const k = normKey();
  if (k && k !== $('#nKey').value) {
    $('#nKey').value = k;
    nPreview();
  }
});
$('#nRepos').addEventListener('focusout', (e) => {
  if (e.target.matches('.nw-in')) {
    const v = normBranch(e.target.value);
    if (v !== e.target.value) {
      e.target.value = v;
      nPreview();
    }
  }
});
$('#nX').onclick = () => closeNew();
$('#nCancel').onclick = async () => {
  if (!N.op) return closeNew();
  $('#nCancel').disabled = true;
  $('#nCancel').textContent = 'Cancelling…';
  N.cancelled = true;
  await post(`/api/ops/${N.op.id}/cancel`).catch(() => {});
};
$('#newScrim').onclick = (e) => {
  if (e.target.id === 'newScrim') closeNew();
};
$('#newForm').addEventListener('keydown', (e) => trapTab($('#newForm'), e));

function nSteps(steps) {
  const ol = $('#nSteps');
  ol.hidden = false;
  ol.innerHTML = steps.map((x) => `<li class="${x.status === 'done' ? 'done' : ''}">${x.status === 'done' ? ICON.ok : ICON.none}<span>${esc(x.label)}</span></li>`).join('');
}
function nProgress(i, n, t0) {
  $('#nProgTxt').textContent = `Step ${Math.min(i + 1, n)} of ${n}`;
  const per = i > 0 ? (Date.now() - t0) / i : 0;
  $('#nProgEta').textContent = i >= n || !per ? '' : `about ${Math.max(1, Math.round(((n - i) * per) / 1000))} s left`;
  $('#nProgBar').style.width = (100 * i) / n + '%';
  $('#nProgRole').setAttribute('aria-valuenow', Math.round((100 * i) / n));
}

async function nRun(opPromise, key) {
  const t0 = Date.now();
  let n = 0;
  let done = 0;
  nFreeze(true);
  $('#nCancel').textContent = 'Cancel and roll back';
  $('#nCancel').disabled = false;
  $('#nCancel').hidden = false;
  $('#nFail').hidden = true;
  $('#nProg').hidden = false;
  N.cancelled = false;
  let res;
  try {
    const { op, key: resolved } = await opPromise;
    if (resolved) key = resolved;
    N.op = { id: op, key };
    res = await stream(op, (e) => {
      if (e.type === 'plan') {
        n = e.steps.length;
        done = e.steps.filter((s) => s.status === 'done').length;
        nSteps(e.steps);
        nProgress(done, n, t0);
      }
      if (e.type === 'step') {
        const li = $('#nSteps').children[e.index];
        if (!li) return;
        li.className = e.status === 'done' ? 'done' : 'doing';
        li.firstElementChild.outerHTML = e.status === 'running' ? ICON.busy : e.status === 'done' ? ICON.ok : ICON.fail;
        if (e.status === 'done') nProgress(++done, n, t0);
        if (e.status === 'failed') {
          $('#nProgTxt').textContent = `Stopped at step ${e.index + 1} of ${n}`;
          $('#nProgEta').textContent = '';
        }
      }
    });
  } catch (e) {
    res = { done: { ok: false, error: e.message } };
  }
  N.op = null;
  if (res.done?.ok) {
    S.justCreated = { k: key, secs: Math.max(1, Math.round((Date.now() - t0) / 1000)) };
    resetNew();
    closeNew(true);
    S.selected = key;
    S.view = 'worktrees';
    S.tab = 'services';
    await refresh();
    $('#rdyCode')?.focus();
    return;
  }
  if (N.cancelled) return nRollback(key, true);
  const f = $('#nFail');
  f.hidden = false;
  const created = await get(`/api/workspaces/${encodeURIComponent(key)}`).catch(() => null);
  f.innerHTML = `<div class="callout err">${ICON.fail}<div class="grow"><b>${esc(res.done?.error ?? 'Create failed')}</b>
    ${res.done?.logFile ? `<div class="note">Log: ${esc(res.done.logFile)} · the finished steps are kept until you choose</div>` : ''}
    <div class="acts">${created ? '<button class="btn" type="button" id="nRetry">Retry this step</button><button class="btn danger" type="button" id="nRollback">Roll back</button>' : '<button class="btn" type="button" id="nBack">Back to the form</button>'}</div></div></div>`;
  $('#nCancel').hidden = true;
  const rt = $('#nRetry');
  if (rt) {
    rt.onclick = () => nRun(post(`/api/workspaces/${encodeURIComponent(key)}/resume`), key);
    $('#nRollback').onclick = () => nRollback(key);
    rt.focus();
  }
  const bk = $('#nBack');
  if (bk)
    bk.onclick = () => {
      resetNew();
      nPreview();
    };
  refresh();
}

async function nRollback(key, cancelled) {
  $('#nFail').hidden = true;
  $('#nCancel').hidden = true;
  $('#nProgTxt').textContent = 'Rolling back…';
  $('#nProgEta').textContent = '';
  let undone = 0;
  const { done } = await post(`/api/workspaces/${encodeURIComponent(key)}/rollback`)
    .then(({ op }) =>
      stream(op, (e) => {
        if (e.type === 'step' && e.status === 'undone') undone++;
      }),
    )
    .catch((e) => ({ done: { ok: false, error: e.message } }));
  resetNew();
  closeNew(true);
  toast(done?.ok ? (cancelled ? `Cancelled. Rolled back the steps that had run; nothing is left behind` : `Rolled back ${undone} steps: worktrees, port block and containers removed`) : `${ICON.fail} Roll back failed: ${esc(done?.error ?? '')}`);
  refresh();
}

$('#newForm').onsubmit = (e) => {
  e.preventDefault();
  if (N.op || !N.plan || N.plan.problems.length) return;
  const st = nState();
  // The previewed key is the one created; the server derives it again only if none was shown.
  const key = st.key || N.plan.key;
  nRun(post('/api/workspaces', { ...st.input, key, ...(st.key ? {} : { autoKey: true }) }), key);
};

// ---------- command palette ----------

function palItems(q) {
  const w = S.view === 'worktrees' ? cur() : null;
  const items = [];
  if (w) {
    const g = `This workspace · ${w.key}`;
    const running = isRunning(w);
    if (hasStack(w)) items.push({ g, label: running ? 'Stop stack' : 'Start stack', run: () => act(w, running ? 'stop' : 'start') });
    if (running) items.push({ g, label: 'Run tests', kbd: 'T', run: () => act(w, 'test') });
    items.push({ g, label: 'Open in VS Code', kbd: 'E', run: () => setTimeout(() => openVsc($('#vscBtn'), w)) });
    if (hasStack(w)) items.push({ g, label: 'Re-seed test data', run: () => act(w, 'seed') });
    for (const x of S.details[w.key]?.env?.run ?? []) if (x.available) items.push({ g, label: `Run ${x.name}${x.description ? ` · ${x.description}` : ''}`, run: () => runCommand(w, x.name, []) });
    items.push({ g, label: 'Copy environment as JSON', run: () => openEnv(w) });
    items.push({ g, label: 'Add a repo…', run: () => openAddRepo(w) });
    items.push({ g, label: 'Remove workspace…', run: () => openRemove(w.key) });
  }
  const G = 'Treeyard';
  items.push(
    { g: G, label: 'New workspace', kbd: 'C', run: openNew },
    { g: G, label: 'Go to Ports', kbd: 'P', run: () => go('ports') },
    { g: G, label: 'Go to Pull requests', kbd: 'R', run: () => go('pulls') },
    { g: G, label: 'Review a pull request or branch…', run: () => openNew({ from: '' }) },
    { g: G, label: 'Go to Caches', run: () => go('caches') },
    { g: G, label: 'Check for Treeyard updates', run: () => go('updates') },
    { g: G, label: 'Run doctor', run: openDoctor },
    { g: G, label: 'Keyboard shortcuts', kbd: '?', run: openKeys },
    { g: G, label: 'Review hooks and compose files', run: () => openTrust() },
    { g: G, label: 'Remove orphaned stacks', run: () => go('orphans') },
  );
  ws().forEach((x) => items.push({ g: 'Go to workspace', label: `${x.key}  ${x.title}`, run: () => select(x.key) }));
  const ql = q.toLowerCase();
  return items.filter((x) => x.label.toLowerCase().includes(ql) || x.g.toLowerCase().includes(ql));
}
let palSel = 0;
function renderPal() {
  const items = palItems($('#palIn').value);
  palSel = Math.min(palSel, Math.max(0, items.length - 1));
  $('#palList').innerHTML =
    items.map((x, i) => `${i === 0 || items[i - 1].g !== x.g ? `<div class="pal-group" role="presentation">${esc(x.g)}</div>` : ''}<button class="pal-item" role="option" type="button" data-i="${i}" aria-selected="${i === palSel}">${esc(x.label)}${x.kbd ? `<span class="kbd">${x.kbd}</span>` : ''}</button>`).join('') ||
    '<div class="muted" style="padding:8px">No matches</div>';
  $('#palList')
    .querySelectorAll('.pal-item')
    .forEach(
      (b) =>
        (b.onclick = () => {
          closePal();
          items[+b.dataset.i].run();
        }),
    );
}
function openPal() {
  $('#palScrim').hidden = false;
  $('#palIn').value = '';
  palSel = 0;
  renderPal();
  $('#palIn').focus();
}
function closePal() {
  $('#palScrim').hidden = true;
}
$('#openPal').onclick = openPal;
$('#palIn').oninput = () => {
  palSel = 0;
  renderPal();
};
$('#palIn').onkeydown = (e) => {
  const items = palItems($('#palIn').value);
  if (e.key === 'ArrowDown') {
    palSel = Math.min(items.length - 1, palSel + 1);
    renderPal();
    e.preventDefault();
  }
  if (e.key === 'ArrowUp') {
    palSel = Math.max(0, palSel - 1);
    renderPal();
    e.preventDefault();
  }
  if (e.key === 'Enter' && items[palSel]) {
    closePal();
    items[palSel].run();
  }
};
$('#palScrim').onclick = (e) => {
  if (e.target.id === 'palScrim') closePal();
};
if (!/Mac/.test(navigator.platform)) $('#palKbd').textContent = 'Ctrl K';

// ---------- navigation and keys ----------

const narrow = () => matchMedia('(max-width: 1100px)').matches;
function select(key) {
  S.view = 'worktrees';
  S.selected = key;
  render();
  loadDetail(key);
}
function go(view) {
  S.view = view;
  if (view === 'worktrees') S.selected = narrow() ? null : S.selected || ws()[0]?.key || null;
  render();
  if (view !== 'worktrees') loadView(view);
}
async function reloadConfig() {
  try {
    const r = await post('/api/reload');
    S.meta = null;
    toast(r.configError ? `Still broken: ${esc(r.configError)}` : 'Config loaded');
    refresh();
  } catch (e) {
    fail(e);
  }
}

document.addEventListener('keydown', (e) => {
  const typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName ?? '');
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    openPal();
    return;
  }
  if (e.key === 'Escape') {
    document.body.classList.remove('navopen');
    closePal();
    closeNew();
    if (!modalBusy) $('#rmScrim').hidden = true;
    $('#menu').hidden = true;
    $('#vsc').hidden = true;
    return;
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey || !$('#newScrim').hidden || !$('#palScrim').hidden || !$('#rmScrim').hidden) return;
  if (e.key === 'c') {
    e.preventDefault();
    openNew();
  }
  if (e.key === 'p') go('ports');
  if (e.key === 'r') go('pulls');
  if (e.key === 'e' && S.view === 'worktrees' && cur()) {
    e.preventDefault();
    openVsc($('#vscBtn'), cur());
  }
  if (e.key === 't' && S.view === 'worktrees' && cur()) {
    e.preventDefault();
    const w = cur();
    if (w.state === 'running') act(w, 'test');
    else toast(!hasStack(w) ? `${esc(w.key)} has no stack, so there are no tests to run` : `Start ${esc(w.key)}’s stack first; then T runs its tests`);
  }
  if (e.key === '?') {
    e.preventDefault();
    openKeys();
  }
  if ((e.key === 'j' || e.key === 'k') && S.view === 'worktrees') {
    const list = ws();
    const i = list.findIndex((w) => w.key === S.selected);
    const n = list[Math.min(list.length - 1, Math.max(0, i + (e.key === 'j' ? 1 : -1)))];
    if (n) select(n.key);
  }
});
document.querySelectorAll('.nav[data-view]').forEach((b) => (b.onclick = () => go(b.dataset.view)));
$('#docBtn').onclick = openDoctor;
$('#projBtn').onclick = (e) => {
  e.stopPropagation();
  if (S.st) openProjects(e.currentTarget);
};
$('#keysBtn').onclick = openKeys;
$('#mNew').onclick = () => openNew();

function render(force = true) {
  if (!S.st) return;
  renderSide();
  renderList();
  if (force || detailSig() !== S.sig) renderDetail();
  $('#paneDetail').classList.toggle('noprops', S.view !== 'worktrees' || !cur());
  $('#app').classList.toggle('nosel', S.view === 'worktrees' && !S.selected);
  $('#app').classList.toggle('vother', S.view !== 'worktrees');
  syncAddress();
}

// Keep focus on the same control across re-renders.
const FOCUS_ATTRS = ['data-key', 'data-tab', 'data-port', 'data-cargs', 'data-rt', 'data-view', 'data-act', 'data-ch', 'data-fix', 'data-clr', 'data-prune', 'data-cf'];
function focusKey(el) {
  if (!el || el === document.body || el === document.documentElement) return null;
  if (el.id) return '#' + CSS.escape(el.id);
  for (const a of FOCUS_ATTRS) if (el.hasAttribute(a)) return `[${a}="${CSS.escape(el.getAttribute(a))}"]`;
  return null;
}
function keepFocus(fn) {
  return (...args) => {
    const k = focusKey(document.activeElement);
    const sel = document.activeElement?.selectionStart;
    fn(...args);
    const lost = !document.activeElement || document.activeElement === document.body;
    if (k && lost) {
      const el = document.querySelector(k);
      el?.focus();
      if (el && sel != null && el.setSelectionRange) el.setSelectionRange(sel, sel);
    }
  };
}
render = keepFocus(render);
renderDetail = keepFocus(renderDetail);

function trapTab(root, e) {
  if (e.key !== 'Tab') return;
  const f = [...root.querySelectorAll('button, input, select, a[href], [tabindex]:not([tabindex="-1"])')].filter((x) => !x.disabled && !x.closest('[hidden]'));
  if (!f.length) return;
  const first = f[0];
  const last = f[f.length - 1];
  if (e.shiftKey && (document.activeElement === first || !root.contains(document.activeElement))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (document.activeElement === last || !root.contains(document.activeElement))) {
    e.preventDefault();
    first.focus();
  }
}
[
  ['#rmScrim', '#rmBox'],
  ['#menu', '#menu'],
  ['#vsc', '#vsc'],
].forEach(([wrapSel, boxSel]) => {
  const wrap = $(wrapSel);
  const box = $(boxSel);
  if (boxSel === '#menu') box.setAttribute('role', 'menu');
  box.addEventListener('keydown', (e) => {
    if (boxSel === '#menu' && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      const items = [...box.querySelectorAll('button:not([disabled])')];
      const i = items.indexOf(document.activeElement);
      const n = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[n]?.focus();
      return;
    }
    trapTab(box, e);
  });
  new MutationObserver(() => {
    if (!wrap.hidden) {
      if (boxSel === '#menu') box.querySelectorAll('button').forEach((b) => b.setAttribute('role', 'menuitem'));
      if (!box.contains(document.activeElement)) {
        wrap._opener = document.activeElement;
        (box.querySelector('#mClose, input[type="radio"]:checked') || box.querySelector('button:not([disabled]), input:not([disabled]), select'))?.focus();
      }
    } else {
      let o = wrap._opener;
      wrap._opener = null;
      if (!o || !document.contains(o) || o.closest('[hidden]')) o = document.querySelector('#moreBtn') || document.querySelector('#paneDetail button');
      if (o && (!document.activeElement || document.activeElement === document.body || box.contains(document.activeElement))) o.focus();
    }
  }).observe(wrap, { attributes: true, attributeFilter: ['hidden', 'class'], childList: boxSel !== '#rmBox' });
});
$('.side').addEventListener('keydown', (e) => {
  if (document.body.classList.contains('navopen')) trapTab($('.side'), e);
});
$('#navBtn').onclick = () => {
  const o = document.body.classList.toggle('navopen');
  $('#navBtn').setAttribute('aria-expanded', o);
  if (o) $('#openPal').focus();
};
document.addEventListener('click', (e) => {
  if (document.body.classList.contains('navopen') && (e.target.closest('.side .nav') || (!e.target.closest('.side') && !e.target.closest('#navBtn')))) {
    document.body.classList.remove('navopen');
    $('#navBtn').setAttribute('aria-expanded', 'false');
  }
});

// Poll while visible; a running operation refreshes on its own when it ends.
let polling = false;
setInterval(async () => {
  if (document.hidden || polling || !$('#newScrim').hidden) return;
  polling = true;
  await refresh();
  polling = false;
}, 5000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});
refresh()
  .then(() => {
    if (S.view !== 'worktrees') loadView(S.view);
    if (START.get('new') === '1' && S.st && !S.st.project.configError) openNew();
  })
  .then(() => get('/api/caches').then((c) => ((S.views.caches = c), S.st && renderSide())).catch(() => {}));
