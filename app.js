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

function setHeader(title, back) {
  $('#title').textContent = title;
  $('#back').hidden = !back;
  $('#crewBtn').textContent = S.crew ? S.crew.split(' ')[0] : 'Crew';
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
    <label for="crewIn">Crew lead name</label><input id="crewIn" autocomplete="name" value="${esc(S.crew)}">
    <div class="row" style="margin-top:14px"><button class="pri grow" id="crewOk">Save</button></div>`, m => {
    m.querySelector('#crewOk').onclick = () => {
      S.crew = m.querySelector('#crewIn').value.trim();
      try { localStorage.setItem('crew', S.crew); } catch (e) {}
      m.remove(); setHeader($('#title').textContent, S.view !== 'jobs');
      if (then) then();
    };
    m.querySelector('#crewIn').focus();
  });
}

async function render() {
  const main = $('#main');
  document.querySelectorAll('.fab').forEach(f => f.remove());
  if (S.view === 'jobs') return renderJobs(main);
  if (S.view === 'job') return renderJob(main);
  if (S.view === 'record') return renderRecord(main);
}

// ---------------- Jobs ----------------
async function renderJobs(main) {
  setHeader('As-Built Capture', false);
  const jobs = (await DB.all('jobs')).sort((a, b) => b.createdAt - a.createdAt);
  const counts = {};
  for (const r of await DB.all('records')) counts[r.jobId] = (counts[r.jobId] || 0) + 1;
  main.innerHTML = `
    <h2>Jobs</h2>
    ${jobs.length ? `<div class="card">${jobs.map(j => `
      <div class="item" data-job="${esc(j.id)}">
        <div class="grow"><b>${esc(j.number)}</b> &mdash; ${esc(j.name)}<div class="mute">${counts[j.id] || 0} items &middot; ${esc(ZONES[j.zone] ? ZONES[j.zone].name : '')}</div></div>
        ${j.signoff ? '<span class="pill ok">Signed off</span>' : ''}
      </div>`).join('')}</div>`
      : `<div class="card empty">No jobs on this phone yet.<br>Start one, or import a package sent from another phone.</div>`}
    <div class="row" style="margin-top:10px"><button id="importBtn">Import package</button><input type="file" id="importIn" accept=".zip,application/zip" hidden></div>
    <p class="mute" style="margin-top:20px">Records are saved on this phone and work offline. Export a package at the end of each day as a backup.</p>`;
  main.querySelectorAll('[data-job]').forEach(el => el.onclick = () => go('job', { jobId: el.dataset.job, tab: 'items' }));
  const fab = document.createElement('button');
  fab.className = 'pri fab'; fab.textContent = '+ New job';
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
  setHeader(`${job.number} ${job.name}`, true);
  // Drafts left open when the app closed: keep any with data, drop empty ones
  for (const r of records.filter(r => r.draft)) {
    if (!r.points.length && !(photos[r.id] || []).length && !r.tag) { DB.del('records', r.id); continue; }
    r.draft = false; DB.put('records', r);
  }
  const live = records.filter(r => !r.draft);
  const qa = live.map(r => ({ r, issues: AB.qaRecord(r, photos[r.id]) }));
  const bad = qa.filter(x => x.issues.length).length;
  const tabs = [['items', `Items (${live.length})`], ['map', 'Map'], ['qa', bad ? `QA (${bad})` : 'QA'], ['export', 'Export']];
  main.innerHTML = `<div class="tabs" role="tablist">${tabs.map(([k, l]) => `<button role="tab" data-tab="${k}" class="${S.tab === k ? 'on' : ''}">${esc(l)}</button>`).join('')}</div><div id="tabBody"></div>`;
  main.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { S.tab = b.dataset.tab; render(); });
  const body = $('#tabBody');
  if (S.tab === 'items') renderItems(body, job, live, photos);
  if (S.tab === 'map') ABMap.render(body, job, live, photos);
  if (S.tab === 'qa') renderQA(body, job, qa);
  if (S.tab === 'export') renderExport(body, job, live, photos);
  if (S.tab === 'items') {
    const fab = document.createElement('button');
    fab.className = 'pri fab'; fab.textContent = '+ Add item';
    fab.onclick = () => typePicker(job);
    document.body.appendChild(fab);
  }
}

function renderItems(body, job, recs, photos) {
  if (!recs.length) { body.innerHTML = `<div class="card empty">No items yet. Tap <b>+ Add item</b> as each item is set, before backfill.</div>`; return; }
  const today = AB.localDate();
  const todayN = recs.filter(r => AB.localDate(new Date(r.createdAt)) === today).length;
  body.innerHTML = `<p class="mute">${todayN} captured today &middot; ${recs.length} total</p><div class="card">${recs.map(r => {
    const t = TYPES[r.type] || {}, ph = photos[r.id] || [], iss = AB.qaRecord(r, ph);
    const acc = r.points.length ? Math.max(...r.points.map(p => AB.accFt(p.acc))) : null;
    return `<div class="item" data-rec="${esc(r.id)}">
      ${ph[0] ? `<img class="thumb" alt="" src="${photoURL(ph[0])}">` : '<div class="thumb"></div>'}
      <div class="grow"><b>${esc(t.name)}</b> ${esc(r.tag)}<div class="mute">${esc(r.recordId)}${acc !== null ? ` &middot; &plusmn;${acc.toFixed(1)} ft` : ''}${r.status !== 'Installed' ? ` &middot; ${esc(r.status)}` : ''}</div></div>
      ${iss.length ? `<span class="pill bad">${iss.length} to fix</span>` : '<span class="pill ok">OK</span>'}
    </div>`;
  }).join('')}</div>`;
  body.querySelectorAll('[data-rec]').forEach(el => el.onclick = () => go('record', { recordId: el.dataset.rec }));
}

function typePicker(job) {
  modal(`<h2>What are you capturing?</h2>${CATALOG.map(([cat, items]) => `
    <h3>${esc(cat)}</h3><div class="typegrid grid2">${items.map(([code, name, geom]) =>
      `<button data-code="${code}">${esc(name)}${geom === 'L' ? ' <span class="mute">(line)</span>' : ''}</button>`).join('')}</div>`).join('')}`, m => {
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
  const chk = job.qaChecks || {};
  const checks = [
    ['tags', 'Every item on the plan tag list has a record, or a status saying why not'],
    ['overlay', 'Points plot in the right place against the plan (see Sketch)'],
    ['drawing', 'Changes from plan are carried onto the as-built drawing']
  ];
  const allChecks = checks.every(([k]) => chk[k]);
  const canSign = qa.length && !bad.length && allChecks;
  body.innerHTML = `
    <div class="card"><div class="row"><div class="grow"><b>${qa.length - bad.length} of ${qa.length}</b> records pass</div>
      ${bad.length ? `<span class="pill bad">${bad.length} to fix</span>` : qa.length ? '<span class="pill ok">All pass</span>' : ''}</div></div>
    ${bad.length ? `<h3>Records to fix</h3><div class="card">${bad.map(({ r, issues }) => `
      <div class="item" data-rec="${esc(r.id)}"><div class="grow"><b>${esc((TYPES[r.type] || {}).name)}</b> ${esc(r.tag)} <span class="mute">${esc(r.recordId)}</span>
      <ul class="issues">${issues.map(i => `<li>${esc(i)}</li>`).join('')}</ul></div></div>`).join('')}</div>` : ''}
    <h3>Office checks</h3><div class="card">${checks.map(([k, l]) => `
      <label class="row" style="font-weight:400;margin:8px 0"><input type="checkbox" data-chk="${k}" ${chk[k] ? 'checked' : ''} style="width:24px;height:24px"> <span class="grow">${esc(l)}</span></label>`).join('')}</div>
    <h3>Project manager sign-off</h3><div class="card">
      ${job.signoff ? `<p>Signed off by <b>${esc(job.signoff.name)}</b> on ${esc(job.signoff.date)}.</p><button id="unsign">Withdraw sign-off</button>`
      : `<p class="mute">${canSign ? 'Ready to release the as-built package.' : 'Sign-off opens once every record passes and the office checks are ticked. The job is not closed for billing until QA passes.'}</p>
        <label for="pmName">Project manager</label><input id="pmName">
        <div class="row" style="margin-top:10px"><button class="dark grow" id="sign" ${canSign ? '' : 'disabled'}>Sign off as-built</button></div>`}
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
  const t = TYPES[rec.type];
  setHeader(`${t.name} ${rec.tag || ''}`.trim(), true);
  main.innerHTML = `
    <p class="mute">${esc(rec.recordId)} &middot; ${esc(t.cat)} &middot; ${t.buried ? 'Buried item: capture before backfill' : 'Visible item'}</p>
    <div class="grid2">
      <div><label for="fTag">Plan tag</label><input id="fTag" value="${esc(rec.tag)}" placeholder="e.g. V-7" autocapitalize="characters"></div>
      <div><label for="fStatus">Status</label><select id="fStatus">${STATUSES.map(s => `<option ${s === rec.status ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></div>
    </div>
    <label for="fSize">Size, model, manufacturer</label><input id="fSize" value="${esc(rec.size)}" placeholder="e.g. 1 in Rain Bird PEB">

    <h2>Location</h2>
    <div class="gps" id="gps"></div>

    ${t.buried ? `<label for="fDepth">Depth to top (in)${t.minDepthIn ? ` &middot; spec ${t.minDepthIn} in min` : ''}</label><input id="fDepth" type="number" inputmode="decimal" min="0" step="0.5" value="${rec.depthIn || ''}">` : ''}

    <label>Tie measurements to permanent points${t.buried ? ' (2 required)' : ''}</label>
    ${[0, 1, 2].map(i => `<input data-tie="${i}" style="margin-bottom:6px" value="${esc((rec.ties || [])[i])}" placeholder="${['e.g. 14 ft 2 in from NE building corner', 'e.g. 6 ft 0 in from back of curb', 'Optional third tie'][i]}">`).join('')}

    <h2>Photos</h2>
    <div id="photoBox"></div>

    <label for="fNotes">Notes${rec.status !== 'Installed' ? ' (reason for change required)' : ''}</label>
    <textarea id="fNotes" placeholder="e.g. Moved 4 ft east to clear tree root">${esc(rec.notes)}</textarea>

    <div id="qaBox"></div>
    <div class="row" style="margin-top:18px"><button class="pri grow" id="done">Done</button><button class="del" id="delRec">Delete</button></div>
    <p class="mute">Captured by ${esc(rec.capturedBy || 'unknown')} &middot; ${esc(AB.localStamp(rec.createdAt))}. Changes save as you type.</p>`;

  const bind = (sel, key, conv) => { const el = $(sel); if (el) el.oninput = () => { rec[key] = conv ? conv(el.value) : el.value; queueSave(); refreshQA(); if (key === 'tag') setHeader(`${t.name} ${rec.tag}`.trim(), true); }; };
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
  const box = $('#qaBox');
  if (box) box.innerHTML = iss.length
    ? `<div class="card"><b>Still needed before QA passes</b><ul class="issues">${iss.map(i => `<li>${esc(i)}</li>`).join('')}</ul></div>`
    : `<div class="card"><span class="pill ok">Ready for QA</span></div>`;
}

function renderGPS(rec, t) {
  const box = $('#gps');
  const tierSel = () => `<select id="tierSel" style="background:#ffffff14;color:#fff;border-color:#ffffff44">${Object.entries(TIERS).map(([k, v]) =>
    `<option value="${k}" ${k === rec.tier ? 'selected' : ''} style="color:#000">${esc(v.label)}: under ${v.maxFt} ft</option>`).join('')}</select>`;
  box.innerHTML = `
    <div class="row"><div class="grow"><div class="mute" style="color:#ffffffaa">Live accuracy</div><div class="big" id="gAcc">&ndash;</div></div>
      <div style="text-align:right"><div class="mute" style="color:#ffffffaa">Target</div><b>${esc(TIERS[rec.tier].maxFt)} ft</b></div></div>
    <div class="meter"><i id="gBar"></i></div>
    <div id="gMsg" style="font-size:14px;min-height:20px"></div>
    <label for="tierSel" style="color:#ffffffcc">Accuracy tier</label>${tierSel()}
    <div class="row" style="margin-top:12px">
      <button class="pri grow" id="gSave">${t.geom === 'L' ? 'Add vertex here' : (rec.points.length ? 'Re-take location' : 'Save location')}</button>
    </div>
    <ol class="verts" id="gList"></ol>
    <details style="margin-top:8px"><summary style="font-size:14px;cursor:pointer">Enter coordinates by hand</summary>
      <p style="font-size:13px;color:#ffffffbb">Use when a separate GNSS receiver app shows a better fix.</p>
      <div class="grid2"><input id="mLat" inputmode="decimal" placeholder="Latitude"><input id="mLon" inputmode="decimal" placeholder="Longitude"></div>
      <div class="grid2" style="margin-top:6px"><input id="mAcc" inputmode="decimal" placeholder="Accuracy (ft)"><button id="mAdd">Add</button></div>
    </details>`;
  $('#tierSel').onchange = e => { rec.tier = e.target.value; queueSave(); renderGPS(rec, t); refreshQA(); };

  const list = () => {
    $('#gList').innerHTML = rec.points.map((p, i) => `<li>${p.lat.toFixed(7)}, ${p.lon.toFixed(7)} &plusmn;${AB.accFt(p.acc).toFixed(1)} ft
      ${t.geom === 'L' ? `<button data-rm="${i}" style="min-height:30px;padding:0 8px;margin-left:6px;font-size:13px">Remove</button>` : ''}</li>`).join('')
      || `<li style="list-style:none;margin-left:-20px;color:#ffffffaa">${t.geom === 'L' ? 'Walk the open trench: add the start, every bend, tee or depth change, every 50 ft, and the end.' : 'Stand directly over the item and wait for accuracy to settle.'}</li>`;
    $('#gList').querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { rec.points.splice(+b.dataset.rm, 1); queueSave(); list(); refreshQA(); });
  };
  list();

  const addPoint = p => {
    if (t.geom === 'L') rec.points.push(p); else rec.points = [p];
    queueSave(); list(); refreshQA();
    $('#gSave').textContent = t.geom === 'L' ? 'Add vertex here' : 'Re-take location';
  };

  $('#gSave').onclick = () => {
    const f = GPS.fix();
    if (!f) return toast('No GPS fix yet. Wait for the accuracy reading.');
    const ft = AB.accFt(f.acc);
    if (ft > TIERS[rec.tier].maxFt && !confirm(`Accuracy is ${ft.toFixed(1)} ft, worse than the ${TIERS[rec.tier].maxFt} ft target. Save anyway? Record 2 tie measurements if you do.`)) return;
    addPoint({ lat: f.lat, lon: f.lon, acc: f.acc, n: f.n, time: Date.now(), src: 'gps' });
    toast(`Saved ±${ft.toFixed(1)} ft from ${f.n} readings`);
  };
  $('#mAdd').onclick = () => {
    const lat = parseFloat($('#mLat').value), lon = parseFloat($('#mLon').value), accFt = parseFloat($('#mAcc').value);
    if (!(lat > 24 && lat < 50 && lon < -60 && lon > -130 && accFt > 0)) return toast('Enter latitude, longitude (negative in Texas) and accuracy in ft');
    addPoint({ lat, lon, acc: accFt / 3.280833333, n: 1, time: Date.now(), src: 'manual' });
    ['#mLat', '#mLon', '#mAcc'].forEach(s => $(s).value = '');
  };

  const update = () => {
    const accEl = $('#gAcc'); if (!accEl) return;
    const msg = $('#gMsg'), bar = $('#gBar');
    if (GPS.error && !GPS.last) { accEl.textContent = '–'; msg.textContent = GPS.error; return; }
    if (!GPS.last) { msg.textContent = 'Starting GPS…'; return; }
    const f = GPS.fix() || GPS.last;
    const ft = AB.accFt(f.acc), target = TIERS[rec.tier].maxFt;
    accEl.textContent = `±${ft < 10 ? ft.toFixed(1) : Math.round(ft)} ft`;
    const ok = ft <= target;
    bar.style.width = Math.max(6, Math.min(100, 100 * target / ft)) + '%';
    bar.style.background = ok ? '#3ccf6e' : ft <= target * 3 ? '#ffb020' : '#ff5252';
    msg.textContent = ok ? `Meets ${TIERS[rec.tier].label.toLowerCase()} · ${AB.fixType(f.acc)} · ${GPS.samples.length} reading${GPS.samples.length === 1 ? '' : 's'}`
      : rec.tier !== 'phone' && ft > 6 ? `Phone GPS alone will not reach ${target} ft. Pair a GNSS receiver, or save with 2 ties.` : 'Hold still over the item and let it settle…';
  };
  GPS.listeners.clear();
  GPS.listeners.add(update);
  GPS.start();
  update();
}

async function renderPhotos(rec, t) {
  const box = $('#photoBox');
  const ph = (await DB.by('photos', 'recordId', rec.id)).sort((a, b) => a.time - b.time);
  const need = ['Context', 'Close-up'].concat(t.buried ? ['Depth'] : []);
  const have = new Set(ph.map(p => p.kind));
  const next = need.find(k => !have.has(k)) || (t.buried && !have.has('Covered') ? 'Covered' : 'Other');
  const hints = { Context: 'Wide shot from 15–30 ft with a landmark in view', 'Close-up': 'Tag, model or size readable; include a scale reference', Depth: 'Tape measure in the open trench, before backfill', Covered: 'Finished box lid, head or marker after backfill', Other: 'Anything else worth keeping' };
  box.innerHTML = `
    <div class="need">${need.map(k => `<span>${have.has(k) ? '✅' : '⬜'} ${esc(k)}</span>`).join('')}</div>
    <div class="grid2" style="margin-top:8px"><select id="pKind" aria-label="Photo type">${PHOTO_KINDS.map(k => `<option ${k === next ? 'selected' : ''}>${esc(k)}</option>`).join('')}</select>
    <button class="dark" id="pTake">Take photo</button></div>
    <p class="mute" id="pHint" style="margin:6px 0 0">${esc(hints[next])}</p>
    <input type="file" id="pIn" accept="image/*" capture="environment" hidden>
    <div class="photos">${ph.map(p => `<figure><img alt="${esc(p.kind)} photo" src="${photoURL(p)}"><button class="x" data-del="${esc(p.id)}" aria-label="Delete photo">&times;</button><figcaption>${esc(p.kind)}${p.acc ? ` &middot; &plusmn;${AB.accFt(p.acc).toFixed(0)} ft` : ''}</figcaption></figure>`).join('')}</div>`;
  $('#pKind').onchange = e => { $('#pHint').textContent = hints[e.target.value]; };
  $('#pTake').onclick = () => $('#pIn').click();
  $('#pIn').onchange = async e => {
    const file = e.target.files[0]; if (!file) return;
    const f = GPS.fix() || GPS.last;
    await DB.put('photos', {
      id: uid(), recordId: rec.id, kind: $('#pKind').value, blob: file, type: file.type || 'image/jpeg',
      lat: f ? f.lat : null, lon: f ? f.lon : null, acc: f ? f.acc : null, time: Date.now()
    });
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
  body.innerHTML = `
    <div class="card"><b>${recs.length}</b> items &middot; <b>${nPh}</b> photos${bad ? ` &middot; <span class="pill bad">${bad} fail QA</span>` : ''}${job.signoff ? ' &middot; <span class="pill ok">Signed off</span>' : ' &middot; <span class="pill warn">Not signed off</span>'}
      <p class="mute">File names follow the standard: ${esc(AB.packageBase(job))}</p></div>
    <div class="card">
      <h3 style="margin-top:0">Full as-built package</h3>
      <p class="mute">One zip: CSV, GeoJSON, KMZ, printable photo log, original photos named by record ID, and a backup another phone can import.</p>
      <button class="pri" id="xPkg" style="width:100%">Export package</button>
    </div>
    <div class="card"><h3 style="margin-top:0">Single files</h3>
      <div class="grid2"><button id="xCsv">CSV</button><button id="xGeo">GeoJSON</button><button id="xKmz">KMZ (Google Earth)</button><button id="xLog">Print photo log</button></div>
    </div>
    <div class="card"><h3 style="margin-top:0">Job</h3><button id="xSet" style="width:100%">Job settings</button></div>`;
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
