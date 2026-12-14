# As-Built Capture — v1

Phone web app for capturing installed items to the GDI As-Built Standard: GPS location, photos, depth, tie measurements and status, with QA review, PM sign-off and as-built exports.

## What it does

- **Jobs**: job number, name, client and Texas State Plane zone (North Central for DFW, Central for Austin, South Central for San Antonio).
- **Items**: 49 item types in 8 categories from the standard. Each has a geometry (point or line), a default accuracy tier, and whether it is buried. Record IDs are assigned automatically, for example `1234-VLV-007`.
- **Location**: live accuracy readout against the tier target. Readings from the last 12 seconds near the crew's position are averaged. Lines take a vertex at the start, at every bend, tee or depth change, every 50 ft, and at the end. Coordinates from a separate GNSS app can be typed in by hand.
- **Photos**: context, close-up, depth (pre-backfill) and covered shots, each stamped with time and GPS. Originals are kept unedited.
- **QA**: per-record checks for tag, location, line vertices, required photos, depth against spec (mainline and conduit 18 in, laterals and valves 12 in), tier accuracy or 2 ties, and a reason for any change from plan. Office checklist, then PM sign-off, which stays locked until every record passes.
- **Map**: every located item on a choice of base map (satellite, street or blank grid), with a "my location" button. Map tiles already viewed are cached for use with no signal.
- **Plan sheet overlay**: add the job's plan as a PDF page or image and lay it under the points.
  - *Align by 2 points*: tap a spot on the plan, then where it really is (tap a captured item to snap to it, or a spot on the satellite image), and repeat for a second spot. Rotation, scale and position are solved exactly from the two pairs.
  - *Adjust by hand*: drag to move; rotate in 5° and 0.5° steps; scale in 10% and 1% steps. For PDFs, type the drawing scale (1 in = 30 ft) to size the sheet exactly.
  - Opacity slider and show/hide. The alignment is saved per job, travels in the export package and imports on another phone. The KMZ carries the plan as an aligned image overlay in Google Earth.
- **Exports**: named `JobNumber_JobName_AsBuilt_YYYY-MM-DD`.
  - Package zip: CSV (WGS84 and State Plane US ft, one row per vertex), GeoJSON, KMZ with photos in each placemark, printable photo log HTML, original photos named `RecordID_01.jpg`, and `backup.json`.
  - Single CSV, GeoJSON and KMZ files, and a photo log to print or save as PDF.
- **Import**: a package from another phone loads in, merging by record. For now, this is how data moves between phones and the office.
- **Offline**: works with no signal once loaded. Data is stored on the phone.

## Hosting

The app is plain static files with no build step and no server code. Put the folder on any **HTTPS** host. Phones only allow GPS on HTTPS.

- **AWS**: an S3 bucket behind CloudFront.
- **Quick test**: GitHub Pages, Netlify or Cloudflare Pages. Upload the folder and open the URL.

Bump `VERSION` in `sw.js` with each release so phones pick up the update.

## Installing on a phone

1. Open the URL in Safari (iPhone) or Chrome (Android).
2. Choose **Add to Home Screen**.
3. Open it from the icon, allow location, and enter the crew lead name.

## Accuracy

On its own, a phone's GPS gets about 10–25 ft, which only meets phone grade. For mapping grade (under 2 ft), pair a sub-meter Bluetooth GNSS receiver:

- **iPhone**: most receivers (Bad Elf, EOS Arrow, Trimble) feed Location Services directly, and the app reads them with no setup.
- **Android**: the receiver's app must be set as the mock location provider in Developer options.

The QA checks enforce whichever tier each item needs.

## Known limits in v1

- No central server yet. Records live on each phone until exported, so export a package daily as a backup. Next phase: sync to a shared backend so the office sees records as they are captured, with no package handoff.
- Base map tiles come from Esri World Imagery and OpenStreetMap's public servers. Both are fine for testing. For production use across crews, switch to a licensed tile key (Esri, Mapbox or MapTiler); the URLs are at the top of `map.js`.
- Plan sheets are added one per job. Multi-sheet jobs need a sheet picker, which is planned for a later version, as is pulling sheets straight from the takeoff tool.
- Datum: State Plane values are converted from the fix as reported, which is treated as NAD83.
  - **RTK network fixes** (such as TxDOT's RTN) already arrive in NAD83(2011), so they convert correctly.
  - **Phone and SBAS sub-meter fixes** are WGS84/ITRF, which sits roughly 1–2 m (3–6 ft) from NAD83 in Texas. Their State Plane values are reliable relative to each other but can shift as a group.
  - Tie measurements are the backstop. A WGS84→NAD83(2011) transformation is a candidate for v2.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Layout and styles |
| `app.js` | Screens, GPS, photos, storage, exports, import |
| `lib.js` | Item catalog, tiers, QA rules, State Plane conversion, plan-overlay math, CSV, GeoJSON, KML and zip |
| `map.js` | Map tab: base maps, plan sheet overlay, 2-point alignment and hand adjustment |
| `vendor/` | Leaflet 1.9.4 (maps) and pdf.js 4.10 (PDF plan sheets), both open source; licenses included |
| `sw.js` | Offline cache |
| `manifest.webmanifest`, `icons/` | Home-screen install |

State Plane conversion matches PROJ (EPSG 2276, 2277, 2278) to within 0.001 ft.
