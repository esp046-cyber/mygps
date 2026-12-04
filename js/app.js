/* ==========================================================================
   My GPS Offline 2026 — Core Application Engine
   100% Client-Side Offline GNSS, Tactical Radar, Waypoints, Tracks & GPX 1.1
   ========================================================================== */
(() => {
  'use strict';

  const STORAGE_KEYS = {
    WAYPOINTS: 'mygps_2026_waypoints_v1',
    TRACKS: 'mygps_2026_tracks_v1',
    SETTINGS: 'mygps_2026_settings_v1',
    LAST_FIX: 'mygps_2026_last_fix_v1'
  };

  const DEFAULT_SETTINGS = {
    theme: 'system',
    units: 'metric',
    coordFmt: 'dd',
    accuracyFilter: true,
    wakeLock: false,
    radarRange: 200
  };

  const state = {
    watchId: null,
    isTrackingGps: false,
    currentFix: null,
    compassHeading: null,
    waypoints: [],
    tracks: [],
    activeTargetId: null,
    settings: { ...DEFAULT_SETTINGS },
    breadcrumbs: [],
    recorder: {
      active: false,
      paused: false,
      startedAt: null,
      pausedMs: 0,
      pauseStartedAt: null,
      points: [],
      distanceM: 0,
      maxSpeedMs: 0,
      timerId: null
    },
    deferredInstallPrompt: null,
    swRegistration: null,
    wakeLockSentinel: null
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  // ---------- Storage Helpers ----------
  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      showToast('Local storage full — consider exporting and clearing old tracks.');
    }
  }

  // ---------- Geodesy & Offline Coordinate Math (WGS84) ----------
  const DEG2RAD = Math.PI / 180;
  const RAD2DEG = 180 / Math.PI;
  const EARTH_R = 6371000; // meters

  function haversineDistance(lat1, lon1, lat2, lon2) {
    const dLat = (lat2 - lat1) * DEG2RAD;
    const dLon = (lon2 - lon1) * DEG2RAD;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * DEG2RAD) * Math.cos(lat2 * DEG2RAD) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * EARTH_R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function initialBearing(lat1, lon1, lat2, lon2) {
    const p1 = lat1 * DEG2RAD;
    const p2 = lat2 * DEG2RAD;
    const dLon = (lon2 - lon1) * DEG2RAD;
    const y = Math.sin(dLon) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dLon);
    return (Math.atan2(y, x) * RAD2DEG + 360) % 360;
  }

  function toCardinal(deg) {
    if (deg == null || Number.isNaN(deg)) return '—';
    const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
    return dirs[Math.round(((deg % 360) / 22.5)) % 16];
  }

  function toDMS(deg, isLat) {
    const dir = isLat ? (deg >= 0 ? 'N' : 'S') : (deg >= 0 ? 'E' : 'W');
    const abs = Math.abs(deg);
    const d = Math.floor(abs);
    const mFloat = (abs - d) * 60;
    const m = Math.floor(mFloat);
    const s = ((mFloat - m) * 60).toFixed(2);
    return `${d}° ${String(m).padStart(2, '0')}' ${String(s).padStart(5, '0')}" ${dir}`;
  }

  function toUTM(lat, lon) {
    if (lat < -80 || lat > 84) {
      return { zone: 'POLAR', easting: 'Out of UTM bounds', northing: 'Use DD/DMS' };
    }
    const a = 6378137.0;
    const f = 1 / 298.257223563;
    const k0 = 0.9996;
    const e2 = f * (2 - f);
    const ep2 = e2 / (1 - e2);

    const zoneNum = Math.floor((lon + 180) / 6) + 1;
    const bands = 'CDEFGHJKLMNPQRSTUVWX';
    const bandIdx = Math.min(bands.length - 1, Math.max(0, Math.floor((lat + 80) / 8)));
    const zoneLetter = bands[bandIdx];

    const lon0 = ((zoneNum - 1) * 6 - 180 + 3) * DEG2RAD;
    const phi = lat * DEG2RAD;
    const lam = lon * DEG2RAD;

    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    const tanP = Math.tan(phi);

    const N = a / Math.sqrt(1 - e2 * sinP * sinP);
    const T = tanP * tanP;
    const C = ep2 * cosP * cosP;
    const A = cosP * (lam - lon0);

    const M = a * (
      (1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 * e2 * e2 / 256) * phi -
      (3 * e2 / 8 + 3 * e2 * e2 / 32 + 45 * e2 * e2 * e2 / 1024) * Math.sin(2 * phi) +
      (15 * e2 * e2 / 256 + 45 * e2 * e2 * e2 / 1024) * Math.sin(4 * phi) -
      (35 * e2 * e2 * e2 / 3072) * Math.sin(6 * phi)
    );

    const easting = k0 * N * (
      A + (1 - T + C) * Math.pow(A, 3) / 6 +
      (5 - 18 * T + T * T + 72 * C - 58 * ep2) * Math.pow(A, 5) / 120
    ) + 500000.0;

    let northing = k0 * (
      M + N * tanP * (
        A * A / 2 +
        (5 - T + 9 * C + 4 * C * C) * Math.pow(A, 4) / 24 +
        (61 - 58 * T + T * T + 600 * C - 330 * ep2) * Math.pow(A, 6) / 720
      )
    );
    if (lat < 0) northing += 10000000.0;

    return {
      zone: `${zoneNum}${zoneLetter}`,
      easting: `${Math.round(easting)} m E`,
      northing: `${Math.round(northing)} m N`
    };
  }

  // ---------- Unit Formatting ----------
  function formatDistance(meters) {
    if (meters == null || Number.isNaN(meters)) return '—';
    const u = state.settings.units;
    if (u === 'imperial') {
      const feet = meters * 3.28084;
      if (feet < 1000) return `${Math.round(feet)} ft`;
      return `${(meters / 1609.344).toFixed(2)} mi`;
    }
    if (u === 'nautical') {
      if (meters < 1000) return `${Math.round(meters)} m`;
      return `${(meters / 1852).toFixed(2)} NM`;
    }
    if (meters < 1000) return `${Math.round(meters)} m`;
    return `${(meters / 1000).toFixed(2)} km`;
  }

  function formatAltitude(meters) {
    if (meters == null || Number.isNaN(meters)) return '—';
    if (state.settings.units === 'imperial') {
      return `${Math.round(meters * 3.28084)} ft`;
    }
    return `${meters.toFixed(1)} m`;
  }

  function formatSpeed(ms) {
    if (ms == null || Number.isNaN(ms) || ms < 0) return '0.0 ' + speedUnitLabel();
    const u = state.settings.units;
    if (u === 'imperial') return `${(ms * 2.23694).toFixed(1)} mph`;
    if (u === 'nautical') return `${(ms * 1.94384).toFixed(1)} kn`;
    return `${(ms * 3.6).toFixed(1)} km/h`;
  }

  function speedUnitLabel() {
    if (state.settings.units === 'imperial') return 'mph';
    if (state.settings.units === 'nautical') return 'kn';
    return 'km/h';
  }

  function formatDuration(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const h = String(Math.floor(totalSec / 3600)).padStart(2, '0');
    const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
    const s = String(totalSec % 60).padStart(2, '0');
    return `${h}:${m}:${s}`;
  }

  function escapeXml(str) {
    return String(str || '').replace(/[<>&'"]/g, (ch) => (
      { '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[ch]
    ));
  }

  function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (ch) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
  }

  // ---------- Toast Notification ----------
  function showToast(message) {
    const box = $('#toast-container');
    if (!box) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    box.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3000);
  }

  // ---------- Hardware GPS Engine (100% Offline Capable) ----------
  function startGps() {
    if (!('geolocation' in navigator)) {
      showGpsError(
        'Geolocation Not Supported',
        'This browser does not expose GPS hardware. Open My GPS in Safari on iOS or Chrome on Android.'
      );
      return;
    }

    hideGpsError();
    if (state.watchId !== null) {
      navigator.geolocation.clearWatch(state.watchId);
    }

    state.isTrackingGps = true;
    $('#btn-toggle-gps-text').textContent = 'Pause GPS';
    setQualityBadge('searching', 'Acquiring Satellites…');

    state.watchId = navigator.geolocation.watchPosition(
      onGpsSuccess,
      onGpsError,
      {
        enableHighAccuracy: true,
        maximumAge: 0,
        timeout: 20000
      }
    );
  }

  function stopGps() {
    if (state.watchId !== null) {
      navigator.geolocation.clearWatch(state.watchId);
      state.watchId = null;
    }
    state.isTrackingGps = false;
    $('#btn-toggle-gps-text').textContent = 'Resume GPS';
    setQualityBadge('paused', 'GPS Paused');
  }

  function onGpsSuccess(pos) {
    hideGpsError();
    const c = pos.coords;
    const fix = {
      lat: c.latitude,
      lon: c.longitude,
      accuracy: c.accuracy,
      altitude: c.altitude,
      altitudeAccuracy: c.altitudeAccuracy,
      speed: c.speed,
      heading: c.heading,
      timestamp: pos.timestamp || Date.now()
    };

    state.currentFix = fix;
    saveJSON(STORAGE_KEYS.LAST_FIX, fix);

    // Append to short live breadcrumb ring buffer
    const lastCrumb = state.breadcrumbs[state.breadcrumbs.length - 1];
    if (!lastCrumb || haversineDistance(lastCrumb.lat, lastCrumb.lon, fix.lat, fix.lon) >= 3) {
      state.breadcrumbs.push({ lat: fix.lat, lon: fix.lon });
      if (state.breadcrumbs.length > 250) state.breadcrumbs.shift();
    }

    // Feed active track recorder
    if (state.recorder.active && !state.recorder.paused) {
      handleRecorderPoint(fix);
    }

    $('#btn-copy-coords').disabled = false;
    $('#btn-quick-save-wp').disabled = false;

    renderGpsTelemetry();
    renderTargetGuidance();
    drawRadar();
    if (!$('#view-waypoints').hidden) {
      renderWaypointsList();
    }
  }

  function onGpsError(err) {
    let title = 'GPS Signal Waiting';
    let desc = 'Move outdoors or near a window so your device can lock onto GPS satellites.';

    if (err.code === 1) {
      title = 'Location Permission Denied';
      desc = 'On iPhone: go to Settings → Privacy & Security → Location Services → Safari Websites → select "While Using the App" and enable "Precise Location".';
    } else if (err.code === 2) {
      title = 'Position Unavailable';
      desc = 'Internal GPS could not lock yet. Ensure Location Services is ON (works even in Airplane Mode once outdoors).';
    } else if (err.code === 3) {
      title = 'Satellite Lock Timed Out';
      desc = 'Cold GPS satellite lock offline can take 20–45 seconds outdoors. Tap Retry to continue acquiring.';
    }
    showGpsError(title, desc);
    setQualityBadge('warn', title);
  }

  function showGpsError(title, desc) {
    $('#gps-error-title').textContent = title;
    $('#gps-error-desc').textContent = desc;
    $('#gps-error-box').classList.remove('hidden');
  }

  function hideGpsError() {
    $('#gps-error-box').classList.add('hidden');
  }

  function setQualityBadge(level, label) {
    const badge = $('#gps-quality-badge');
    badge.className = `quality-badge quality-${level}`;
    $('#gps-quality-text').textContent = label;
  }

  function renderGpsTelemetry() {
    const fix = state.currentFix;
    if (!fix) return;

    // Quality badge (non-color text + icon + color)
    const acc = fix.accuracy;
    if (state.isTrackingGps) {
      if (acc <= 12) setQualityBadge('good', `✓ High Accuracy (±${Math.round(acc)} m)`);
      else if (acc <= 35) setQualityBadge('good', `● Good Lock (±${Math.round(acc)} m)`);
      else if (acc <= 80) setQualityBadge('warn', `▲ Fair Lock (±${Math.round(acc)} m)`);
      else setQualityBadge('warn', `▲ Weak Signal (±${Math.round(acc)} m)`);
    }

    // Coordinates in selected format
    const fmt = state.settings.coordFmt;
    if (fmt === 'dd') {
      $('#coord-label-1').textContent = 'LAT';
      $('#coord-label-2').textContent = 'LON';
      $('#coord-val-1').textContent = `${Math.abs(fix.lat).toFixed(6)}° ${fix.lat >= 0 ? 'N' : 'S'}`;
      $('#coord-val-2').textContent = `${Math.abs(fix.lon).toFixed(6)}° ${fix.lon >= 0 ? 'E' : 'W'}`;
      $('#fix-source-tag').textContent = 'WGS84 Decimal';
    } else if (fmt === 'dms') {
      $('#coord-label-1').textContent = 'LAT';
      $('#coord-label-2').textContent = 'LON';
      $('#coord-val-1').textContent = toDMS(fix.lat, true);
      $('#coord-val-2').textContent = toDMS(fix.lon, false);
      $('#fix-source-tag').textContent = 'WGS84 DMS';
    } else {
      const utm = toUTM(fix.lat, fix.lon);
      $('#coord-label-1').textContent = `UTM ${utm.zone}`;
      $('#coord-label-2').textContent = 'NORTHING';
      $('#coord-val-1').textContent = utm.easting;
      $('#coord-val-2').textContent = utm.northing;
      $('#fix-source-tag').textContent = 'WGS84 UTM';
    }

    // Telemetry tiles
    $('#metric-accuracy').textContent = acc != null ? `± ${formatDistance(acc)}` : '—';
    $('#metric-accuracy-note').textContent = acc <= 15 ? 'Satellite precision' : 'Improving lock…';

    $('#metric-altitude').textContent = fix.altitude != null ? formatAltitude(fix.altitude) : '—';
    $('#metric-altitude-note').textContent = fix.altitudeAccuracy != null
      ? `± ${formatDistance(fix.altitudeAccuracy)}`
      : 'Barometric / GNSS';

    $('#metric-speed').textContent = formatSpeed(fix.speed);
    $('#metric-speed-note').textContent = (fix.speed && fix.speed > 0.5) ? 'Moving' : 'Stationary';

    const effectiveHeading = state.compassHeading != null
      ? state.compassHeading
      : (fix.heading != null && !Number.isNaN(fix.heading) ? fix.heading : null);

    if (effectiveHeading != null) {
      $('#metric-heading').textContent = `${String(Math.round(effectiveHeading)).padStart(3, '0')}° ${toCardinal(effectiveHeading)}`;
      $('#metric-heading-note').textContent = state.compassHeading != null ? 'Hardware compass' : 'GPS course';
    } else {
      $('#metric-heading').textContent = '—';
      $('#metric-heading-note').textContent = 'Tap Compass or move';
    }

    updateFixAge();
  }

  function updateFixAge() {
    if (!state.currentFix) return;
    const sec = Math.max(0, Math.round((Date.now() - state.currentFix.timestamp) / 1000));
    if (sec < 3) $('#last-fix-age').textContent = 'Live satellite fix • just now';
    else if (sec < 60) $('#last-fix-age').textContent = `Last satellite fix • ${sec}s ago`;
    else $('#last-fix-age').textContent = `Cached fix • ${Math.floor(sec / 60)}m ago`;
  }

  // ---------- Hardware Compass (iPhone 8 Plus Safari + Android) ----------
  function handleOrientation(e) {
    let heading = null;
    if (typeof e.webkitCompassHeading === 'number' && !Number.isNaN(e.webkitCompassHeading)) {
      heading = e.webkitCompassHeading;
    } else if (e.absolute && typeof e.alpha === 'number') {
      heading = (360 - e.alpha) % 360;
    }
    if (heading !== null) {
      state.compassHeading = (heading + 360) % 360;
      renderGpsTelemetry();
      renderTargetGuidance();
      drawRadar();
    }
  }

  async function enableCompass() {
    if (typeof DeviceOrientationEvent === 'undefined') {
      showToast('Compass sensor is not available on this device.');
      return;
    }
    try {
      if (typeof DeviceOrientationEvent.requestPermission === 'function') {
        const res = await DeviceOrientationEvent.requestPermission();
        if (res !== 'granted') {
          showToast('Compass permission was declined.');
          return;
        }
      }
      window.addEventListener('deviceorientationabsolute', handleOrientation, true);
      window.addEventListener('deviceorientation', handleOrientation, true);
      $('#btn-compass-perm').textContent = 'Compass On';
      showToast('Hardware compass enabled.');
    } catch {
      showToast('Could not enable compass sensor on this browser.');
    }
  }

  // ---------- Offline Tactical Radar Canvas ----------
  function drawRadar() {
    const canvas = $('#radar-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssSize = canvas.clientWidth || 340;
    if (canvas.width !== Math.round(cssSize * dpr)) {
      canvas.width = Math.round(cssSize * dpr);
      canvas.height = Math.round(cssSize * dpr);
    }

    const W = canvas.width;
    const H = canvas.height;
    const cx = W / 2;
    const cy = H / 2;
    const maxR = W * 0.43;
    const rangeM = Number(state.settings.radarRange) || 200;

    ctx.clearRect(0, 0, W, H);

    // Background radial ocean dark
    const grad = ctx.createRadialGradient(cx, cy, maxR * 0.05, cx, cy, maxR * 1.15);
    grad.addColorStop(0, '#143050');
    grad.addColorStop(1, '#0b1626');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // Concentric range rings
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
    ctx.lineWidth = 1.2 * dpr;
    [0.33, 0.66, 1.0].forEach((f) => {
      ctx.beginPath();
      ctx.arc(cx, cy, maxR * f, 0, Math.PI * 2);
      ctx.stroke();
    });

    // Crosshairs
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
    ctx.beginPath();
    ctx.moveTo(cx, cy - maxR);
    ctx.lineTo(cx, cy + maxR);
    ctx.moveTo(cx - maxR, cy);
    ctx.lineTo(cx + maxR, cy);
    ctx.stroke();

    // Cardinal Labels
    ctx.font = `700 ${12 * dpr}px -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#34d399';
    ctx.fillText('N', cx, cy - maxR - 11 * dpr);
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('S', cx, cy + maxR + 11 * dpr);
    ctx.fillText('E', cx + maxR + 11 * dpr, cy);
    ctx.fillText('W', cx - maxR - 11 * dpr, cy);

    // Scale label inside ring
    ctx.font = `600 ${10 * dpr}px ui-monospace, monospace`;
    ctx.fillStyle = 'rgba(148, 163, 184, 0.85)';
    ctx.fillText(formatDistance(rangeM), cx, cy - maxR + 13 * dpr);

    const fix = state.currentFix;
    if (!fix) {
      ctx.font = `600 ${13 * dpr}px -apple-system, sans-serif`;
      ctx.fillStyle = '#94a3b8';
      ctx.fillText('Waiting for GPS lock…', cx, cy + 28 * dpr);
      return;
    }

    // Helper: lat/lon offset -> canvas x,y
    const project = (lat, lon) => {
      const dist = haversineDistance(fix.lat, fix.lon, lat, lon);
      const brg = initialBearing(fix.lat, fix.lon, lat, lon) * DEG2RAD;
      const r = Math.min(maxR, (dist / rangeM) * maxR);
      return {
        x: cx + Math.sin(brg) * r,
        y: cy - Math.cos(brg) * r,
        clamped: dist > rangeM
      };
    };

    // Draw breadcrumb track trail
    const trail = state.recorder.active && state.recorder.points.length > 1
      ? state.recorder.points
      : state.breadcrumbs;

    if (trail.length > 1) {
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2.5 * dpr;
      ctx.beginPath();
      trail.forEach((pt, idx) => {
        const p = project(pt.lat, pt.lon);
        if (idx === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.stroke();
    }

    // Draw heading cone
    const hdg = state.compassHeading != null ? state.compassHeading : fix.heading;
    if (hdg != null && !Number.isNaN(hdg)) {
      const rad = (hdg - 90) * DEG2RAD;
      ctx.fillStyle = 'rgba(52, 211, 153, 0.16)';
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, maxR * 0.72, rad - 0.35, rad + 0.35);
      ctx.closePath();
      ctx.fill();
    }

    // Draw accuracy circle
    if (fix.accuracy) {
      const accR = Math.max(8 * dpr, Math.min(maxR, (fix.accuracy / rangeM) * maxR));
      ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
      ctx.lineWidth = 1.5 * dpr;
      ctx.beginPath();
      ctx.arc(cx, cy, accR, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Draw saved waypoints
    state.waypoints.forEach((wp) => {
      const p = project(wp.lat, wp.lon);
      const isTarget = wp.id === state.activeTargetId;

      if (isTarget) {
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 2 * dpr;
        ctx.setLineDash([5 * dpr, 5 * dpr]);
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      ctx.fillStyle = isTarget ? '#f97316' : '#fbbf24';
      ctx.beginPath();
      ctx.arc(p.x, p.y, (isTarget ? 6 : 4.5) * dpr, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = `600 ${10 * dpr}px -apple-system, sans-serif`;
      ctx.fillStyle = '#f8fafc';
      ctx.fillText(wp.name.slice(0, 14), p.x, p.y - 10 * dpr);
    });

    // Center "You" marker
    ctx.fillStyle = '#34d399';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2 * dpr;
    ctx.beginPath();
    ctx.arc(cx, cy, 6 * dpr, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  // ---------- Waypoints CRUD & Target Guidance ----------
  function openWaypointModal(prefillLat = null, prefillLon = null) {
    const dlg = $('#wp-dialog');
    $('#wp-name').value = '';
    $('#wp-note').value = '';
    $('#wp-category').value = 'Pin';
    if (prefillLat != null && prefillLon != null) {
      $('#wp-lat').value = Number(prefillLat).toFixed(6);
      $('#wp-lon').value = Number(prefillLon).toFixed(6);
    } else if (state.currentFix) {
      $('#wp-lat').value = state.currentFix.lat.toFixed(6);
      $('#wp-lon').value = state.currentFix.lon.toFixed(6);
    } else {
      $('#wp-lat').value = '';
      $('#wp-lon').value = '';
    }
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
    $('#wp-name').focus();
  }

  function closeWaypointModal() {
    const dlg = $('#wp-dialog');
    if (typeof dlg.close === 'function') dlg.close();
    else dlg.removeAttribute('open');
  }

  function saveWaypointFromForm(e) {
    e.preventDefault();
    const name = $('#wp-name').value.trim();
    const lat = parseFloat($('#wp-lat').value);
    const lon = parseFloat($('#wp-lon').value);
    if (!name || Number.isNaN(lat) || Number.isNaN(lon)) {
      showToast('Please enter a valid waypoint name and coordinates.');
      return;
    }

    const wp = {
      id: `wp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name,
      category: $('#wp-category').value,
      lat,
      lon,
      altitude: state.currentFix ? state.currentFix.altitude : null,
      accuracy: state.currentFix ? state.currentFix.accuracy : null,
      note: $('#wp-note').value.trim(),
      createdAt: new Date().toISOString()
    };

    state.waypoints.unshift(wp);
    saveJSON(STORAGE_KEYS.WAYPOINTS, state.waypoints);
    closeWaypointModal();
    renderWaypointsList();
    drawRadar();
    updateDiagnostics();
    showToast(`Saved "${name}" offline.`);
  }

  function renderWaypointsList() {
    const list = $('#waypoints-list');
    const empty = $('#waypoints-empty');
    const q = ($('#wp-search').value || '').trim().toLowerCase();

    const filtered = state.waypoints.filter((w) =>
      w.name.toLowerCase().includes(q) ||
      (w.note || '').toLowerCase().includes(q) ||
      (w.category || '').toLowerCase().includes(q)
    );

    if (state.waypoints.length === 0) {
      list.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');

    if (filtered.length === 0) {
      list.innerHTML = `<div class="empty-state"><p>No waypoints match "${escapeHtml(q)}".</p></div>`;
      return;
    }

    list.innerHTML = filtered.map((wp) => {
      let distBadge = 'Saved Offline';
      if (state.currentFix) {
        const d = haversineDistance(state.currentFix.lat, state.currentFix.lon, wp.lat, wp.lon);
        const b = initialBearing(state.currentFix.lat, state.currentFix.lon, wp.lat, wp.lon);
        distBadge = `${formatDistance(d)} • ${Math.round(b)}° ${toCardinal(b)}`;
      }
      const isNav = state.activeTargetId === wp.id;
      return `
        <article class="item-card">
          <div class="item-head">
            <div>
              <h3 class="item-title">${escapeHtml(wp.name)}</h3>
              <p class="item-sub">${wp.lat.toFixed(6)}, ${wp.lon.toFixed(6)}</p>
            </div>
            <span class="chip">${escapeHtml(distBadge)}</span>
          </div>
          ${wp.note ? `<p class="item-note">${escapeHtml(wp.note)}</p>` : ''}
          <div class="action-row">
            <button class="btn btn-sm ${isNav ? 'btn-accent' : 'btn-primary'}" type="button" data-wp-nav="${wp.id}">
              ${isNav ? 'Navigating' : 'Navigate'}
            </button>
            <button class="btn btn-sm btn-secondary" type="button" data-wp-copy="${wp.id}">Copy</button>
            <a class="btn btn-sm btn-ghost" href="https://maps.apple.com/?ll=${wp.lat},${wp.lon}&q=${encodeURIComponent(wp.name)}" target="_blank" rel="noopener">Maps</a>
            <button class="btn btn-sm btn-ghost" type="button" data-wp-del="${wp.id}" aria-label="Delete ${escapeHtml(wp.name)}">Delete</button>
          </div>
        </article>
      `;
    }).join('');
  }

  function renderTargetGuidance() {
    const banner = $('#target-banner');
    const target = state.waypoints.find((w) => w.id === state.activeTargetId);
    if (!target || !state.currentFix) {
      banner.classList.add('hidden');
      return;
    }

    const dist = haversineDistance(state.currentFix.lat, state.currentFix.lon, target.lat, target.lon);
    const brg = initialBearing(state.currentFix.lat, state.currentFix.lon, target.lat, target.lon);
    const userHdg = state.compassHeading != null ? state.compassHeading : (state.currentFix.heading || 0);
    const relAngle = (brg - userHdg + 360) % 360;

    $('#target-name').textContent = `Target: ${target.name}`;
    $('#target-metrics').textContent = `${formatDistance(dist)} away • Bearing ${Math.round(brg)}° ${toCardinal(brg)}`;
    $('#target-arrow-svg').style.transform = `rotate(${relAngle}deg)`;
    banner.classList.remove('hidden');
  }

  // ---------- Offline Track Recorder & GPX 1.1 ----------
  function startTrackRecording() {
    if (!state.isTrackingGps) startGps();
    state.recorder = {
      active: true,
      paused: false,
      startedAt: Date.now(),
      pausedMs: 0,
      pauseStartedAt: null,
      points: [],
      distanceM: 0,
      maxSpeedMs: 0,
      timerId: setInterval(updateRecorderUI, 1000)
    };
    if (state.currentFix) {
      handleRecorderPoint(state.currentFix);
    }
    updateRecorderUI();
    showToast('Offline track recording started.');
  }

  function togglePauseRecording() {
    if (!state.recorder.active) return;
    if (state.recorder.paused) {
      state.recorder.pausedMs += Date.now() - state.recorder.pauseStartedAt;
      state.recorder.paused = false;
      state.recorder.pauseStartedAt = null;
      showToast('Track recording resumed.');
    } else {
      state.recorder.paused = true;
      state.recorder.pauseStartedAt = Date.now();
      showToast('Track recording paused.');
    }
    updateRecorderUI();
  }

  function stopAndSaveRecording() {
    if (!state.recorder.active) return;
    clearInterval(state.recorder.timerId);
    const elapsedMs = getRecorderElapsedMs();
    const pts = state.recorder.points;

    if (pts.length >= 1) {
      const now = new Date();
      const track = {
        id: `trk_${Date.now()}`,
        name: `Track ${now.toLocaleDateString()} ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
        createdAt: now.toISOString(),
        durationMs: elapsedMs,
        distanceM: state.recorder.distanceM,
        maxSpeedMs: state.recorder.maxSpeedMs,
        points: pts
      };
      state.tracks.unshift(track);
      saveJSON(STORAGE_KEYS.TRACKS, state.tracks);
      showToast(`Saved track (${pts.length} points) offline.`);
    } else {
      showToast('No GPS points captured yet — track discarded.');
    }

    state.recorder.active = false;
    state.recorder.paused = false;
    state.recorder.points = [];
    state.recorder.distanceM = 0;
    state.recorder.maxSpeedMs = 0;
    updateRecorderUI();
    renderTracksList();
    updateDiagnostics();
  }

  function handleRecorderPoint(fix) {
    if (state.settings.accuracyFilter && fix.accuracy > 65 && state.recorder.points.length > 0) {
      return;
    }
    const pts = state.recorder.points;
    const prev = pts[pts.length - 1];
    if (prev) {
      const seg = haversineDistance(prev.lat, prev.lon, fix.lat, fix.lon);
      if (seg < 2.5) return; // avoid static drift jitter
      state.recorder.distanceM += seg;
    }
    if (fix.speed && fix.speed > state.recorder.maxSpeedMs) {
      state.recorder.maxSpeedMs = fix.speed;
    }
    pts.push({
      lat: fix.lat,
      lon: fix.lon,
      ele: fix.altitude,
      acc: fix.accuracy,
      t: new Date(fix.timestamp).toISOString()
    });
    updateRecorderUI();
  }

  function getRecorderElapsedMs() {
    if (!state.recorder.startedAt) return 0;
    const end = state.recorder.paused ? state.recorder.pauseStartedAt : Date.now();
    return Math.max(0, end - state.recorder.startedAt - state.recorder.pausedMs);
  }

  function updateRecorderUI() {
    const r = state.recorder;
    const dot = $('#rec-dot');
    dot.className = 'rec-dot' + (r.active ? (r.paused ? ' paused' : ' recording') : '');
    $('#rec-state-label').textContent = !r.active ? 'Ready to Record' : (r.paused ? 'Paused' : 'Recording Offline…');
    $('#rec-points-count').textContent = `${r.points.length} pts`;

    const elapsed = r.active ? getRecorderElapsedMs() : 0;
    const avgMs = elapsed > 1000 ? r.distanceM / (elapsed / 1000) : 0;

    $('#rec-distance').textContent = formatDistance(r.distanceM);
    $('#rec-duration').textContent = formatDuration(elapsed);
    $('#rec-avg-speed').textContent = formatSpeed(avgMs);
    $('#rec-max-speed').textContent = formatSpeed(r.maxSpeedMs);

    $('#btn-rec-start').classList.toggle('hidden', r.active);
    $('#btn-rec-pause').classList.toggle('hidden', !r.active);
    $('#btn-rec-stop').classList.toggle('hidden', !r.active);
    $('#btn-rec-pause').textContent = r.paused ? 'Resume' : 'Pause';
  }

  function renderTracksList() {
    const list = $('#tracks-list');
    const empty = $('#tracks-empty');
    if (state.tracks.length === 0) {
      list.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');
    list.innerHTML = state.tracks.map((trk) => `
      <article class="item-card">
        <div class="item-head">
          <div>
            <h3 class="item-title">${escapeHtml(trk.name)}</h3>
            <p class="item-sub">${formatDistance(trk.distanceM)} • ${formatDuration(trk.durationMs)} • ${trk.points.length} pts</p>
          </div>
          <span class="chip">GPX Ready</span>
        </div>
        <div class="action-row">
          <button class="btn btn-sm btn-primary" type="button" data-trk-gpx="${trk.id}">Export GPX</button>
          <button class="btn btn-sm btn-ghost" type="button" data-trk-del="${trk.id}">Delete</button>
        </div>
      </article>
    `).join('');
  }

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportTrackGpx(track) {
    const trkpts = track.points.map((p) => {
      const eleTag = p.ele != null ? `<ele>${p.ele.toFixed(1)}</ele>` : '';
      return `      <trkpt lat="${p.lat.toFixed(7)}" lon="${p.lon.toFixed(7)}">${eleTag}<time>${p.t}</time></trkpt>`;
    }).join('\n');

    const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="My GPS Offline 2026" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${escapeXml(track.name)}</name>
    <time>${track.createdAt}</time>
  </metadata>
  <trk>
    <name>${escapeXml(track.name)}</name>
    <trkseg>
${trkpts}
    </trkseg>
  </trk>
</gpx>`;
    downloadFile(`${track.id}.gpx`, gpx, 'application/gpx+xml');
    showToast('GPX track exported.');
  }

  function exportWaypointsGpx() {
    if (state.waypoints.length === 0) {
      showToast('Save at least one waypoint first.');
      return;
    }
    const wpts = state.waypoints.map((w) => {
      const eleTag = w.altitude != null ? `<ele>${w.altitude.toFixed(1)}</ele>` : '';
      const descTag = w.note ? `<desc>${escapeXml(w.note)}</desc>` : '';
      return `  <wpt lat="${w.lat.toFixed(7)}" lon="${w.lon.toFixed(7)}">${eleTag}<name>${escapeXml(w.name)}</name>${descTag}<time>${w.createdAt}</time></wpt>`;
    }).join('\n');

    const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="My GPS Offline 2026" xmlns="http://www.topografix.com/GPX/1/1">
${wpts}
</gpx>`;
    downloadFile(`mygps-waypoints-${Date.now()}.gpx`, gpx, 'application/gpx+xml');
    showToast('Waypoints GPX exported.');
  }

  // ---------- Settings, Theme, Wake Lock, Backup & Diagnostics ----------
  function applySettings() {
    document.documentElement.setAttribute('data-theme', state.settings.theme);
    $('#setting-theme').value = state.settings.theme;
    $('#setting-units').value = state.settings.units;
    $('#setting-accuracy-filter').checked = state.settings.accuracyFilter;
    $('#setting-wakelock').checked = state.settings.wakeLock;
    $('#radar-range').value = String(state.settings.radarRange);

    $$('[data-coord-fmt]').forEach((btn) => {
      const active = btn.dataset.coordFmt === state.settings.coordFmt;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    if (state.settings.wakeLock) requestWakeLock();
    else releaseWakeLock();

    renderGpsTelemetry();
    renderTargetGuidance();
    renderWaypointsList();
    renderTracksList();
    updateRecorderUI();
    drawRadar();
  }

  async function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    try {
      state.wakeLockSentinel = await navigator.wakeLock.request('screen');
    } catch {
      // Silently ignore if unsupported in background
    }
  }

  async function releaseWakeLock() {
    if (state.wakeLockSentinel) {
      try { await state.wakeLockSentinel.release(); } catch {}
      state.wakeLockSentinel = null;
    }
  }

  async function updateDiagnostics() {
    const standalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    $('#diag-standalone').textContent = standalone ? 'Installed (Standalone)' : 'Browser Tab';
    $('#diag-storage').textContent = `${state.waypoints.length} waypoints • ${state.tracks.length} tracks`;

    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      $('#diag-sw').textContent = reg && reg.active ? 'Active & Offline Ready' : 'Registering…';
    } else {
      $('#diag-sw').textContent = 'Not Supported';
    }

    if ('caches' in window) {
      const keys = await caches.keys();
      let count = 0;
      for (const k of keys) {
        const c = await caches.open(k);
        const reqs = await c.keys();
        count += reqs.length;
      }
      $('#diag-cache').textContent = `${count} files cached`;
    } else {
      $('#diag-cache').textContent = 'Unavailable';
    }
  }

  function updateNetworkPill() {
    const pill = $('#network-pill');
    const txt = $('#network-pill-text');
    if (navigator.onLine) {
      pill.className = 'status-pill status-cached';
      txt.textContent = 'Online • Cached';
    } else {
      pill.className = 'status-pill status-offline';
      txt.textContent = 'Offline GPS Mode';
    }
  }

  // ---------- Navigation & Deep Links ----------
  function switchView(viewName, pushHash = true) {
    const valid = ['gps', 'waypoints', 'tracks', 'settings'];
    if (!valid.includes(viewName)) viewName = 'gps';

    valid.forEach((v) => {
      const sec = $(`#view-${v}`);
      const tab = $(`#tab-${v}`);
      const isAct = v === viewName;
      sec.hidden = !isAct;
      sec.classList.toggle('active', isAct);
      tab.classList.toggle('active', isAct);
      tab.setAttribute('aria-selected', String(isAct));
    });

    if (pushHash && window.location.hash !== `#${viewName}`) {
      history.replaceState(null, '', `#${viewName}`);
    }

    if (viewName === 'gps') drawRadar();
    if (viewName === 'waypoints') renderWaypointsList();
    if (viewName === 'tracks') renderTracksList();
    if (viewName === 'settings') updateDiagnostics();
  }

  // ---------- PWA Service Worker & Install Handling ----------
  function initServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('./sw.js', { scope: './' })
      .then((reg) => {
        state.swRegistration = reg;
        updateDiagnostics();
        reg.addEventListener('updatefound', () => {
          const worker = reg.installing;
          if (!worker) return;
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) {
              $('#update-banner').classList.remove('hidden');
            }
          });
        });
      })
      .catch(() => {
        $('#diag-sw').textContent = 'HTTPS required';
      });

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      window.location.reload();
    });
  }

  function initInstallExperience() {
    // Android / Desktop native install prompt
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      $('#btn-install-header').classList.remove('hidden');
    });

    $('#btn-install-header').addEventListener('click', async () => {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt();
      await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null;
      $('#btn-install-header').classList.add('hidden');
    });

    // Thoughtful iPhone Safari install tip (only on iOS Safari when not installed)
    const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    const dismissed = localStorage.getItem('mygps_ios_tip_dismissed') === '1';
    if (isIos && !isStandalone && !dismissed) {
      $('#ios-install-banner').classList.remove('hidden');
    }

    $('#btn-dismiss-ios').addEventListener('click', () => {
      $('#ios-install-banner').classList.add('hidden');
      localStorage.setItem('mygps_ios_tip_dismissed', '1');
    });
  }

  // ---------- Event Binding ----------
  function bindEvents() {
    // Bottom nav
    $$('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    window.addEventListener('hashchange', () => {
      const clean = (window.location.hash || '#gps').replace('#', '').split('?')[0];
      switchView(clean, false);
    });

    // GPS controls
    $('#btn-toggle-gps').addEventListener('click', () => {
      if (state.isTrackingGps) stopGps();
      else startGps();
    });
    $('#btn-retry-gps').addEventListener('click', startGps);
    $('#btn-compass-perm').addEventListener('click', enableCompass);

    $('#btn-copy-coords').addEventListener('click', async () => {
      if (!state.currentFix) return;
      const text = `${state.currentFix.lat.toFixed(6)}, ${state.currentFix.lon.toFixed(6)}`;
      try {
        await navigator.clipboard.writeText(text);
        showToast(`Copied: ${text}`);
      } catch {
        showToast(text);
      }
    });

    $('#btn-quick-save-wp').addEventListener('click', () => openWaypointModal());
    $('#btn-open-wp-modal').addEventListener('click', () => openWaypointModal());
    $('#btn-empty-save-wp').addEventListener('click', () => openWaypointModal());
    $('#btn-close-wp-modal').addEventListener('click', closeWaypointModal);
    $('#btn-cancel-wp').addEventListener('click', closeWaypointModal);
    $('#wp-form').addEventListener('submit', saveWaypointFromForm);

    // Coordinate format pills
    $$('[data-coord-fmt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.settings.coordFmt = btn.dataset.coordFmt;
        saveJSON(STORAGE_KEYS.SETTINGS, state.settings);
        applySettings();
      });
    });

    // Radar scale
    $('#radar-range').addEventListener('change', (e) => {
      state.settings.radarRange = Number(e.target.value);
      saveJSON(STORAGE_KEYS.SETTINGS, state.settings);
      drawRadar();
    });

    // Waypoints list delegation
    $('#wp-search').addEventListener('input', renderWaypointsList);
    $('#btn-export-wp-gpx').addEventListener('click', exportWaypointsGpx);
    $('#btn-clear-target').addEventListener('click', () => {
      state.activeTargetId = null;
      renderTargetGuidance();
      renderWaypointsList();
      drawRadar();
    });

    $('#waypoints-list').addEventListener('click', async (e) => {
      const navBtn = e.target.closest('[data-wp-nav]');
      const copyBtn = e.target.closest('[data-wp-copy]');
      const delBtn = e.target.closest('[data-wp-del]');

      if (navBtn) {
        const id = navBtn.dataset.wpNav;
        state.activeTargetId = state.activeTargetId === id ? null : id;
        renderTargetGuidance();
        renderWaypointsList();
        drawRadar();
        if (state.activeTargetId) switchView('gps');
      } else if (copyBtn) {
        const wp = state.waypoints.find((w) => w.id === copyBtn.dataset.wpCopy);
        if (wp) {
          const txt = `${wp.lat.toFixed(6)}, ${wp.lon.toFixed(6)}`;
          try { await navigator.clipboard.writeText(txt); showToast(`Copied ${wp.name} coords.`); }
          catch { showToast(txt); }
        }
      } else if (delBtn) {
        const id = delBtn.dataset.wpDel;
        state.waypoints = state.waypoints.filter((w) => w.id !== id);
        if (state.activeTargetId === id) state.activeTargetId = null;
        saveJSON(STORAGE_KEYS.WAYPOINTS, state.waypoints);
        renderWaypointsList();
        renderTargetGuidance();
        drawRadar();
        updateDiagnostics();
        showToast('Waypoint deleted.');
      }
    });

    // Track recorder
    $('#btn-rec-start').addEventListener('click', startTrackRecording);
    $('#btn-rec-pause').addEventListener('click', togglePauseRecording);
    $('#btn-rec-stop').addEventListener('click', stopAndSaveRecording);

    $('#tracks-list').addEventListener('click', (e) => {
      const gpxBtn = e.target.closest('[data-trk-gpx]');
      const delBtn = e.target.closest('[data-trk-del]');
      if (gpxBtn) {
        const trk = state.tracks.find((t) => t.id === gpxBtn.dataset.trkGpx);
        if (trk) exportTrackGpx(trk);
      } else if (delBtn) {
        state.tracks = state.tracks.filter((t) => t.id !== delBtn.dataset.trkDel);
        saveJSON(STORAGE_KEYS.TRACKS, state.tracks);
        renderTracksList();
        updateDiagnostics();
        showToast('Track deleted.');
      }
    });

    // Settings controls
    $('#setting-theme').addEventListener('change', (e) => {
      state.settings.theme = e.target.value;
      saveJSON(STORAGE_KEYS.SETTINGS, state.settings);
      applySettings();
    });
    $('#setting-units').addEventListener('change', (e) => {
      state.settings.units = e.target.value;
      saveJSON(STORAGE_KEYS.SETTINGS, state.settings);
      applySettings();
    });
    $('#setting-accuracy-filter').addEventListener('change', (e) => {
      state.settings.accuracyFilter = e.target.checked;
      saveJSON(STORAGE_KEYS.SETTINGS, state.settings);
    });
    $('#setting-wakelock').addEventListener('change', (e) => {
      state.settings.wakeLock = e.target.checked;
      saveJSON(STORAGE_KEYS.SETTINGS, state.settings);
      applySettings();
    });

    // Offline Calculator
    $('#calc-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const lat = parseFloat($('#calc-lat').value);
      const lon = parseFloat($('#calc-lon').value);
      const resEl = $('#calc-result');
      if (!state.currentFix) {
        resEl.textContent = 'Waiting for your current GPS fix first.';
        resEl.classList.remove('hidden');
        return;
      }
      const d = haversineDistance(state.currentFix.lat, state.currentFix.lon, lat, lon);
      const b = initialBearing(state.currentFix.lat, state.currentFix.lon, lat, lon);
      resEl.textContent = `Distance: ${formatDistance(d)}  •  Bearing: ${b.toFixed(1)}° (${toCardinal(b)})`;
      resEl.classList.remove('hidden');
    });

    $('#btn-calc-pin').addEventListener('click', () => {
      const lat = parseFloat($('#calc-lat').value);
      const lon = parseFloat($('#calc-lon').value);
      if (Number.isNaN(lat) || Number.isNaN(lon)) {
        showToast('Enter valid target latitude and longitude first.');
        return;
      }
      openWaypointModal(lat, lon);
    });

    // Backup Export / Import
    $('#btn-export-json').addEventListener('click', () => {
      const payload = {
        app: 'My GPS Offline 2026',
        exportedAt: new Date().toISOString(),
        waypoints: state.waypoints,
        tracks: state.tracks
      };
      downloadFile(`mygps-backup-${Date.now()}.json`, JSON.stringify(payload, null, 2), 'application/json');
      showToast('Backup JSON downloaded.');
    });

    $('#input-import-json').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const data = JSON.parse(await file.text());
        if (Array.isArray(data.waypoints)) {
          state.waypoints = data.waypoints;
          saveJSON(STORAGE_KEYS.WAYPOINTS, state.waypoints);
        }
        if (Array.isArray(data.tracks)) {
          state.tracks = data.tracks;
          saveJSON(STORAGE_KEYS.TRACKS, state.tracks);
        }
        renderWaypointsList();
        renderTracksList();
        drawRadar();
        updateDiagnostics();
        showToast('Offline backup restored.');
      } catch {
        showToast('Invalid JSON backup file.');
      }
      e.target.value = '';
    });

    // SW Update controls
    $('#btn-apply-update').addEventListener('click', () => {
      if (state.swRegistration && state.swRegistration.waiting) {
        state.swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
      } else {
        window.location.reload();
      }
    });

    $('#btn-check-update').addEventListener('click', async () => {
      if (!navigator.onLine) {
        showToast('You are offline — running from local cache.');
        return;
      }
      if (state.swRegistration) {
        await state.swRegistration.update();
        showToast('Checked for updates.');
      }
    });

    // Network & resize listeners
    window.addEventListener('online', updateNetworkPill);
    window.addEventListener('offline', updateNetworkPill);
    window.addEventListener('resize', drawRadar);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.settings.wakeLock) {
        requestWakeLock();
      }
    });
  }

  // ---------- Bootstrap ----------
  function init() {
    state.settings = { ...DEFAULT_SETTINGS, ...loadJSON(STORAGE_KEYS.SETTINGS, {}) };
    state.waypoints = loadJSON(STORAGE_KEYS.WAYPOINTS, []);
    state.tracks = loadJSON(STORAGE_KEYS.TRACKS, []);
    const lastFix = loadJSON(STORAGE_KEYS.LAST_FIX, null);
    if (lastFix) {
      state.currentFix = lastFix;
      $('#btn-copy-coords').disabled = false;
      $('#btn-quick-save-wp').disabled = false;
    }

    bindEvents();
    applySettings();
    updateNetworkPill();
    initServiceWorker();
    initInstallExperience();

    // Handle deep link / shortcut actions
    const hash = window.location.hash || '#gps';
    const [viewPart, queryPart] = hash.replace('#', '').split('?');
    switchView(viewPart || 'gps', false);
    if (queryPart && queryPart.includes('action=save')) {
      setTimeout(() => openWaypointModal(), 250);
    }

    // Start live satellite GPS automatically
    startGps();
    setInterval(updateFixAge, 5000);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
