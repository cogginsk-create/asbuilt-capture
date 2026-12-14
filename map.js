/* As-Built Capture — job map: basemap choice and an adjustable plan-sheet overlay */
{
'use strict';
const BASEMAPS = {
  satellite: { label: 'Satellite', url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', attr: 'Imagery &copy; Esri and its data providers', maxNative: 19 },
  street: { label: 'Street', url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', attr: '&copy; OpenStreetMap contributors', maxNative: 19 },
  none: { label: 'Blank' }
};
const STEPS = [
  'Step 1 of 4: tap point A on the plan sheet, such as a building corner or an item shown on the plan.',
  'Step 2 of 4: tap where point A really is. Tap a captured item to snap to it, or the spot on the satellite image.',
  'Step 3 of 4: tap point B on the plan sheet, as far from A as you can.',
  'Step 4 of 4: tap where point B really is.'
];

const M = { map: null, job: null, recs: [], plan: null, img: null, url: null, base: null, mode: 'view', picks: [], tmp: [] };
const A = () => window.ABApp;

async function render(body, job, recs) {
  if (M.map) { M.map.remove(); M.map = null; }
  if (M.url) { URL.revokeObjectURL(M.url); M.url = null; }
  Object.assign(M, { job, recs, plan: await A().DB.get('plans', job.id), img: null, mode: 'view', picks: [], tmp: [] });
  const esc = A().esc;
  const baseKey = job.basemap || (navigator.onLine ? 'satellite' : 'none');
  body.innerHTML = `
    <div class="row" style="margin-bottom:8px">
      <div class="seg grow" role="group" aria-label="Base map">${Object.entries(BASEMAPS).map(([k, b]) =>
        `<button data-base="${k}" class="${k === baseKey ? 'on' : ''}">${esc(b.label)}</button>`).join('')}</div>
      <button id="locBtn" aria-label="Show my location">My location</button>
    </div>
    <div id="map" class="map"></div>
    <div id="planBar" class="card"></div>
    <input type="file" id="planIn" accept="image/*,application/pdf,.pdf" hidden>`;

  const map = M.map = L.map('map', { zoomAnimation: false, maxZoom: 22, zoomSnap: 0.25, zoomDelta: 0.5 });
  map.attributionControl.setPrefix('Leaflet');
  map.createPane('plan').style.zIndex = 350;
  setBase(baseKey);

  // Captured items
  const bounds = [];
  for (const r of recs.filter(r => r.points && r.points.length)) {
    const t = AB.TYPES[r.type] || {};
    const ll = r.points.map(p => [p.lat, p.lon]);
    ll.forEach(x => bounds.push(x));
    const label = r.tag || r.recordId.split('-').slice(-2).join('-');
    const lyr = t.geom === 'L' && ll.length > 1
      ? L.polyline(ll, { color: '#ff5a1f', weight: 4 })
      : L.circleMarker(ll[0], { radius: 7, color: '#fff', weight: 2, fillColor: '#ff5a1f', fillOpacity: 1 });
    lyr.bindTooltip(label, { permanent: true, direction: 'right', offset: [8, 0], className: 'lbl' });
    lyr.on('click', e => {
      L.DomEvent.stopPropagation(e);
      if (M.mode === 'align' && M.picks.length % 2 === 1) {
        // snap to the item (nearest vertex of a line)
        const near = r.points.reduce((b, p) => { const d = map.distance(e.latlng, [p.lat, p.lon]); return d < b.d ? { d, p } : b; }, { d: Infinity }).p;
        return alignPick(L.latLng(near.lat, near.lon), true);
      }
      if (M.mode === 'align') return alignPick(e.latlng);
      if (M.mode === 'view') A().go('record', { recordId: r.id });
    });
    lyr.addTo(map);
  }

  if (bounds.length) map.fitBounds(bounds, { padding: [40, 40], maxZoom: 20 });
  else if (M.plan && M.plan.c) map.fitBounds(AB.planCorners(M.plan).map(c => [c.lat, c.lon]), { padding: [20, 20] });
  else map.setView([32.7767, -96.797], 16);

  if (M.plan) addPlanImage();
  map.on('zoom viewreset zoomend moveend resize', placePlan);
  map.on('click', e => { if (M.mode === 'align') alignPick(e.latlng); });

  body.querySelectorAll('[data-base]').forEach(b => b.onclick = async () => {
    body.querySelectorAll('[data-base]').forEach(x => x.classList.toggle('on', x === b));
    setBase(b.dataset.base);
    const j = await A().DB.get('jobs', job.id); j.basemap = b.dataset.base; await A().DB.put('jobs', j); M.job = j;
  });
  document.getElementById('locBtn').onclick = locate;
  document.getElementById('planIn').onchange = e => { if (e.target.files[0]) loadPlanFile(e.target.files[0]); e.target.value = ''; };
  bar();
  setTimeout(() => map.invalidateSize(), 50);
}

function setBase(k) {
  if (M.base) { M.map.removeLayer(M.base); M.base = null; }
  const b = BASEMAPS[k];
  M.map.getContainer().classList.toggle('blank', !b.url);
  if (b.url) M.base = L.tileLayer(b.url, { attribution: b.attr, maxNativeZoom: b.maxNative, maxZoom: 22 }).addTo(M.map);
}

let locLayer = null;
function locate() {
  M.map.once('locationfound', e => {
    if (locLayer) M.map.removeLayer(locLayer);
    locLayer = L.layerGroup([
      L.circle(e.latlng, { radius: e.accuracy, color: '#1e88e5', weight: 1, fillOpacity: 0.12, interactive: false }),
      L.circleMarker(e.latlng, { radius: 6, color: '#fff', weight: 2, fillColor: '#1e88e5', fillOpacity: 1, interactive: false })
    ]).addTo(M.map);
    M.map.setView(e.latlng, Math.max(M.map.getZoom(), 19));
  });
  M.map.once('locationerror', () => A().toast('Location is not available. Allow location for this site.'));
  M.map.locate({ enableHighAccuracy: true, timeout: 15000 });
}

// ---------- Plan overlay ----------
function addPlanImage() {
  const pane = M.map.getPane('plan');
  pane.innerHTML = '';
  M.url = URL.createObjectURL(M.plan.blob);
  const img = M.img = document.createElement('img');
  img.className = 'planimg'; img.alt = 'Plan sheet'; img.src = M.url;
  img.style.width = M.plan.w + 'px'; img.style.height = M.plan.h + 'px';
  pane.appendChild(img);
  enableDrag(img);
  placePlan();
}

function placePlan() {
  const p = M.plan, img = M.img;
  if (!p || !img || !M.map) return;
  const P = M.map.latLngToLayerPoint([p.c.lat, p.c.lon]);
  const k = p.s * Math.pow(2, M.map.getZoom() - 20);
  img.style.transform = `translate(${P.x}px,${P.y}px) rotate(${p.rot}deg) scale(${k}) translate(${-p.w / 2}px,${-p.h / 2}px)`;
  let op = p.visible === false ? 0 : p.opacity;
  if (M.mode === 'align') op = M.picks.length % 2 === 0 ? 0.85 : 0.2;
  img.style.opacity = op;
  img.style.pointerEvents = M.mode === 'adjust' ? 'auto' : 'none';
  img.classList.toggle('adjusting', M.mode === 'adjust');
}

let saveT = null;
function savePlan(now) {
  M.plan.updatedAt = Date.now();
  clearTimeout(saveT);
  const go = () => A().DB.put('plans', M.plan);
  if (now) return go();
  saveT = setTimeout(go, 400);
}

function enableDrag(img) {
  let st = null;
  img.addEventListener('pointerdown', e => {
    if (M.mode !== 'adjust') return;
    e.preventDefault(); e.stopPropagation();
    img.setPointerCapture(e.pointerId);
    M.map.dragging.disable();
    st = { x: e.clientX, y: e.clientY, c: AB.merc(M.plan.c.lat, M.plan.c.lon) };
  });
  img.addEventListener('pointermove', e => {
    if (!st) return;
    const k = Math.pow(2, 20 - M.map.getZoom());
    M.plan.c = AB.unmerc(st.c.x + (e.clientX - st.x) * k, st.c.y + (e.clientY - st.y) * k);
    placePlan();
  });
  const end = () => { if (!st) return; st = null; M.map.dragging.enable(); M.plan.method = 'hand'; savePlan(); };
  img.addEventListener('pointerup', end);
  img.addEventListener('pointercancel', end);
}

function rotateBy(d) { M.plan.rot = ((M.plan.rot + d + 540) % 360) - 180; M.plan.method = 'hand'; placePlan(); savePlan(); bar(); }
function scaleBy(f) { M.plan.s *= f; M.plan.method = 'hand'; placePlan(); savePlan(); bar(); }

async function loadPlanFile(file) {
  const t = A().toast;
  try {
    let blob, w, h, dpi = null, page = null, type;
    if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
      t('Reading PDF…');
      const pdfjs = await import(new URL('vendor/pdf.min.mjs', location.href).href);
      pdfjs.GlobalWorkerOptions.workerSrc = new URL('vendor/pdf.worker.min.mjs', location.href).href;
      const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
      page = doc.numPages > 1 ? await pickPage(doc.numPages) : 1;
      if (!page) return;
      const pg = await doc.getPage(page);
      const v1 = pg.getViewport({ scale: 1 });
      const scale = Math.min(4096 / Math.max(v1.width, v1.height), 300 / 72);
      const vp = pg.getViewport({ scale });
      const c = document.createElement('canvas');
      c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      await pg.render({ canvasContext: ctx, viewport: vp }).promise;
      blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
      w = c.width; h = c.height; dpi = 72 * scale; type = 'image/jpeg';
    } else {
      blob = await A().shrink(file, 4096);
      const bmp = await createImageBitmap(blob);
      w = bmp.width; h = bmp.height; type = blob.type || 'image/jpeg';
    }
    // First placement: centred in view, about 70% of the screen wide
    const size = M.map.getSize(), z = M.map.getZoom();
    const s = 0.7 * size.x * Math.pow(2, 20 - z) / w;
    const ctr = M.map.getCenter();
    M.plan = { id: M.job.id, name: file.name, blob, type, w, h, dpi, page, c: { lat: ctr.lat, lon: ctr.lng }, s, rot: 0, opacity: 0.6, visible: true, method: 'placed', updatedAt: Date.now() };
    await savePlan(true);
    addPlanImage();
    bar('Plan sheet added. Align it by 2 points for the best fit, or adjust it by hand.');
  } catch (e) { console.error(e); t('Could not read that file: ' + e.message, 5000); }
}

function pickPage(n) {
  return new Promise(res => {
    const m = A().modal(`<h2>Which page?</h2><p class="mute">This PDF has ${n} pages. Pick the sheet that covers this job.</p>
      <label for="pgIn">Page</label><input id="pgIn" type="number" inputmode="numeric" min="1" max="${n}" value="1">
      <div class="row" style="margin-top:12px"><button class="pri grow" id="pgOk">Use page</button><button id="pgNo">Cancel</button></div>`, m => {
      m.querySelector('#pgOk').onclick = () => { const v = Math.min(n, Math.max(1, parseInt(m.querySelector('#pgIn').value, 10) || 1)); m.remove(); res(v); };
      m.querySelector('#pgNo').onclick = () => { m.remove(); res(null); };
    });
  });
}

// ---------- 2-point alignment ----------
function startAlign() {
  if (M.plan.visible === false) M.plan.visible = true;
  M.mode = 'align'; M.picks = []; clearTmp();
  placePlan(); bar();
}
function clearTmp() { M.tmp.forEach(l => M.map.removeLayer(l)); M.tmp = []; }
function mark(latlng, label, color) {
  const m = L.circleMarker(latlng, { radius: 8, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1, interactive: false, pane: 'markerPane' })
    .bindTooltip(label, { permanent: true, direction: 'top', offset: [0, -8], className: 'lbl' }).addTo(M.map);
  M.tmp.push(m);
}
function alignPick(latlng, snapped) {
  const i = M.picks.length;
  if (i % 2 === 0) {
    const q = AB.latLngToPlan(M.plan, latlng.lat, latlng.lng);
    if (q.u < 0 || q.v < 0 || q.u > M.plan.w || q.v > M.plan.h) return A().toast('Tap on the plan sheet itself');
    M.picks.push(q);
    mark(latlng, (i ? 'B' : 'A') + ' on plan', '#7e57c2');
  } else {
    M.picks.push({ lat: latlng.lat, lon: latlng.lng });
    mark(latlng, (i > 1 ? 'B' : 'A') + (snapped ? ' (item)' : ''), '#1e88e5');
  }
  if (M.picks.length === 4) {
    const [a1, b1, a2, b2] = M.picks;
    const fit = AB.alignTwoPoints(M.plan, a1, a2, b1, b2);
    if (!fit) { A().toast('Points A and B are too close together. Try again.'); M.picks = []; clearTmp(); placePlan(); return bar(); }
    Object.assign(M.plan, fit, { method: '2-point', alignedAt: AB.localDate() });
    M.mode = 'view'; M.picks = [];
    setTimeout(clearTmp, 2500);
    savePlan(true); placePlan();
    const ft = M.plan.dpi ? ` Plan scale works out to 1 in = ${(fit.s * AB.ftPerWorldPx(fit.c.lat) * M.plan.dpi).toFixed(1)} ft.` : '';
    return bar('Aligned. Check a third item on the plan against its captured point.' + ft);
  }
  placePlan(); bar();
}

// ---------- Control bar ----------
function bar(note) {
  const el = document.getElementById('planBar');
  if (!el) return;
  const esc = A().esc, p = M.plan;
  if (!p) {
    el.innerHTML = `<b>Plan sheet</b><p class="mute" style="margin:4px 0 10px">Put the job's plan sheet under the points to check them against the design. Use a PDF page or an image.</p>
      <button class="dark" id="pAdd" style="width:100%">Add plan sheet</button>`;
    el.querySelector('#pAdd').onclick = () => document.getElementById('planIn').click();
    return;
  }
  if (M.mode === 'align') {
    el.innerHTML = `<b>Align by 2 points</b><p style="margin:6px 0 10px">${esc(STEPS[M.picks.length])}</p>
      <p class="mute" style="margin:0 0 10px">Zoom in before each tap for the best fit.</p>
      <button id="aCancel" style="width:100%">Cancel</button>`;
    el.querySelector('#aCancel').onclick = () => { M.mode = 'view'; M.picks = []; clearTmp(); placePlan(); bar(); };
    return;
  }
  const how = p.method === '2-point' ? `Aligned by 2 points on ${esc(p.alignedAt)}` : p.method === 'hand' ? 'Adjusted by hand' : 'Not aligned yet';
  const adj = M.mode === 'adjust';
  el.innerHTML = `
    <div class="row"><div class="grow"><b>Plan sheet</b> <span class="mute">${esc(p.name)}${p.page ? ` &middot; page ${p.page}` : ''}</span><div class="mute">${how}</div></div>
      <label class="row" style="margin:0;font-weight:400"><input type="checkbox" id="pVis" ${p.visible !== false ? 'checked' : ''} style="width:24px;height:24px"> Show</label></div>
    <label for="pOp">Opacity</label><input type="range" id="pOp" min="0.1" max="1" step="0.05" value="${p.opacity}" style="padding:0">
    ${note ? `<p style="margin:10px 0 0">${esc(note)}</p>` : ''}
    <div class="grid2" style="margin-top:12px"><button class="pri" id="pAlign">Align by 2 points</button><button id="pAdj" class="${adj ? 'dark' : ''}">${adj ? 'Done adjusting' : 'Adjust by hand'}</button></div>
    ${adj ? `
      <p class="mute" style="margin:10px 0 4px">Drag the plan to move it.</p>
      <label>Rotate &middot; ${p.rot.toFixed(1)}&deg;</label>
      <div class="btn4"><button data-rot="-5">&minus;5&deg;</button><button data-rot="-0.5">&minus;0.5&deg;</button><button data-rot="0.5">+0.5&deg;</button><button data-rot="5">+5&deg;</button></div>
      <label>Scale${p.dpi ? ` &middot; 1 in = ${(p.s * AB.ftPerWorldPx(p.c.lat) * p.dpi).toFixed(1)} ft` : ''}</label>
      <div class="btn4"><button data-sc="0.9">&minus;10%</button><button data-sc="0.99">&minus;1%</button><button data-sc="1.01">+1%</button><button data-sc="1.1">+10%</button></div>
      ${p.dpi ? `<label for="pFt">Set drawing scale: 1 in = ? ft</label><div class="grid2"><input id="pFt" type="number" inputmode="decimal" min="1" placeholder="e.g. 30"><button id="pFtGo">Apply</button></div>` : ''}
      <div class="grid2" style="margin-top:10px"><button id="pCenter">Move plan to screen center</button><button id="pZero">Reset rotation</button></div>` : ''}
    <div class="grid2" style="margin-top:12px"><button id="pRep">Replace plan</button><button class="del" id="pDel">Remove plan</button></div>`;

  el.querySelector('#pVis').onchange = e => { p.visible = e.target.checked; placePlan(); savePlan(); };
  el.querySelector('#pOp').oninput = e => { p.opacity = +e.target.value; p.visible = true; el.querySelector('#pVis').checked = true; placePlan(); savePlan(); };
  el.querySelector('#pAlign').onclick = startAlign;
  el.querySelector('#pAdj').onclick = () => { M.mode = adj ? 'view' : 'adjust'; if (!adj) p.visible = true; placePlan(); bar(); };
  el.querySelectorAll('[data-rot]').forEach(b => b.onclick = () => rotateBy(+b.dataset.rot));
  el.querySelectorAll('[data-sc]').forEach(b => b.onclick = () => scaleBy(+b.dataset.sc));
  const ftGo = el.querySelector('#pFtGo');
  if (ftGo) ftGo.onclick = () => {
    const ft = parseFloat(el.querySelector('#pFt').value);
    if (!(ft > 0)) return A().toast('Enter feet per inch, e.g. 30 for 1 in = 30 ft');
    p.s = ft / p.dpi / AB.ftPerWorldPx(p.c.lat); p.method = 'hand'; placePlan(); savePlan(); bar();
  };
  const ctr = el.querySelector('#pCenter');
  if (ctr) ctr.onclick = () => { const c = M.map.getCenter(); p.c = { lat: c.lat, lon: c.lng }; p.method = 'hand'; placePlan(); savePlan(); };
  const zero = el.querySelector('#pZero');
  if (zero) zero.onclick = () => rotateBy(-p.rot);
  el.querySelector('#pRep').onclick = () => document.getElementById('planIn').click();
  el.querySelector('#pDel').onclick = async () => {
    if (!confirm('Remove the plan sheet from this job? Captured items are not affected.')) return;
    await A().DB.del('plans', M.job.id);
    M.map.getPane('plan').innerHTML = ''; M.plan = null; M.img = null; M.mode = 'view'; bar();
  };
}

window.ABMap = { render, _M: M };
}
