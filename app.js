/* As-Built Capture — app */
{
'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id' + Date.now().toString(36) + Math.random().toString(36).slice(2));
const { TYPES, CATALOG, TIERS, ZONES, STATUSES, PHOTO_KINDS } = AB;

// ---------------- Storage (IndexedDB) ----------------
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('asbuilt', 2);
      r.onupgradeneeded = () => {
        const d = r.result, has = n => d.objectStoreNames.contains(n);
        if (!has('jobs')) d.createObjectStore('jobs', { keyPath: 'id' });
        if (!has('records')) d.createObjectStore('records', { keyPath: 'id' }).createIndex('jobId', 'jobId');
        if (!has('photos')) d.createObjectStore('photos', { keyPath: 'id' }).createIndex('recordId', 'recordId');
        if (!has('plans')) d.createObjectStore('plans', { keyPath: 'id' }); // id = jobId
      };
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  tx(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = this.db.transaction(store, mode);
      const s = t.objectStore(store);
      let out;
      const req = fn(s);
      if (req) req.onsuccess = () => { out = req.result; };
      t.oncomplete = () => res(out);
      t.onerror = () => rej(t.error);
    });
  },
  put(store, v) { return this.tx(store, 'readwrite', s => s.put(v)); },
  get(store, id) { return this.tx(store, 'readonly', s => s.get(id)); },
  del(store, id) { return this.tx(store, 'readwrite', s => s.delete(id)); },
  all(store) { return this.tx(store, 'readonly', s => s.getAll()); },
  by(store, index, key) { return this.tx(store, 'readonly', s => s.index(index).getAll(key)); }
};

// ---------------- GPS ----------------
const GPS = {
  watch: null, samples: [], last: null, error: null, listeners: new Set(),
  start() {
    if (this.watch !== null) return;
    if (!('geolocation' in navigator)) { this.error = 'This browser has no GPS access.'; this.emit(); return; }
    this.watch = navigator.geolocation.watchPosition(p => {
      const s = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, alt: p.coords.altitude, time: p.timestamp || Date.now() };
      this.last = s; this.error = null;
      this.samples.push(s);
      const cut = Date.now() - 20000;
      this.samples = this.samples.filter(x => x.time >= cut).slice(-60);
      this.emit();
    }, e => {
      this.error = e.code === 1 ? 'Location permission is off. Allow location for this site in phone settings.' : 'Waiting for GPS signal…';
      this.emit();
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  },
  stop() { if (this.watch !== null) navigator.geolocation.clearWatch(this.watch); this.watch = null; this.samples = []; this.last = null; },
  // Average of the last 12 s of readings. Phones standing still may stop sending updates,
  // so fall back to the latest reading if it is under 60 s old.
  // Only readings near the latest one count, so walking up to an item never drags the average.
  fix() {
    const now = Date.now(), L = this.last;
    if (!L || L.time < now - 60000) return null;
    const near = s => AB.distM(s, L) <= Math.max(1.5, 2 * L.acc);
    return AB.averageFix(this.samples.filter(s => s.time >= now - 12000 && near(s))) || AB.averageFix([L]);
  },
  emit() { this.listeners.forEach(f => f()); }
};

// ---------------- App state ----------------
const S = { view: 'jobs', jobId: null, recordId: null, tab: 'items', crew: '' };
try { S.crew = localStorage.getItem('crew') || ''; } catch (e) {}
const urlCache = new Map();
function photoURL(p) {
  if (!urlCache.has(p.id)) urlCache.set(p.id, URL.createObjectURL(p.blob));
  return urlCache.get(p.id);
}

function toast(msg, ms) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), ms || 2600);
}

function modal(html, onMount) {
  const m = document.createElement('div');
  m.className = 'modal';
  m.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  m.addEventListener('click', e => { if (e.target === m) m.remove(); });
  document.body.appendChild(m);
  if (onMount) onMount(m);
  return m;
}

const CAT_COLORS = {
  'Irrigation': '#1e7fd6', 'Site utilities and drainage': '#0f8b8d', 'Electrical and lighting': '#c98700',
  'Solar': '#e8590c', 'Broadband and low voltage': '#7048e8', 'Structural and panel work': '#4a5868',
  'Plantings and site features': '#2f9e44', 'Pre-existing conditions': '#7d858d'
};
const catColor = c => CAT_COLORS[c] || '#7d858d';
const SVG = p => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${p}</svg>`;
const ICON = {
  pin: SVG('<path d="M12 21s-6-5.3-6-10a6 6 0 0 1 12 0c0 4.7-6 10-6 10z"/><circle cx="12" cy="11" r="2.2"/>'),
  camera: SVG('<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>'),
  check: SVG('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  plus: SVG('<path d="M12 5v14M5 12h14"/>'),
  down: SVG('<path d="M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5M5 20h14"/>'),
  up: SVG('<path d="M12 20V9m0 0l-4.5 4.5M12 9l4.5 4.5M5 4h14"/>'),
  box: SVG('<path d="M3 7l9-4 9 4-9 4z"/><path d="M3 7v10l9 4 9-4V7M12 11v10"/>'),
  table: SVG('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M9 4v16"/>'),
  globe: SVG('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18"/>'),
  layers: SVG('<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>'),
  print: SVG('<path d="M7 9V3h10v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v7H7z"/>'),
  gear: SVG('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  shovel: SVG('<path d="M14 4l6 6M17 7l-7 7"/><path d="M10 14l-4 1-2 5 5-2 1-4z"/>'),
  eye: SVG('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>')
};
const initials = n => String(n || '').trim().split(/\s+/).slice(0, 2).map(w => w[0] || '').join('').toUpperCase() || '+';
const EMPTY_ART = `<svg viewBox="0 0 160 110" aria-hidden="true"><rect x="8" y="70" width="144" height="30" rx="6" fill="#dfe2dd"/><path d="M20 86h120" stroke="#c4c9c2" stroke-width="3" stroke-dasharray="8 6"/><path d="M80 78s-18-16-18-30a18 18 0 0 1 36 0c0 14-18 30-18 30z" fill="#ff4f00"/><circle cx="80" cy="47" r="7" fill="#fff"/><ellipse cx="80" cy="80" rx="12" ry="3" fill="#11141722"/></svg>`;
const emptyState = (title, text) => `<div class="card empty">${EMPTY_ART}<h3>${esc(title)}</h3><p class="mute" style="margin:0">${text}</p></div>`;

function setHeader(title, back, eyebrow) {
  $('#title').textContent = title;
  const eb = $('#eyebrow'); eb.textContent = eyebrow || ''; eb.hidden = !eyebrow;
  $('#back').hidden = !back; $('#logo').hidden = !!back;
  updateAvatar();
}
function updateAvatar() {
  const c = $('#crewBtn'); c.textContent = S.crew ? initials(S.crew) : '+';
  c.setAttribute('aria-label', S.crew ? `Crew lead: ${S.crew}` : 'Set crew lead');
}

async function loadJob(jobId) {
  const job = await DB.get('jobs', jobId);
  const records = (await DB.by('records', 'jobId', jobId)).sort((a, b) => b.createdAt - a.createdAt);
  const photos = {};
  for (const r of records) photos[r.id] = (await DB.by('photos', 'recordId', r.id)).sort((a, b) => a.time - b.time);
  return { job, records, photos };
}

// ---------------- Navigation ----------------
function go(view, extra) {
  Object.assign(S, { view }, extra || {});
  if (view !== 'record') { GPS.stop(); GPS.listeners.clear(); }
  render();
  window.scrollTo(0, 0);
}
$('#back').onclick = () => {
  if (S.view === 'record') finishRecord();
  else go('jobs');
};
$('#crewBtn').onclick = () => crewDialog();

function crewDialog(then) {
  modal(`<h2>Who is capturing?</h2><p class="mute">Your name is stamped on every record you create on this phone.</p>
    <label for="crewIn">Crew lead name</label><input id="crewIn" autocomplete="name" value="${esc(S.crew)}" placeholder="First and last name">
    <button class="pri big" id="crewOk" style="margin-top:16px">Save</button>`, m => {
    m.querySelector('#crewOk').onclick = () => {
      S.crew = m.querySelector('#crewIn').value.trim();
      try { localStorage.setItem('crew', S.crew); } catch (e) {}
      m.remove(); updateAvatar();
      if (then) then(); else if (S.view === 'jobs') render();
    };
    m.querySelector('#crewIn').focus();
  });
}

async function render() {
  const main = $('#main');
  document.querySelectorAll('.fab,.actionbar').forEach(f => f.remove());
  if (S.view === 'jobs') return renderJobs(main);
  if (S.view === 'job') return renderJob(main);
  if (S.view === 'record') return renderRecord(main);
}

// ---------------- Jobs ----------------
async function renderJobs(main) {
  setHeader('As-Built Capture', false);
  const jobs = (await DB.all('jobs')).sort((a, b) => b.createdAt - a.createdAt);
  const per = {};
  const today = AB.localDate();
  for (const r of await DB.all('records')) {
    if (r.draft) continue;
    const p = per[r.jobId] = per[r.jobId] || { n: 0, today: 0, last: 0 };
    p.n++; if (AB.localDate(new Date(r.createdAt)) === today) p.today++;
    p.last = Math.max(p.last, r.createdAt);
  }
  const dateLine = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  const zoneShort = z => (ZONES[z] ? ZONES[z].name.replace('Texas ', '') : '');
  main.innerHTML = `
    <section class="hero"><div class="eyebrow">${esc(dateLine)}</div><h2 class="big">Jobs</h2>
      <div class="mute">${jobs.length} on this phone${S.crew ? ` &middot; ${esc(S.crew)}` : ''}</div></section>
    ${jobs.length ? jobs.map(j => { const p = per[j.id] || { n: 0, today: 0, last: 0 }; return `
      <button class="jobcard" data-job="${esc(j.id)}">
        <div class="jc-top"><span class="mono">JOB ${esc(j.number)}</span>${j.signoff ? `<span class="pill ok">${ICON.check} Signed off</span>` : p.n ? '<span class="pill warn">In progress</span>' : '<span class="pill">New</span>'}</div>
        <div class="jc-name">${esc(j.name)}</div>
        <div class="jc-meta">${j.client ? esc(j.client) + ' &middot; ' : ''}${esc(zoneShort(j.zone))}</div>
        <div class="jc-stats"><span><b>${p.n}</b>items</span><span><b>${p.today}</b>today</span>${p.last ? `<span>Last ${esc(AB.localStamp(p.last).slice(5))}</span>` : ''}</div>
      </button>`; }).join('')
      : emptyState('No jobs on this phone yet', 'Start a job, or import a package sent from another phone.')}
    <button class="ghost big" id="importBtn" style="margin-top:6px">${ICON.down} Import a package</button>
    <input type="file" id="importIn" accept=".zip,application/zip" hidden>
    <p class="mute" style="margin-top:16px;text-align:center">Saved on this phone and works offline. Export a package each day as a backup.</p>`;
  main.querySelectorAll('[data-job]').forEach(el => el.onclick = () => go('job', { jobId: el.dataset.job, tab: 'items', filter: null }));
  const fab = document.createElement('button');
  fab.className = 'pri fab'; fab.innerHTML = `${ICON.plus} New job`;
  fab.onclick = () => jobDialog();
  document.body.appendChild(fab);
  $('#importBtn').onclick = () => $('#importIn').click();
  $('#importIn').onchange = e => { if (e.target.files[0]) importPackage(e.target.files[0]); };
}

function zoneOptions(sel) {
  return Object.entries(ZONES).map(([k, z]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${esc(z.name)} (${k})</option>`).join('');
}

function jobDialog(job) {
  const j = job || { number: '', name: '', client: '', zone: '4202' };
  modal(`<h2>${job ? 'Job settings' : 'New job'}</h2>
    <div class="grid2"><div><label for="jNum">Job number</label><input id="jNum" value="${esc(j.number)}" inputmode="text"></div>
    <div><label for="jZone">State Plane zone</label><select id="jZone">${zoneOptions(j.zone)}</select></div></div>
    <label for="jName">Job name</label><input id="jName" value="${esc(j.name)}">
    <label for="jClient">Client or builder</label><input id="jClient" value="${esc(j.client)}">
    <p class="mute">DFW is North Central, Austin is Central, San Antonio is South Central. Zones follow county lines.</p>
    <div class="row" style="margin-top:12px"><button class="pri grow" id="jOk">${job ? 'Save' : 'Create job'}</button>
    ${job ? '<button class="del" id="jDel">Delete job</button>' : ''}</div>`, m => {
    if (!job && 'geolocation' in navigator) {
      navigator.geolocation.getCurrentPosition(p => { m.querySelector('#jZone').value = AB.suggestZone(p.coords.latitude); }, () => {}, { timeout: 8000 });
    }
    m.querySelector('#jOk').onclick = async () => {
      const number = m.querySelector('#jNum').value.trim(), name = m.querySelector('#jName').value.trim();
      if (!number || !name) return toast('Job number and name are required');
      const rec = Object.assign({ id: uid(), createdAt: Date.now(), seq: {} }, j, {
        number, name, client: m.querySelector('#jClient').value.trim(), zone: m.querySelector('#jZone').value
      });
      await DB.put('jobs', rec);
      m.remove();
      if (!S.crew) crewDialog(() => go('job', { jobId: rec.id, tab: 'items' }));
      else go('job', { jobId: rec.id, tab: S.view === 'job' ? S.tab : 'items' });
    };
    const del = m.querySelector('#jDel');
    if (del) del.onclick = async () => {
      if (!confirm(`Delete job ${j.number} and all its records and photos from this phone? Export a package first if you need them.`)) return;
      for (const r of await DB.by('records', 'jobId', j.id)) {
        for (const p of await DB.by('photos', 'recordId', r.id)) await DB.del('photos', p.id);
        await DB.del('records', r.id);
      }
      await DB.del('plans', j.id);
      await DB.del('jobs', j.id);
      m.remove(); go('jobs');
    };
  });
}

// ---------------- Job ----------------
async function renderJob(main) {
  const { job, records, photos } = await loadJob(S.jobId);
  if (!job) return go('jobs');
  setHeader(job.name, true, `JOB ${job.number}`);
  // Drafts left open when the app closed: keep any with data, drop empty ones
  for (const r of records.filter(r => r.draft)) {
    if (!r.points.length && !(photos[r.id] || []).length && !r.tag) { DB.del('records', r.id); continue; }
    r.draft = false; DB.put('records', r);
  }
  const live = records.filter(r => !r.draft);
  const qa = live.map(r => ({ r, issues: AB.qaRecord(r, photos[r.id]) }));
  const bad = qa.filter(x => x.issues.length).length;
  const tabs = [['items', 'Items', live.length, ''], ['map', 'Map', '', ''], ['qa', 'QA', bad || '', bad ? 'bad' : ''], ['export', 'Export', '', '']];
  main.innerHTML = `<div class="tabbar"><div class="tabs" role="tablist">${tabs.map(([k, l, n, c]) =>
    `<button role="tab" data-tab="${k}" class="${S.tab === k ? 'on' : ''}">${esc(l)}${n !== '' ? `<span class="n ${c}">${n}</span>` : ''}</button>`).join('')}</div></div><div id="tabBody"></div>`;
  main.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { S.tab = b.dataset.tab; render(); });
  const body = $('#tabBody');
  if (S.tab === 'items') renderItems(body, job, live, photos, bad);
  if (S.tab === 'map') ABMap.render(body, job, live, photos);
  if (S.tab === 'qa') renderQA(body, job, qa);
  if (S.tab === 'export') renderExport(body, job, live, photos);
  if (S.tab === 'items') {
    const fab = document.createElement('button');
    fab.className = 'pri fab'; fab.innerHTML = `${ICON.plus} Add item`;
    fab.onclick = () => typePicker(job);
    document.body.appendChild(fab);
  }
}

function renderItems(body, job, recs, photos, bad) {
  const today = AB.localDate();
  const todayN = recs.filter(r => AB.localDate(new Date(r.createdAt)) === today).length;
  const nPh = recs.reduce((s, r) => s + (photos[r.id] || []).length, 0);
  const stats = `<div class="stats">
    <div class="stat"><b>${recs.length}</b><span>Items</span></div>
    <div class="stat"><b>${todayN}</b><span>Today</span></div>
    <div class="stat ${bad ? 'bad' : ''}"><b>${bad}</b><span>To fix</span></div>
    <div class="stat"><b>${nPh}</b><span>Photos</span></div></div>`;
  if (!recs.length) { body.innerHTML = stats + emptyState('No items yet', 'Tap <b>Add item</b> as each item is set, before it is backfilled.'); return; }
  const cats = [...new Set(recs.map(r => (TYPES[r.type] || {}).cat))];
  if (S.filter && !cats.includes(S.filter)) S.filter = null;
  const shown = S.filter ? recs.filter(r => (TYPES[r.type] || {}).cat === S.filter) : recs;
  body.innerHTML = stats + (cats.length > 1 ? `<div class="chips"><button class="chip ${!S.filter ? 'on' : ''}" data-f="">All ${recs.length}</button>${cats.map(c =>
      `<button class="chip ${S.filter === c ? 'on' : ''}" data-f="${esc(c)}" style="--c:${catColor(c)}"><i></i>${esc(c.split(' ')[0])} ${recs.filter(r => (TYPES[r.type] || {}).cat === c).length}</button>`).join('')}</div>` : '') +
    `<div class="list">${shown.map(r => {
      const t = TYPES[r.type] || {}, ph = photos[r.id] || [], iss = AB.qaRecord(r, ph);
      const acc = r.points.length ? Math.max(...r.points.map(p => AB.accFt(p.acc))) : null;
      return `<div class="itemrow" data-rec="${esc(r.id)}" role="button" tabindex="0">
        <div class="thumb" style="--c:${catColor(t.cat)}">${ph[0] ? `<img alt="" src="${photoURL(ph[0])}">` : `<span class="code">${esc(r.type)}</span>`}</div>
        <div class="grow"><div class="it-title">${esc(t.name)}${r.tag ? `<span class="tag">${esc(r.tag)}</span>` : ''}</div>
          <div class="it-meta"><span class="mono">${esc(r.recordId)}</span>${acc !== null ? ` &middot; &plusmn;${acc.toFixed(1)} ft` : ' &middot; no location'}${r.status !== 'Installed' ? ` &middot; ${esc(r.status)}` : ''}</div></div>
        ${iss.length ? `<span class="pill bad">${iss.length} to fix</span>` : `<span class="pill ok">${ICON.check}OK</span>`}
      </div>`;
    }).join('')}</div>`;
  body.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { S.filter = b.dataset.f || null; renderItems(body, job, recs, photos, bad); });
  body.querySelectorAll('[data-rec]').forEach(el => el.onclick = () => go('record', { recordId: el.dataset.rec }));
}

function typePicker(job) {
  modal(`<h2>What are you capturing?</h2>${CATALOG.map(([cat, items]) => `
    <div class="typesec" style="--c:${catColor(cat)}"><i></i>${esc(cat)}</div><div class="typegrid">${items.map(([code, name, geom]) =>
      `<button class="typetile" data-code="${code}" style="--c:${catColor(cat)}"><span class="code">${code}</span><span>${esc(name)}${geom === 'L' ? '<small>Line</small>' : ''}</span></button>`).join('')}</div>`).join('')}`, m => {
    m.querySelectorAll('[data-code]').forEach(b => b.onclick = async () => {
      m.remove();
      const code = b.dataset.code, t = TYPES[code];
      const fresh = await DB.get('jobs', job.id);
      fresh.seq = fresh.seq || {};
      fresh.seq[code] = (fresh.seq[code] || 0) + 1;
      await DB.put('jobs', fresh);
      const rec = {
        id: uid(), jobId: job.id, type: code, recordId: AB.makeRecordId(fresh.number, code, fresh.seq[code]),
        tag: '', size: '', status: 'Installed', tier: t.tier, points: [], depthIn: null, ties: ['', '', ''], notes: '',
        capturedBy: S.crew, createdAt: Date.now(), updatedAt: Date.now(), draft: true
      };
      await DB.put('records', rec);
      go('record', { recordId: rec.id });
    });
  });
}

// ---------------- QA ----------------
function renderQA(body, job, qa) {
  const bad = qa.filter(x => x.issues.length);
  const pass = qa.length - bad.length;
  const chk = job.qaChecks || {};
  const checks = [
    ['tags', 'Every item on the plan tag list has a record, or a status saying why not'],
    ['overlay', 'Points sit in the right place against the plan (see Map)'],
    ['drawing', 'Changes from plan are carried onto the as-built drawing']
  ];
  const allChecks = checks.every(([k]) => chk[k]);
  const canSign = qa.length && !bad.length && allChecks;
  body.innerHTML = `
    <div class="card"><div class="row" style="align-items:flex-end"><div class="grow"><div class="eyebrow">Records passing QA</div>
      <div class="big mono" style="font-size:30px">${pass}<span class="mute" style="font-size:18px"> / ${qa.length}</span></div></div>
      ${bad.length ? `<span class="pill bad">${bad.length} to fix</span>` : qa.length ? `<span class="pill ok">${ICON.check} All pass</span>` : ''}</div>
      <div class="bar" style="margin-top:10px"><i style="width:${qa.length ? 100 * pass / qa.length : 0}%"></i></div></div>
    ${bad.length ? `<div class="sec">Records to fix</div><div class="list">${bad.map(({ r, issues }) => { const t = TYPES[r.type] || {}; return `
      <div class="itemrow" data-rec="${esc(r.id)}" role="button" tabindex="0" style="align-items:flex-start">
        <div class="thumb" style="--c:${catColor(t.cat)};width:44px;height:44px"><span class="code">${esc(r.type)}</span></div>
        <div class="grow"><div class="it-title">${esc(t.name)}${r.tag ? `<span class="tag">${esc(r.tag)}</span>` : ''}</div><div class="it-meta mono">${esc(r.recordId)}</div>
        <ul class="issues">${issues.map(i => `<li>${esc(i)}</li>`).join('')}</ul></div></div>`; }).join('')}</div>` : ''}
    <div class="sec">Office checks</div><div class="card" style="padding:6px 16px">${checks.map(([k, l]) => `
      <label class="checkrow"><input type="checkbox" data-chk="${k}" ${chk[k] ? 'checked' : ''}><span class="grow">${esc(l)}</span></label>`).join('')}</div>
    <div class="sec">Project manager sign-off</div><div class="card">
      ${job.signoff ? `<div class="row"><span class="pill ok">${ICON.check} Signed off</span><span><b>${esc(job.signoff.name)}</b> &middot; ${esc(job.signoff.date)}</span></div><button id="unsign" style="margin-top:12px">Withdraw sign-off</button>`
      : `<p class="mute" style="margin:0">${canSign ? 'Ready to release the as-built package.' : 'Opens once every record passes and the office checks are ticked. The job is not closed for billing until QA passes.'}</p>
        <label for="pmName">Project manager</label><input id="pmName" placeholder="Name">
        <button class="dark big" id="sign" style="margin-top:12px" ${canSign ? '' : 'disabled'}>${ICON.check} Sign off as-built</button>`}
    </div>`;
  body.querySelectorAll('[data-rec]').forEach(el => el.onclick = () => go('record', { recordId: el.dataset.rec }));
  body.querySelectorAll('[data-chk]').forEach(c => c.onchange = async () => {
    const j = await DB.get('jobs', job.id); j.qaChecks = Object.assign({}, j.qaChecks, { [c.dataset.chk]: c.checked });
    await DB.put('jobs', j); render();
  });
  const sign = $('#sign');
  if (sign) sign.onclick = async () => {
    const name = $('#pmName').value.trim();
    if (!name) return toast('Enter the project manager name');
    const j = await DB.get('jobs', job.id); j.signoff = { name, date: AB.localDate() };
    await DB.put('jobs', j); toast('Signed off'); render();
  };
  const un = $('#unsign');
  if (un) un.onclick = async () => { const j = await DB.get('jobs', job.id); delete j.signoff; await DB.put('jobs', j); render(); };
}

// ---------------- Record editor ----------------
let saveTimer = null, current = null;
async function saveCurrent() {
  if (!current) return;
  current.updatedAt = Date.now();
  await DB.put('records', current);
}
function queueSave() { clearTimeout(saveTimer); saveTimer = setTimeout(saveCurrent, 300); }

async function finishRecord() {
  clearTimeout(saveTimer);
  if (current) {
    const ph = await DB.by('photos', 'recordId', current.id);
    const empty = !current.points.length && !ph.length && !current.tag;
    if (current.draft && empty) await DB.del('records', current.id);
    else { current.draft = false; await saveCurrent(); }
  }
  const jobId = current ? current.jobId : S.jobId;
  current = null;
  go('job', { jobId, tab: 'items' });
}

async function renderRecord(main) {
  const rec = await DB.get('records', S.recordId);
  if (!rec) return go('job');
  current = rec;
  const job = await DB.get('jobs', rec.jobId);
  S.jobId = job.id;
  const t = TYPES[rec.type], col = catColor(t.cat);
  const hdr = () => setHeader(`${t.name}${rec.tag ? ' ' + rec.tag : ''}`, true, `JOB ${job.number} · ${rec.recordId}`);
  hdr();
  main.innerHTML = `
    <section class="rhead" style="--c:${col}">
      <span class="catchip"><i></i>${esc(t.cat)}</span>
      <h2>${esc(t.name)}</h2>
      <div class="mono mute" style="margin-top:2px">${esc(rec.recordId)} &middot; ${t.geom === 'L' ? 'Line' : 'Point'}</div>
      <p class="note">${t.buried ? `${ICON.shovel} Buried item: capture before backfill` : `${ICON.eye} Visible item`}</p>
    </section>

    <div class="card"><h3>Item</h3>
      <div class="grid2">
        <div><label for="fTag">Plan tag</label><input id="fTag" value="${esc(rec.tag)}" placeholder="e.g. V-7" autocapitalize="characters" class="mono"></div>
        <div><label for="fStatus">Status</label><select id="fStatus">${STATUSES.map(s => `<option ${s === rec.status ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></div>
      </div>
      <label for="fSize">Size, model, manufacturer</label><input id="fSize" value="${esc(rec.size)}" placeholder="e.g. 1 in Rain Bird PEB">
    </div>

    <div class="sec">Location</div>
    <div class="gps" id="gps"></div>

    <div class="card"><h3>${t.buried ? 'Depth and ties' : 'Tie measurements'}</h3>
      ${t.buried ? `<label for="fDepth">Depth to top, inches${t.minDepthIn ? ` <span class="mute">(spec ${t.minDepthIn} in min)</span>` : ''}</label><input id="fDepth" class="mono" type="number" inputmode="decimal" min="0" step="0.5" value="${rec.depthIn || ''}" placeholder="0">` : ''}
      <label>Ties to permanent points${t.buried ? ' <span class="mute">(2 required)</span>' : ''}</label>
      ${[0, 1, 2].map(i => `<input data-tie="${i}" style="margin-bottom:8px" value="${esc((rec.ties || [])[i])}" placeholder="${['14 ft 2 in from NE building corner', '6 ft 0 in from back of curb', 'Optional third tie'][i]}">`).join('')}
    </div>

    <div class="card"><h3>Photos</h3><div id="photoBox"></div></div>

    <div class="card"><h3>Notes</h3>
      <textarea id="fNotes" aria-label="Notes" placeholder="${rec.status !== 'Installed' ? 'Reason for the change from plan (required)' : 'e.g. Moved 4 ft east to clear tree root'}">${esc(rec.notes)}</textarea>
    </div>

    <div id="qaBox"></div>
    <button class="del big" id="delRec" style="margin-top:8px">Delete this item</button>
    <p class="mute" style="text-align:center">Captured by ${esc(rec.capturedBy || 'unknown')} &middot; ${esc(AB.localStamp(rec.createdAt))}<br>Changes save as you type.</p>`;

  const ab = document.createElement('div');
  ab.className = 'actionbar';
  ab.innerHTML = `<div><div id="qaMini" class="qmini grow"></div><button class="pri" id="done">${ICON.check} Done</button></div>`;
  document.body.appendChild(ab);

  const bind = (sel, key, conv) => { const el = $(sel); if (el) el.oninput = () => { rec[key] = conv ? conv(el.value) : el.value; queueSave(); refreshQA(); if (key === 'tag') hdr(); }; };
  bind('#fTag', 'tag'); bind('#fSize', 'size'); bind('#fNotes', 'notes');
  bind('#fDepth', 'depthIn', v => v === '' ? null : +v);
  $('#fStatus').onchange = e => { rec.status = e.target.value; queueSave(); refreshQA(); };
  main.querySelectorAll('[data-tie]').forEach(el => el.oninput = () => { rec.ties[+el.dataset.tie] = el.value; queueSave(); refreshQA(); });
  $('#done').onclick = finishRecord;
  $('#delRec').onclick = async () => {
    if (!confirm(`Delete ${rec.recordId} and its photos?`)) return;
    for (const p of await DB.by('photos', 'recordId', rec.id)) await DB.del('photos', p.id);
    await DB.del('records', rec.id); current = null; go('job', { jobId: job.id, tab: 'items' });
  };

  renderGPS(rec, t);
  await renderPhotos(rec, t);
  refreshQA();
}

async function refreshQA() {
  if (!current) return;
  const ph = await DB.by('photos', 'recordId', current.id);
  const iss = AB.qaRecord(current, ph);
  const box = $('#qaBox'), mini = $('#qaMini');
  if (box) box.innerHTML = iss.length
    ? `<div class="card" style="border-color:#efc3b9"><h3>Still needed before QA passes</h3><ul class="issues">${iss.map(i => `<li>${esc(i)}</li>`).join('')}</ul></div>`
    : '';
  if (mini) { mini.className = 'qmini grow' + (iss.length ? '' : ' ok'); mini.innerHTML = `<span class="dot"></span>${iss.length ? `${iss.length} still needed` : 'Ready for QA'}`; }
}

function renderGPS(rec, t) {
  const box = $('#gps');
  const short = { survey: 'Survey', mapping: 'Mapping', phone: 'Phone' };
  box.innerHTML = `
    <div class="g-top"><div><div class="g-lbl">Live accuracy</div><div class="g-read" id="gAcc">&ndash;</div></div>
      <div class="g-target"><div class="g-lbl">Target</div>&lt;${esc(TIERS[rec.tier].maxFt)} ft</div></div>
    <div class="g-meter"><i id="gBar"></i></div>
    <div class="g-msg"><span class="dot" id="gDot"></span><span id="gMsg">Starting GPS&hellip;</span></div>
    <div class="g-seg" role="group" aria-label="Accuracy tier">${Object.entries(TIERS).map(([k, v]) =>
      `<button data-tier="${k}" class="${k === rec.tier ? 'on' : ''}">${short[k]}<small>&lt;${v.maxFt} ft</small></button>`).join('')}</div>
    <button class="pri big" id="gSave">${ICON.pin} ${t.geom === 'L' ? 'Add vertex here' : (rec.points.length ? 'Re-take location' : 'Save location')}</button>
    <ol class="verts" id="gList"></ol>
    <details><summary>Enter coordinates by hand</summary>
      <p style="font-size:13px;color:#ffffffaa;margin:8px 0">Use when a separate GNSS receiver app shows a better fix.</p>
      <div class="grid2"><input id="mLat" inputmode="decimal" placeholder="Latitude" class="mono"><input id="mLon" inputmode="decimal" placeholder="Longitude" class="mono"></div>
      <div class="grid2" style="margin-top:8px"><input id="mAcc" inputmode="decimal" placeholder="Accuracy, ft" class="mono"><button id="mAdd">Add point</button></div>
    </details>`;
  box.querySelectorAll('[data-tier]').forEach(b => b.onclick = () => { rec.tier = b.dataset.tier; queueSave(); renderGPS(rec, t); refreshQA(); });

  const list = () => {
    $('#gList').innerHTML = rec.points.map((p, i) => `<li>${p.lat.toFixed(7)}, ${p.lon.toFixed(7)} &nbsp;&plusmn;${AB.accFt(p.acc).toFixed(1)} ft
      ${t.geom === 'L' ? `<button data-rm="${i}">Remove</button>` : ''}</li>`).join('')
      || `<li style="list-style:none;margin-left:-22px;font-family:"Inter Tight",system-ui,sans-serif;font-size:13px;color:#ffffffa0">${t.geom === 'L' ? 'Walk the open trench: add the start, every bend, tee or depth change, every 50 ft, and the end.' : 'Stand directly over the item and wait for accuracy to settle.'}</li>`;
    $('#gList').querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { rec.points.splice(+b.dataset.rm, 1); queueSave(); list(); refreshQA(); });
  };
  list();

  const addPoint = p => {
    if (t.geom === 'L') rec.points.push(p); else rec.points = [p];
    queueSave(); list(); refreshQA();
    $('#gSave').innerHTML = `${ICON.pin} ${t.geom === 'L' ? 'Add vertex here' : 'Re-take location'}`;
  };

  $('#gSave').onclick = () => {
    const f = GPS.fix();
    if (!f) return toast('No GPS fix yet. Wait for the accuracy reading.');
    const ft = AB.accFt(f.acc);
    if (ft > TIERS[rec.tier].maxFt && !confirm(`Accuracy is ${ft.toFixed(1)} ft, worse than the ${TIERS[rec.tier].maxFt} ft target. Save anyway? Record 2 tie measurements if you do.`)) return;
    addPoint({ lat: f.lat, lon: f.lon, acc: f.acc, n: f.n, time: Date.now(), src: 'gps' });
    toast(`Saved ±${ft.toFixed(1)} ft from ${f.n} reading${f.n === 1 ? '' : 's'}`);
  };
  $('#mAdd').onclick = () => {
    const lat = parseFloat($('#mLat').value), lon = parseFloat($('#mLon').value), accFt = parseFloat($('#mAcc').value);
    if (!(lat > 24 && lat < 50 && lon < -60 && lon > -130 && accFt > 0)) return toast('Enter latitude, longitude (negative in Texas) and accuracy in ft');
    addPoint({ lat, lon, acc: accFt / 3.280833333, n: 1, time: Date.now(), src: 'manual' });
    ['#mLat', '#mLon', '#mAcc'].forEach(s => $(s).value = '');
  };

  const update = () => {
    const accEl = $('#gAcc'); if (!accEl) return;
    const msg = $('#gMsg'), bar = $('#gBar'), dot = $('#gDot');
    if (GPS.error && !GPS.last) { accEl.textContent = '–'; msg.textContent = GPS.error; dot.style.background = '#ff5a4a'; return; }
    if (!GPS.last) { msg.textContent = 'Starting GPS…'; return; }
    const f = GPS.fix() || GPS.last;
    const ft = AB.accFt(f.acc), target = TIERS[rec.tier].maxFt;
    accEl.textContent = `±${ft < 10 ? ft.toFixed(1) : Math.round(ft)} ft`;
    const ok = ft <= target, close = ft <= target * 3;
    const c = ok ? '#3ccf6e' : close ? '#ffb020' : '#ff5a4a';
    bar.style.width = Math.max(6, Math.min(100, 100 * target / ft)) + '%';
    bar.style.background = c; dot.style.background = c;
    const n = GPS.samples.length;
    msg.textContent = ok ? `Meets ${TIERS[rec.tier].label.toLowerCase()} · ${AB.fixType(f.acc)} · ${n} reading${n === 1 ? '' : 's'}`
      : rec.tier !== 'phone' && ft > 6 ? `Phone GPS alone won't reach ${target} ft. Pair a GNSS receiver, or save with 2 ties.` : 'Hold still over the item and let it settle…';
  };
  GPS.listeners.clear();
  GPS.listeners.add(update);
  GPS.start();
  update();
}

let photoKind = null;
async function renderPhotos(rec, t) {
  const box = $('#photoBox');
  const ph = (await DB.by('photos', 'recordId', rec.id)).sort((a, b) => a.time - b.time);
  const need = ['Context', 'Close-up'].concat(t.buried ? ['Depth'] : []);
  const have = new Set(ph.map(p => p.kind));
  const next = need.find(k => !have.has(k)) || (t.buried && !have.has('Covered') ? 'Covered' : 'Other');
  if (!photoKind || photoKind.rec !== rec.id || have.has(photoKind.kind) && photoKind.kind !== 'Other') photoKind = { rec: rec.id, kind: next };
  const kinds = need.concat(['Covered', 'Other'].filter(k => !need.includes(k)));
  const hints = { Context: 'Wide shot from 15–30 ft with a landmark in view', 'Close-up': 'Tag, model or size readable, with a scale reference', Depth: 'Tape measure in the open trench, before backfill', Covered: 'Finished box lid, head or marker after backfill', Other: 'Anything else worth keeping' };
  const sel = photoKind.kind;
  box.innerHTML = `
    <div class="kinds">${kinds.map(k => `<button class="kchip ${have.has(k) ? 'done' : need.includes(k) ? 'need' : ''} ${k === sel ? 'sel' : ''}" data-kind="${esc(k)}">${have.has(k) ? ICON.check : ''}${esc(k)}</button>`).join('')}</div>
    <p class="mute" style="margin:10px 2px">${esc(hints[sel])}</p>
    <button class="dark big" id="pTake">${ICON.camera} Take ${esc(sel.toLowerCase())} photo</button>
    <input type="file" id="pIn" accept="image/*" capture="environment" hidden>
    ${ph.length ? `<div class="photos">${ph.map(p => `<figure><img alt="${esc(p.kind)} photo" src="${photoURL(p)}"><button class="x" data-del="${esc(p.id)}" aria-label="Delete photo">&times;</button><figcaption>${esc(p.kind)}</figcaption></figure>`).join('')}</div>` : ''}`;
  box.querySelectorAll('[data-kind]').forEach(b => b.onclick = () => { photoKind = { rec: rec.id, kind: b.dataset.kind }; renderPhotos(rec, t); });
  $('#pTake').onclick = () => $('#pIn').click();
  $('#pIn').onchange = async e => {
    const file = e.target.files[0]; if (!file) return;
    const f = GPS.fix() || GPS.last;
    await DB.put('photos', {
      id: uid(), recordId: rec.id, kind: sel, blob: file, type: file.type || 'image/jpeg',
      lat: f ? f.lat : null, lon: f ? f.lon : null, acc: f ? f.acc : null, time: Date.now()
    });
    photoKind = null;
    await renderPhotos(rec, t); refreshQA();
  };
  box.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
    if (!confirm('Delete this photo?')) return;
    await DB.del('photos', b.dataset.del); await renderPhotos(rec, t); refreshQA();
  });
}

// ---------------- Export ----------------
function renderExport(body, job, recs, photos) {
  const nPh = recs.reduce((s, r) => s + (photos[r.id] || []).length, 0);
  const bad = recs.filter(r => AB.qaRecord(r, photos[r.id]).length).length;
  const tile = (id, icon, title, sub, cls) => `<button class="xtile ${cls || ''}" id="${id}"><span class="ic">${icon}</span><span class="grow"><b>${title}</b><span>${sub}</span></span></button>`;
  body.innerHTML = `
    <div class="card"><div class="row"><div class="grow"><div class="eyebrow">Ready to export</div>
      <div style="font-size:18px;font-weight:700;margin-top:2px"><span class="mono">${recs.length}</span> items &middot; <span class="mono">${nPh}</span> photos</div></div>
      ${job.signoff ? `<span class="pill ok">${ICON.check} Signed off</span>` : '<span class="pill warn">Not signed off</span>'}</div>
      ${bad ? `<p style="margin:10px 0 0;color:var(--bad);font-size:14px">${bad} record${bad === 1 ? '' : 's'} still fail QA. You can still export a working copy.</p>` : ''}
      <div class="mute mono" style="margin-top:10px;font-size:12px;overflow-wrap:anywhere">${esc(AB.packageBase(job))}</div></div>
    ${tile('xPkg', ICON.box, 'Full as-built package', 'CSV, GeoJSON, KMZ, photo log, original photos and a backup another phone can import', 'pri')}
    <div class="sec">Single files</div>
    <div class="xgrid">
      ${tile('xCsv', ICON.table, 'CSV', 'Spreadsheet, one row per point')}
      ${tile('xGeo', ICON.layers, 'GeoJSON', 'For GIS software')}
      ${tile('xKmz', ICON.globe, 'KMZ', 'Google Earth with photos and plan')}
      ${tile('xLog', ICON.print, 'Photo log', 'Print or save as PDF')}
    </div>
    <div class="sec">Job</div>
    ${tile('xSet', ICON.gear, 'Job settings', 'Number, name, client, State Plane zone, delete job')}`;
  const run = (fn) => async () => { try { await fn(); } catch (e) { console.error(e); toast('Export failed: ' + e.message, 5000); } };
  $('#xPkg').onclick = run(async () => {
    toast('Building package…');
    const d = await buildPackage(job, recs, photos);
    await deliver(new Blob([d], { type: 'application/zip' }), AB.packageBase(job) + '.zip');
  });
  $('#xCsv').onclick = run(() => deliver(new Blob([AB.toCSV(job, recs, photos)], { type: 'text/csv' }), AB.packageBase(job) + '.csv'));
  $('#xGeo').onclick = run(() => deliver(new Blob([AB.toGeoJSON(job, recs, photos)], { type: 'application/geo+json' }), AB.packageBase(job) + '.geojson'));
  $('#xKmz').onclick = run(async () => deliver(new Blob([await buildKMZ(job, recs, photos)], { type: 'application/vnd.google-earth.kmz' }), AB.packageBase(job) + '.kmz'));
  $('#xLog').onclick = run(() => {
    $('#printlog').innerHTML = photoLogBody(job, recs, photos, p => photoURL(p));
    setTimeout(() => window.print(), 300);
  });
  $('#xSet').onclick = () => jobDialog(job);
}

async function deliver(blob, name) {
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] }) && /Android|iPhone|iPad/i.test(navigator.userAgent)) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  toast('Saved ' + name);
}

const bytes = async blob => new Uint8Array(await blob.arrayBuffer());
const photoName = (r, i) => `${r.recordId}_${AB.pad(i + 1, 2)}.jpg`;

async function shrink(blob, max) {
  try {
    const bmp = await createImageBitmap(blob);
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise(res => c.toBlob(b => res(b || blob), 'image/jpeg', 0.8));
  } catch (e) { return blob; }
}

async function buildKMZ(job, recs, photos) {
  const plan = await DB.get('plans', job.id);
  let kml = AB.toKML(job, recs, photos);
  const files = [];
  if (plan && plan.c) {
    const q = AB.planCorners(plan).map(c => `${c.lon.toFixed(8)},${c.lat.toFixed(8)},0`).join(' ');
    kml = kml.replace('xmlns="http://www.opengis.net/kml/2.2"', 'xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"')
      .replace('</Document>', `<GroundOverlay><name>Plan sheet: ${AB.xml(plan.name)}</name><color>b3ffffff</color><Icon><href>files/plan.jpg</href></Icon><gx:LatLonQuad><coordinates>${q}</coordinates></gx:LatLonQuad></GroundOverlay>\n</Document>`);
    files.push({ name: 'files/plan.jpg', data: await bytes(await shrink(plan.blob, 4096)) });
  }
  files.unshift({ name: 'doc.kml', data: kml });
  for (const r of recs) for (const [i, p] of (photos[r.id] || []).entries()) files.push({ name: 'files/' + photoName(r, i), data: await bytes(await shrink(p.blob, 1024)) });
  return AB.zip(files);
}

function photoLogBody(job, recs, photos, src) {
  const e = esc;
  const head = `<div class="pg"><h1 style="font-size:18pt;margin:0 0 4px">As-built photo log</h1>
    <p>${e(job.number)} &mdash; ${e(job.name)}${job.client ? ` &middot; ${e(job.client)}` : ''}<br>Exported ${e(AB.localDate())} &middot; ${recs.length} items &middot; Coordinates: WGS84 and ${e(ZONES[job.zone].name)} (US ft)
    ${job.signoff ? `<br>Signed off by ${e(job.signoff.name)} on ${e(job.signoff.date)}` : '<br>Not yet signed off'}</p></div>`;
  return head + recs.slice().sort((a, b) => a.recordId.localeCompare(b.recordId)).map(r => {
    const t = TYPES[r.type] || {}, ph = photos[r.id] || [];
    const rows = [['Record', r.recordId], ['Item', t.name], ['Tag', r.tag], ['Size/model', r.size], ['Status', r.status],
      ...r.points.map((p, i) => { const sp = AB.toStatePlane(p.lat, p.lon, job.zone);
        return [r.points.length > 1 ? `Vertex ${i + 1}` : 'Location', `${p.lat.toFixed(7)}, ${p.lon.toFixed(7)} ±${AB.accFt(p.acc).toFixed(1)} ft · E ${sp.e.toFixed(1)} N ${sp.n.toFixed(1)}`]; }),
      ['Depth to top', r.depthIn ? r.depthIn + ' in' : ''], ...((r.ties || []).filter(Boolean).map(x => ['Tie', x])),
      ['Notes', r.notes], ['Captured', `${AB.localStamp(r.createdAt)} by ${r.capturedBy || ''}`]].filter(x => x[1]);
    return `<div class="pg"><h2 style="font-size:14pt;margin:0 0 6px">${e(t.name)} ${e(r.tag)}</h2>
      <table>${rows.map(([k, v]) => `<tr><td style="width:28%"><b>${e(k)}</b></td><td>${e(v)}</td></tr>`).join('')}</table>
      <div style="margin-top:6px">${ph.map((p, i) => `<figure style="display:inline-block;width:31%;margin:1%;vertical-align:top"><img src="${src(p, r, i)}" style="width:100%"><figcaption style="font-size:9pt">${e(p.kind)} &middot; ${e(photoName(r, i))}</figcaption></figure>`).join('')}</div></div>`;
  }).join('');
}

async function buildPackage(job, recs, photos) {
  const base = AB.packageBase(job);
  const files = [
    { name: `${base}/${base}.csv`, data: AB.toCSV(job, recs, photos) },
    { name: `${base}/${base}.geojson`, data: AB.toGeoJSON(job, recs, photos) },
    { name: `${base}/${base}.kmz`, data: await buildKMZ(job, recs, photos) },
    { name: `${base}/${base}_PhotoLog.html`, data: `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(base)} photo log</title><style>body{font:11pt/1.35 system-ui,sans-serif;margin:16px}table{border-collapse:collapse;width:100%}td{border:1px solid #999;padding:3px 6px}.pg{page-break-after:always;margin-bottom:28px}</style></head><body>` +
        photoLogBody(job, recs, photos, (p, r, i) => 'photos/' + photoName(r, i)) + '</body></html>' }
  ];
  const backup = { app: 'asbuilt-capture', version: 1, exported: Date.now(), job, records: recs, photos: [] };
  for (const r of recs) for (const [i, p] of (photos[r.id] || []).entries()) {
    files.push({ name: `${base}/photos/${photoName(r, i)}`, data: await bytes(p.blob) });
    backup.photos.push({ id: p.id, recordId: r.id, kind: p.kind, lat: p.lat, lon: p.lon, acc: p.acc, time: p.time, type: p.type, file: `photos/${photoName(r, i)}` });
  }
  const plan = await DB.get('plans', job.id);
  if (plan) {
    const ext = (plan.blob.type || '').includes('png') ? 'png' : 'jpg';
    files.push({ name: `${base}/plan/plan.${ext}`, data: await bytes(plan.blob) });
    backup.plan = Object.assign({}, plan, { blob: undefined, file: `plan/plan.${ext}` });
  }
  files.push({ name: `${base}/backup.json`, data: JSON.stringify(backup) });
  return AB.zip(files);
}

// Reads zips written by this app (stored, uncompressed)
function unzipStored(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), out = {};
  let o = 0;
  while (o + 30 <= u8.length && dv.getUint32(o, true) === 0x04034b50) {
    const method = dv.getUint16(o + 8, true), size = dv.getUint32(o + 18, true), nl = dv.getUint16(o + 26, true), xl = dv.getUint16(o + 28, true);
    const name = new TextDecoder().decode(u8.subarray(o + 30, o + 30 + nl));
    const start = o + 30 + nl + xl;
    if (method !== 0) throw new Error('This zip was re-compressed. Import the original package file.');
    out[name] = u8.subarray(start, start + size);
    o = start + size;
  }
  return out;
}

async function importPackage(file) {
  try {
    const files = unzipStored(new Uint8Array(await file.arrayBuffer()));
    const key = Object.keys(files).find(k => k.endsWith('backup.json'));
    if (!key) throw new Error('No backup.json in this zip');
    const root = key.slice(0, -'backup.json'.length);
    const b = JSON.parse(new TextDecoder().decode(files[key]));
    const existing = await DB.get('jobs', b.job.id);
    if (existing && !confirm(`Job ${b.job.number} is already on this phone. Merge the package into it? Newer edits win.`)) return;
    await DB.put('jobs', Object.assign({}, existing || {}, b.job));
    for (const r of b.records) {
      const cur = await DB.get('records', r.id);
      if (!cur || (r.updatedAt || 0) >= (cur.updatedAt || 0)) await DB.put('records', r);
    }
    for (const p of b.photos) {
      if (await DB.get('photos', p.id)) continue;
      const data = files[root + p.file];
      if (data) await DB.put('photos', { id: p.id, recordId: p.recordId, kind: p.kind, lat: p.lat, lon: p.lon, acc: p.acc, time: p.time, type: p.type, blob: new Blob([data], { type: p.type || 'image/jpeg' }) });
    }
    if (b.plan && files[root + b.plan.file]) {
      const cur = await DB.get('plans', b.job.id);
      if (!cur || (b.plan.updatedAt || 0) >= (cur.updatedAt || 0)) {
        const pl = Object.assign({}, b.plan); delete pl.file;
        pl.blob = new Blob([files[root + b.plan.file]], { type: b.plan.type || 'image/jpeg' });
        await DB.put('plans', pl);
      }
    }
    toast(`Imported ${b.records.length} items, ${b.photos.length} photos`);
    go('job', { jobId: b.job.id, tab: 'items' });
  } catch (e) { console.error(e); toast('Import failed: ' + e.message, 5000); }
}

window.ABApp = { DB, go, esc, toast, modal, uid, shrink };

// ---------------- Boot ----------------
(async () => {
  try { await DB.open(); } catch (e) { $('#main').innerHTML = '<div class="card">This browser blocked on-device storage. Open the app in Safari or Chrome, not a private window.</div>'; return; }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  render();
})();
window.addEventListener('pagehide', () => { if (current) saveCurrent(); });
document.addEventListener('visibilitychange', () => { if (document.hidden && current) saveCurrent(); });
}
