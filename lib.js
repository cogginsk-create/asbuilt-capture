/* As-Built Capture — core library (no DOM). Works in browser and Node for tests. */
(function (root) {
  'use strict';

  // ---------- Accuracy tiers (feet) ----------
  const TIERS = {
    survey:  { label: 'Survey grade',  maxFt: 0.1, equip: 'RTK GNSS receiver' },
    mapping: { label: 'Mapping grade', maxFt: 2,   equip: 'Sub-meter GNSS receiver' },
    phone:   { label: 'Phone grade',   maxFt: 25,  equip: 'Phone GPS' }
  };

  // ---------- Item catalog ----------
  // code, name, geometry (P point / L line), tier, buried (needs depth + pre-backfill photo), minDepthIn
  const CATALOG = [
    ['Irrigation', [
      ['CTL', 'Controller', 'P', 'mapping', false],
      ['BFP', 'Backflow preventer', 'P', 'mapping', true],
      ['MV',  'Master valve', 'P', 'mapping', true, 12],
      ['FS',  'Flow sensor', 'P', 'mapping', true, 12],
      ['VLV', 'Zone valve', 'P', 'mapping', true, 12],
      ['QC',  'Quick coupler', 'P', 'mapping', true, 12],
      ['ISO', 'Isolation valve', 'P', 'mapping', true, 12],
      ['SPL', 'Wire splice', 'P', 'mapping', true, 12],
      ['SLV', 'Sleeve under hardscape', 'L', 'mapping', true, 12],
      ['ML',  'Mainline', 'L', 'mapping', true, 18],
      ['LAT', 'Lateral line', 'L', 'mapping', true, 12]
    ]],
    ['Site utilities and drainage', [
      ['WTAP', 'Water tap', 'P', 'survey', true],
      ['STAP', 'Sewer tap', 'P', 'survey', true],
      ['CO',   'Cleanout', 'P', 'mapping', true],
      ['DI',   'Drain inlet', 'P', 'mapping', false],
      ['POP',  'Pop-up emitter', 'P', 'mapping', false],
      ['FD',   'French drain', 'L', 'mapping', true],
      ['PIPE', 'Pipe run', 'L', 'mapping', true],
      ['XING', 'Utility crossing', 'P', 'mapping', true]
    ]],
    ['Electrical and lighting', [
      ['XFMR', 'Transformer', 'P', 'mapping', false],
      ['JB',   'Junction box', 'P', 'mapping', true],
      ['CND',  'Conduit run', 'L', 'mapping', true, 18],
      ['LT',   'Light fixture', 'P', 'mapping', false],
      ['MTR',  'Meter', 'P', 'mapping', false],
      ['DISC', 'Disconnect', 'P', 'mapping', false]
    ]],
    ['Solar', [
      ['ARR',  'Array', 'P', 'mapping', false],
      ['INV',  'Inverter', 'P', 'mapping', false],
      ['CMB',  'Combiner box', 'P', 'mapping', false],
      ['TR',   'Trench route', 'L', 'mapping', true, 18],
      ['GND',  'Grounding electrode', 'P', 'mapping', true],
      ['POI',  'Interconnection point', 'P', 'survey', false]
    ]],
    ['Broadband and low voltage', [
      ['HH',   'Handhole', 'P', 'mapping', true],
      ['PED',  'Pedestal', 'P', 'mapping', false],
      ['SP',   'Splice point', 'P', 'mapping', true],
      ['DROP', 'Drop route', 'L', 'mapping', true],
      ['BE',   'Building entry', 'P', 'mapping', false]
    ]],
    ['Structural and panel work', [
      ['PNL',  'Panel as placed', 'P', 'mapping', false],
      ['CHS',  'Embedded sleeve or chase', 'P', 'mapping', true],
      ['ANC',  'Anchor', 'P', 'mapping', true],
      ['PEN',  'Penetration', 'P', 'mapping', true]
    ]],
    ['Plantings and site features', [
      ['TREE', 'Specimen tree', 'P', 'phone', false],
      ['PLT',  'Warranty planting', 'P', 'phone', false],
      ['WALL', 'Retaining wall', 'L', 'phone', false],
      ['EDGE', 'Hardscape edge', 'L', 'phone', false]
    ]],
    ['Pre-existing conditions', [
      ['EXC',  'Existing condition', 'P', 'phone', false],
      ['EXU',  'Existing utility found', 'P', 'mapping', true]
    ]]
  ];
  const TYPES = {};
  for (const [cat, items] of CATALOG) {
    for (const [code, name, geom, tier, buried, minDepthIn] of items) {
      TYPES[code] = { code, name, cat, geom, tier, buried, minDepthIn: minDepthIn || null };
    }
  }

  const STATUSES = ['Installed', 'Relocated', 'Added (not on plan)', 'Deleted from plan', 'Existing'];
  const PHOTO_KINDS = ['Context', 'Close-up', 'Depth', 'Covered', 'Other'];

  // ---------- Texas State Plane (NAD83, Lambert Conformal Conic, US survey feet) ----------
  const ZONES = {
    '4202': { name: 'Texas North Central', epsg: 2276, lat1: 32 + 8/60, lat2: 33 + 58/60, lat0: 31 + 40/60, lon0: -98.5,       fe: 600000, fn: 2000000 },
    '4203': { name: 'Texas Central',       epsg: 2277, lat1: 30 + 7/60, lat2: 31 + 53/60, lat0: 29 + 40/60, lon0: -100 - 20/60, fe: 700000, fn: 3000000 },
    '4204': { name: 'Texas South Central', epsg: 2278, lat1: 28 + 23/60, lat2: 30 + 17/60, lat0: 27 + 50/60, lon0: -99,       fe: 600000, fn: 4000000 }
  };
  const US_FT = 3937 / 1200; // metres -> US survey feet
  const A = 6378137, F = 1 / 298.257222101, E = Math.sqrt(2 * F - F * F); // GRS80

  function lccSetup(z) {
    if (z._k) return z._k;
    const r = Math.PI / 180;
    const m = p => Math.cos(p) / Math.sqrt(1 - E * E * Math.sin(p) ** 2);
    const t = p => Math.tan(Math.PI / 4 - p / 2) / ((1 - E * Math.sin(p)) / (1 + E * Math.sin(p))) ** (E / 2);
    const p1 = z.lat1 * r, p2 = z.lat2 * r, p0 = z.lat0 * r;
    const n = (Math.log(m(p1)) - Math.log(m(p2))) / (Math.log(t(p1)) - Math.log(t(p2)));
    const Fc = m(p1) / (n * t(p1) ** n);
    const rho0 = A * Fc * t(p0) ** n;
    z._k = { n, Fc, rho0, t, r };
    return z._k;
  }

  // lat/lon in degrees, treated as NAD83 -> { e, n } US survey feet.
  // RTK network fixes arrive in NAD83(2011); phone/SBAS WGS84 fixes sit ~1-2 m off in Texas (see README).
  function toStatePlane(lat, lon, zoneId) {
    const z = ZONES[zoneId];
    if (!z) return null;
    const { n, Fc, rho0, t, r } = lccSetup(z);
    const rho = A * Fc * t(lat * r) ** n;
    const th = n * (lon - z.lon0) * r;
    const x = z.fe + rho * Math.sin(th);
    const y = z.fn + rho0 - rho * Math.cos(th);
    return { e: x * US_FT, n: y * US_FT };
  }

  // Suggest a zone from latitude (zones follow county lines; this is a first guess the user can change)
  function suggestZone(lat) {
    if (lat >= 31.75) return '4202';
    if (lat >= 29.85) return '4203';
    return '4204';
  }

  // ---------- GPS helpers ----------
  const M_TO_FT = 3.280833333;
  // Weighted average of samples (weights 1/acc^2). Samples: {lat, lon, acc (m), alt, time}
  function averageFix(samples) {
    const good = samples.filter(s => isFinite(s.lat) && isFinite(s.lon) && s.acc > 0);
    if (!good.length) return null;
    const best = Math.min(...good.map(s => s.acc));
    const use = good.filter(s => s.acc <= best * 2);
    let w = 0, la = 0, lo = 0;
    for (const s of use) { const k = 1 / (s.acc * s.acc); w += k; la += s.lat * k; lo += s.lon * k; }
    const acc = 1 / Math.sqrt(w); // combined estimate, floored at the best single reading / 2
    return {
      lat: la / w, lon: lo / w,
      acc: Math.max(acc, best / 2),
      n: use.length,
      time: use[use.length - 1].time
    };
  }

  function accFt(accM) { return accM * M_TO_FT; }

  // Ground distance in metres between two {lat, lon} (equirectangular; fine at job-site scale)
  function distM(a, b) {
    const r = Math.PI / 180, R = 6371008.8;
    const x = (b.lon - a.lon) * r * Math.cos((a.lat + b.lat) / 2 * r), y = (b.lat - a.lat) * r;
    return Math.sqrt(x * x + y * y) * R;
  }

  function fixType(accM) {
    const ft = accFt(accM);
    if (ft <= TIERS.survey.maxFt) return 'RTK / survey';
    if (ft <= TIERS.mapping.maxFt) return 'Sub-meter';
    return 'Phone';
  }

  // ---------- Plan sheet overlay (similarity transform in Web Mercator pixels at zoom 20) ----------
  // A plan = { w, h (image px), c: {lat, lon} (image centre), s (world px per image px), rot (deg, clockwise) }
  const Z = 20, WORLD = 256 * Math.pow(2, Z), R_EARTH = 6378137;
  function merc(lat, lon) {
    const s = Math.sin(lat * Math.PI / 180);
    return { x: (lon + 180) / 360 * WORLD, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * WORLD };
  }
  function unmerc(x, y) {
    const n = Math.PI - 2 * Math.PI * y / WORLD;
    return { lat: 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))), lon: x / WORLD * 360 - 180 };
  }
  // feet on the ground per zoom-20 world pixel at a latitude
  function ftPerWorldPx(lat) { return 2 * Math.PI * R_EARTH * Math.cos(lat * Math.PI / 180) / WORLD * M_TO_FT; }

  function planToLatLng(p, u, v) {
    const c = merc(p.c.lat, p.c.lon), t = p.rot * Math.PI / 180;
    const du = (u - p.w / 2) * p.s, dv = (v - p.h / 2) * p.s;
    return unmerc(c.x + du * Math.cos(t) - dv * Math.sin(t), c.y + du * Math.sin(t) + dv * Math.cos(t));
  }
  function latLngToPlan(p, lat, lon) {
    const c = merc(p.c.lat, p.c.lon), w = merc(lat, lon), t = -p.rot * Math.PI / 180;
    const dx = w.x - c.x, dy = w.y - c.y;
    return { u: (dx * Math.cos(t) - dy * Math.sin(t)) / p.s + p.w / 2, v: (dx * Math.sin(t) + dy * Math.cos(t)) / p.s + p.h / 2 };
  }
  // Fit from two pairs: image points a1, a2 ({u, v}) matched to ground points b1, b2 ({lat, lon})
  function alignTwoPoints(p, a1, a2, b1, b2) {
    const B1 = merc(b1.lat, b1.lon), B2 = merc(b2.lat, b2.lon);
    const da = Math.hypot(a2.u - a1.u, a2.v - a1.v), db = Math.hypot(B2.x - B1.x, B2.y - B1.y);
    if (da < 1 || db < 1e-6) return null;
    const s = db / da;
    const t = Math.atan2(B2.y - B1.y, B2.x - B1.x) - Math.atan2(a2.v - a1.v, a2.u - a1.u);
    const du = (a1.u - p.w / 2) * s, dv = (a1.v - p.h / 2) * s;
    const c = unmerc(B1.x - (du * Math.cos(t) - dv * Math.sin(t)), B1.y - (du * Math.sin(t) + dv * Math.cos(t)));
    let rot = t * 180 / Math.PI; rot = ((rot + 540) % 360) - 180;
    return { c, s, rot };
  }
  // Corners for KML gx:LatLonQuad: lower-left, lower-right, upper-right, upper-left
  function planCorners(p) {
    return [[0, p.h], [p.w, p.h], [p.w, 0], [0, 0]].map(([u, v]) => planToLatLng(p, u, v));
  }

  // ---------- Record helpers ----------
  function pad(n, w) { return String(n).padStart(w, '0'); }
  function makeRecordId(jobNumber, code, seq) {
    return `${String(jobNumber).replace(/[^A-Za-z0-9-]/g, '')}-${code}-${pad(seq, 3)}`;
  }
  function localDate(d) {
    d = d || new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1, 2)}-${pad(d.getDate(), 2)}`;
  }
  function localStamp(ms) {
    const d = new Date(ms);
    return `${localDate(d)} ${pad(d.getHours(), 2)}:${pad(d.getMinutes(), 2)}`;
  }
  function safeName(s) { return String(s || '').replace(/[^A-Za-z0-9 ._-]/g, '').trim().replace(/\s+/g, ' '); }
  function packageBase(job) {
    return `${safeName(job.number)}_${safeName(job.name).replace(/ /g, '-')}_AsBuilt_${localDate()}`;
  }

  // QA checks for one record. photos = array of photo metadata {kind}
  function qaRecord(rec, photos) {
    const t = TYPES[rec.type] || {};
    const issues = [];
    const deleted = rec.status === 'Deleted from plan';
    if (!rec.tag && !deleted) issues.push('No plan tag');
    if (!deleted) {
      if (!rec.points || !rec.points.length) issues.push('No location');
      if (t.geom === 'L' && rec.points && rec.points.length < 2) issues.push('Line needs at least start and end');
      const kinds = photos.map(p => p.kind);
      if (photos.length < (t.buried ? 3 : 2)) issues.push(`Needs ${t.buried ? 3 : 2}+ photos (has ${photos.length})`);
      if (!kinds.includes('Context')) issues.push('No context photo');
      if (!kinds.includes('Close-up')) issues.push('No close-up photo');
      if (t.buried && !kinds.includes('Depth')) issues.push('No pre-backfill depth photo');
      if (t.buried && !(rec.depthIn > 0)) issues.push('No depth');
      if (t.buried && t.minDepthIn && rec.depthIn > 0 && rec.depthIn < t.minDepthIn) issues.push(`Depth ${rec.depthIn} in is under ${t.minDepthIn} in spec`);
      const tier = TIERS[rec.tier || t.tier];
      const worst = (rec.points || []).reduce((m, p) => Math.max(m, accFt(p.acc)), 0);
      const tiesOk = (rec.ties || []).filter(x => x && x.trim()).length >= 2;
      if (tier && worst > tier.maxFt && !tiesOk) issues.push(`Fix ${worst.toFixed(1)} ft exceeds ${tier.label} (${tier.maxFt} ft) without 2 ties`);
      if (!tiesOk && t.buried) issues.push('Needs 2 tie measurements');
    }
    if ((rec.status === 'Relocated' || rec.status === 'Added (not on plan)' || deleted) && !(rec.notes && rec.notes.trim())) {
      issues.push('Change from plan needs a reason in notes');
    }
    return issues;
  }

  // ---------- Exports ----------
  function csvCell(v) {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  // One row per vertex so line records keep their geometry
  function toCSV(job, records, photosByRecord) {
    const head = ['Record ID', 'Job number', 'Job name', 'Item type', 'Category', 'Geometry', 'Vertex', 'Tag', 'Size/model', 'Status',
      'Latitude', 'Longitude', 'Accuracy (ft)', 'Fix type', `Easting (US ft, ${job.zone})`, `Northing (US ft, ${job.zone})`,
      'Depth to top (in)', 'Tie 1', 'Tie 2', 'Tie 3', 'Photos', 'Captured by', 'Captured', 'Notes', 'QA issues'];
    const rows = [head];
    for (const r of records) {
      const t = TYPES[r.type] || {};
      const ph = photosByRecord[r.id] || [];
      const qa = qaRecord(r, ph).join('; ');
      const pts = r.points && r.points.length ? r.points : [null];
      pts.forEach((p, i) => {
        const sp = p ? toStatePlane(p.lat, p.lon, job.zone) : null;
        rows.push([r.recordId, job.number, job.name, t.name, t.cat, t.geom === 'L' ? 'Line' : 'Point', p ? i + 1 : '', r.tag, r.size, r.status,
          p ? p.lat.toFixed(8) : '', p ? p.lon.toFixed(8) : '', p ? accFt(p.acc).toFixed(2) : '', p ? fixType(p.acc) : '',
          sp ? sp.e.toFixed(2) : '', sp ? sp.n.toFixed(2) : '',
          r.depthIn || '', (r.ties || [])[0], (r.ties || [])[1], (r.ties || [])[2], ph.length, r.capturedBy, localStamp(r.createdAt), r.notes, qa]);
      });
    }
    return rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  function toGeoJSON(job, records, photosByRecord) {
    return JSON.stringify({
      type: 'FeatureCollection',
      name: `${job.number} ${job.name} as-built`,
      features: records.filter(r => r.points && r.points.length).map(r => {
        const t = TYPES[r.type] || {};
        const coords = r.points.map(p => [+p.lon.toFixed(8), +p.lat.toFixed(8)]);
        const geometry = t.geom === 'L' && coords.length > 1
          ? { type: 'LineString', coordinates: coords }
          : { type: 'Point', coordinates: coords[0] };
        return {
          type: 'Feature', geometry,
          properties: {
            record_id: r.recordId, job: job.number, item_type: t.name, code: r.type, tag: r.tag || '', size: r.size || '',
            status: r.status, depth_in: r.depthIn || null, ties: (r.ties || []).filter(Boolean),
            accuracy_ft: +Math.max(...r.points.map(p => accFt(p.acc))).toFixed(2),
            photos: (photosByRecord[r.id] || []).map((p, i) => `${r.recordId}_${pad(i + 1, 2)}.jpg`),
            captured_by: r.capturedBy || '', captured: new Date(r.createdAt).toISOString(), notes: r.notes || ''
          }
        };
      })
    }, null, 1);
  }

  function xml(s) {
    return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
  }

  // KML; photo files referenced as files/<name> inside the KMZ
  function toKML(job, records, photosByRecord) {
    const cats = {};
    for (const r of records) {
      if (!r.points || !r.points.length) continue;
      const t = TYPES[r.type] || { cat: 'Other' };
      (cats[t.cat] = cats[t.cat] || []).push(r);
    }
    const marks = Object.entries(cats).map(([cat, recs]) => {
      const pms = recs.map(r => {
        const t = TYPES[r.type] || {};
        const coords = r.points.map(p => `${p.lon.toFixed(8)},${p.lat.toFixed(8)},0`).join(' ');
        const geom = t.geom === 'L' && r.points.length > 1
          ? `<LineString><tessellate>1</tessellate><coordinates>${coords}</coordinates></LineString>`
          : `<Point><coordinates>${coords.split(' ')[0]}</coordinates></Point>`;
        const imgs = (photosByRecord[r.id] || []).map((p, i) =>
          `<p>${xml(p.kind)}<br/><img src="files/${xml(r.recordId)}_${pad(i + 1, 2)}.jpg" width="320"/></p>`).join('');
        const desc = `<b>${xml(t.name)}</b> ${xml(r.tag)}<br/>Status: ${xml(r.status)}<br/>` +
          (r.depthIn ? `Depth to top: ${xml(r.depthIn)} in<br/>` : '') +
          (r.size ? `Size/model: ${xml(r.size)}<br/>` : '') +
          ((r.ties || []).filter(Boolean).map(x => `Tie: ${xml(x)}<br/>`).join('')) +
          (r.notes ? `Notes: ${xml(r.notes)}<br/>` : '') +
          `Captured ${xml(localStamp(r.createdAt))} by ${xml(r.capturedBy)}${imgs}`;
        return `<Placemark><name>${xml(r.tag || r.recordId)}</name><styleUrl>#${t.geom === 'L' ? 'line' : 'pt'}</styleUrl>` +
          `<description><![CDATA[${desc}]]></description>${geom}</Placemark>`;
      }).join('\n');
      return `<Folder><name>${xml(cat)}</name>\n${pms}\n</Folder>`;
    }).join('\n');
    return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document>` +
      `<name>${xml(job.number)} ${xml(job.name)} as-built</name>` +
      `<Style id="pt"><IconStyle><color>ff0050ff</color><scale>0.9</scale><Icon><href>http://maps.google.com/mapfiles/kml/shapes/placemark_circle.png</href></Icon></IconStyle></Style>` +
      `<Style id="line"><LineStyle><color>ff0050ff</color><width>3</width></LineStyle></Style>\n${marks}\n</Document></kml>\n`;
  }

  // ---------- Minimal ZIP writer (stored, no compression) ----------
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(u8) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  const enc = s => new TextEncoder().encode(s);

  // files: [{ name, data: Uint8Array|string }] -> Uint8Array
  function zip(files) {
    const parts = [], central = [];
    let offset = 0;
    const now = new Date();
    const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    for (const f of files) {
      const name = enc(f.name);
      const data = typeof f.data === 'string' ? enc(f.data) : f.data;
      const crc = crc32(data);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
      lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true); lh.setUint32(14, crc, true);
      lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
      parts.push(new Uint8Array(lh.buffer), name, data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
      ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true); ch.setUint32(16, crc, true);
      ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true);
      ch.setUint16(30, 0, true); ch.setUint16(32, 0, true); ch.setUint16(34, 0, true); ch.setUint16(36, 0, true); ch.setUint32(38, 0, true);
      ch.setUint32(42, offset, true);
      central.push(new Uint8Array(ch.buffer), name);
      offset += 30 + name.length + data.length;
    }
    const cdSize = central.reduce((s, p) => s + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    const all = [...parts, ...central, new Uint8Array(end.buffer)];
    const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
    let o = 0; for (const p of all) { out.set(p, o); o += p.length; }
    return out;
  }

  const AB = {
    TIERS, CATALOG, TYPES, STATUSES, PHOTO_KINDS, ZONES,
    toStatePlane, suggestZone, averageFix, accFt, distM, fixType,
    merc, unmerc, ftPerWorldPx, planToLatLng, latLngToPlan, alignTwoPoints, planCorners,
    makeRecordId, localDate, localStamp, safeName, packageBase, qaRecord,
    toCSV, toGeoJSON, toKML, zip, crc32, xml, pad
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = AB;
  root.AB = AB;
})(typeof globalThis !== 'undefined' ? globalThis : this);
