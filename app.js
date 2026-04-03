'use strict';

/* ═══════════════════════════════════════════════════════════
   GreenPulse Dashboard — app.js  v2.0
   Auto/manual mode, live condition panel, reason hints
   ═══════════════════════════════════════════════════════════ */

// ── Thresholds (must match firmware defines) ──────────────────
const THRESHOLDS = {
  SOIL_DRY : 30,      // pump ON  when soil < this
  SOIL_WET : 55,      // pump OFF when soil > this
  TEMP_ON  : 28,      // °C fan trigger
  HUM_ON   : 70,      // %  fan trigger
  AIR_ON   : 700,     // ppm fan trigger
  TEMP_OFF : 25,
  HUM_OFF  : 60,
  AIR_OFF  : 550,
};

// ── DOM refs ──────────────────────────────────────────────────
const connectBtn      = document.getElementById('connectBtn');
const disconnectBtn   = document.getElementById('disconnectBtn');
const pumpBtn         = document.getElementById('pumpBtn');
const fanBtn          = document.getElementById('fanBtn');
const pumpAutoBtn     = document.getElementById('pumpAutoBtn');
const pumpManualBtn   = document.getElementById('pumpManualBtn');
const fanAutoBtn      = document.getElementById('fanAutoBtn');
const fanManualBtn    = document.getElementById('fanManualBtn');
const statusBadge     = document.getElementById('statusBadge');
const logBox          = document.getElementById('logBox');
const themeToggleBtn  = document.getElementById('themeToggleBtn');

const tempValue       = document.getElementById('tempValue');
const humidityValue   = document.getElementById('humidityValue');
const soilValue       = document.getElementById('soilValue');
const soilRawValue    = document.getElementById('soilRawValue');
const airValue        = document.getElementById('airValue');
const airQualLabel    = document.getElementById('airQualLabel');
const lastUpdateValue = document.getElementById('lastUpdateValue');

const tempBar  = document.getElementById('tempBar');
const humBar   = document.getElementById('humBar');
const soilBar  = document.getElementById('soilBar');
const airBar   = document.getElementById('airBar');
const aqPill   = document.getElementById('aqPill');

const pumpSubtitle = document.getElementById('pumpSubtitle');
const fanSubtitle  = document.getElementById('fanSubtitle');

// Condition rows
const condSoilDry  = document.getElementById('cond-soil-dry');
const condSoilWet  = document.getElementById('cond-soil-wet');
const condTemp     = document.getElementById('cond-temp');
const condHum      = document.getElementById('cond-hum');
const condAir      = document.getElementById('cond-air');
const condSoilDryVal = document.getElementById('condSoilDryVal');
const condSoilWetVal = document.getElementById('condSoilWetVal');
const condTempVal    = document.getElementById('condTempVal');
const condHumVal     = document.getElementById('condHumVal');
const condAirVal     = document.getElementById('condAirVal');

// ── Serial state ──────────────────────────────────────────────
let port        = null;
let reader      = null;
let inputDone   = null;
let inputStream = null;
let keepReading = false;

// ── Device state (mirrored from firmware) ────────────────────
let pumpOn   = false;
let fanOn    = false;
let pumpAuto = true;
let fanAuto  = true;

// ── Latest sensor readings ────────────────────────────────────
let lastT = null, lastH = null, lastS = null, lastA = null;

// ── Chart data ────────────────────────────────────────────────
const MAX_POINTS     = 40;
const labels         = [];
const temperatureData = [];
const humidityData   = [];
const soilData       = [];
const airData        = [];

// ═══════════════════════════════════════════════════════════
//  THEME
// ═══════════════════════════════════════════════════════════
function getCssVar(name) {
  return getComputedStyle(document.body).getPropertyValue(name).trim();
}
function isDark() {
  return document.body.getAttribute('data-theme') !== 'light';
}
function applyTheme(theme) {
  document.body.setAttribute('data-theme', theme);
  localStorage.setItem('dashboardTheme', theme);
  const icon = document.querySelector('.theme-icon');
  if (icon) icon.textContent = theme === 'dark' ? '☀' : '🌙';
  refreshChartsTheme();
}

// ═══════════════════════════════════════════════════════════
//  CHARTS
// ═══════════════════════════════════════════════════════════
function hexRgba(hex, a) {
  const n = hex.replace('#','');
  const r = parseInt(n.slice(0,2),16);
  const g = parseInt(n.slice(2,4),16);
  const b = parseInt(n.slice(4,6),16);
  return `rgba(${r},${g},${b},${a})`;
}

function baseScales() {
  return {
    x: {
      ticks: { color: getCssVar('--muted'), font: { family:"'IBM Plex Mono',monospace", size:11 }, maxTicksLimit:8, maxRotation:0 },
      grid:  { color: isDark() ? 'rgba(99,147,255,0.06)' : 'rgba(99,130,220,0.08)' },
      border:{ display: false },
    },
    y: {
      ticks: { color: getCssVar('--muted'), font: { family:"'IBM Plex Mono',monospace", size:11 } },
      grid:  { color: isDark() ? 'rgba(99,147,255,0.06)' : 'rgba(99,130,220,0.08)' },
      border:{ display: false },
    }
  };
}

function basePlugins() {
  return {
    legend: {
      labels: {
        color: getCssVar('--text'),
        font: { family:"'DM Sans',sans-serif", size:12 },
        usePointStyle: true, pointStyleWidth: 10, padding: 18,
      }
    },
    tooltip: {
      backgroundColor: isDark() ? 'rgba(8,14,26,0.95)' : 'rgba(255,255,255,0.97)',
      borderColor: getCssVar('--glass-border'), borderWidth: 1,
      titleColor: getCssVar('--muted'), bodyColor: getCssVar('--text'),
      padding: 12, cornerRadius: 12,
      titleFont: { family:"'IBM Plex Mono',monospace", size:11 },
      bodyFont:  { family:"'DM Sans',sans-serif", size:13 },
    }
  };
}

const tempHumCtx = document.getElementById('tempHumidityChart').getContext('2d');
const soilCtx    = document.getElementById('soilChart').getContext('2d');
const airCtx     = document.getElementById('airChart').getContext('2d');

const tempHumidityChart = new Chart(tempHumCtx, {
  type:'line',
  data:{ labels, datasets:[
    { label:'Temperature °C', data:temperatureData, borderColor:'#38bdf8', backgroundColor:hexRgba('#38bdf8',0.12), borderWidth:2, pointRadius:0, pointHoverRadius:5, tension:0.4, fill:true },
    { label:'Humidity %',     data:humidityData,    borderColor:'#34d399', backgroundColor:hexRgba('#34d399',0.10), borderWidth:2, pointRadius:0, pointHoverRadius:5, tension:0.4, fill:true },
  ]},
  options:{ responsive:true, maintainAspectRatio:false, animation:{duration:250,easing:'easeOutCubic'}, interaction:{mode:'index',intersect:false},
    scales:{ ...baseScales(), y:{...baseScales().y, suggestedMin:0, suggestedMax:100} },
    plugins: basePlugins() }
});

const soilChart = new Chart(soilCtx, {
  type:'line',
  data:{ labels, datasets:[
    { label:'Soil Moisture %', data:soilData, borderColor:'#f59e0b', backgroundColor:hexRgba('#f59e0b',0.13), borderWidth:2, pointRadius:0, pointHoverRadius:5, tension:0.4, fill:true },
  ]},
  options:{ responsive:true, maintainAspectRatio:false, animation:{duration:250,easing:'easeOutCubic'}, interaction:{mode:'index',intersect:false},
    scales:{ ...baseScales(), y:{...baseScales().y, min:0, max:100} },
    plugins:{ ...basePlugins(), legend:{display:false} } }
});

const airChart = new Chart(airCtx, {
  type:'line',
  data:{ labels, datasets:[
    { label:'Air Quality (ppm CO₂ equiv.)', data:airData, borderColor:'#a78bfa', backgroundColor:hexRgba('#a78bfa',0.10), borderWidth:2, pointRadius:0, pointHoverRadius:5, tension:0.4, fill:true },
  ]},
  options:{ responsive:true, maintainAspectRatio:false, animation:{duration:250,easing:'easeOutCubic'}, interaction:{mode:'index',intersect:false},
    scales:{ ...baseScales(), y:{...baseScales().y, min:0, suggestedMax:1000, ticks:{...baseScales().y.ticks, callback: v => v+' ppm'}} },
    plugins:{ ...basePlugins(), legend:{display:false} } }
});

function refreshChartsTheme() {
  const dark = isDark();
  const gridColor = dark ? 'rgba(99,147,255,0.06)' : 'rgba(99,130,220,0.08)';
  const tickColor = getCssVar('--muted');
  for (const ch of [tempHumidityChart, soilChart, airChart]) {
    ch.options.scales.x.ticks.color = tickColor;
    ch.options.scales.y.ticks.color = tickColor;
    ch.options.scales.x.grid.color  = gridColor;
    ch.options.scales.y.grid.color  = gridColor;
    if (ch.options.plugins.legend?.labels) ch.options.plugins.legend.labels.color = getCssVar('--text');
    ch.options.plugins.tooltip.backgroundColor = dark ? 'rgba(8,14,26,0.95)' : 'rgba(255,255,255,0.97)';
    ch.options.plugins.tooltip.titleColor = getCssVar('--muted');
    ch.options.plugins.tooltip.bodyColor  = getCssVar('--text');
    ch.update();
  }
}

function addChartPoint(label, t, h, s, a) {
  labels.push(label);
  temperatureData.push(t);
  humidityData.push(h);
  soilData.push(s);
  airData.push(a);
  if (labels.length > MAX_POINTS) {
    labels.shift(); temperatureData.shift(); humidityData.shift(); soilData.shift(); airData.shift();
  }
  tempHumidityChart.update();
  soilChart.update();
  airChart.update();
}

// ═══════════════════════════════════════════════════════════
//  CONDITION PANEL
// ═══════════════════════════════════════════════════════════

function setConditionRow(rowEl, valueEl, currentVal, threshold, mode, suffix) {
  const isTriggered = currentVal !== null && currentVal >= threshold;
  const isNear      = currentVal !== null && !isTriggered && (currentVal >= threshold * 0.85);

  rowEl.classList.toggle('triggered', isTriggered);
  rowEl.classList.toggle('warning',   !isTriggered && isNear);
  rowEl.classList.toggle('active',    false);

  const icon = rowEl.querySelector('.cond-icon');
  if (icon) icon.textContent = isTriggered ? '●' : (isNear ? '◑' : '○');

  if (currentVal !== null) {
    valueEl.textContent = currentVal + suffix;
  }
}

function setBelowConditionRow(rowEl, valueEl, currentVal, threshold, suffix) {
  // "active" means condition is met (value IS below threshold = pump OFF triggered)
  const isTriggered = currentVal !== null && currentVal >= threshold;
  const isNear      = currentVal !== null && !isTriggered && (currentVal >= threshold * 0.85);

  rowEl.classList.toggle('active',    isTriggered);
  rowEl.classList.toggle('warning',   isNear && !isTriggered);
  rowEl.classList.toggle('triggered', false);

  const icon = rowEl.querySelector('.cond-icon');
  if (icon) icon.textContent = isTriggered ? '●' : (isNear ? '◑' : '○');

  if (currentVal !== null) {
    valueEl.textContent = currentVal + suffix;
  }
}

function updateConditionPanel(t, h, s, a) {
  // ── Pump conditions ──────────────────────────────────────
  // "Soil too dry" — triggered (red) when soil < 30
  if (s !== null) {
    const dryTriggered = s < THRESHOLDS.SOIL_DRY;
    const dryNear      = !dryTriggered && s < THRESHOLDS.SOIL_DRY + 8;
    condSoilDry.classList.toggle('triggered', dryTriggered);
    condSoilDry.classList.toggle('warning',   dryNear && !dryTriggered);
    condSoilDry.classList.toggle('active',    false);
    condSoilDry.querySelector('.cond-icon').textContent = dryTriggered ? '●' : (dryNear ? '◑' : '○');
    condSoilDryVal.textContent = s + '%';
  }

  // "Soil saturated" — active (green) when soil > 55
  if (s !== null) {
    const wetTriggered = s > THRESHOLDS.SOIL_WET;
    const wetNear      = !wetTriggered && s > THRESHOLDS.SOIL_WET - 8;
    condSoilWet.classList.toggle('active',  wetTriggered);
    condSoilWet.classList.toggle('warning', wetNear && !wetTriggered);
    condSoilWet.classList.toggle('triggered', false);
    condSoilWet.querySelector('.cond-icon').textContent = wetTriggered ? '●' : (wetNear ? '◑' : '○');
    condSoilWetVal.textContent = s + '%';
  }

  // ── Fan conditions ───────────────────────────────────────
  if (t !== null) {
    setConditionRow(condTemp, condTempVal, Math.round(t * 10) / 10, THRESHOLDS.TEMP_ON, 'fan', '°C');
  }
  if (h !== null) {
    setConditionRow(condHum, condHumVal, Math.round(h * 10) / 10, THRESHOLDS.HUM_ON, 'fan', '%');
  }
  if (a !== null) {
    setConditionRow(condAir, condAirVal, a, THRESHOLDS.AIR_ON, 'fan', ' ppm');
  }
}

// ═══════════════════════════════════════════════════════════
//  ACTUATOR UI
// ═══════════════════════════════════════════════════════════

const REASON_LABELS = {
  soil_dry : '🌱 Soil dry',
  temp     : '🌡 Too hot',
  humidity : '💧 High humidity',
  air      : '🌫 Poor air',
  manual   : '✋ Manual',
};

function updateActuatorUI(device, isOn, isAutoMode, reason) {
  const btn        = device === 'pump' ? pumpBtn       : fanBtn;
  const autoBtn    = device === 'pump' ? pumpAutoBtn   : fanAutoBtn;
  const manualBtn  = device === 'pump' ? pumpManualBtn : fanManualBtn;
  const subtitle   = device === 'pump' ? pumpSubtitle  : fanSubtitle;
  const controlItem = document.getElementById(device === 'pump' ? 'pumpControlItem' : 'fanControlItem');

  // Toggle button
  btn.textContent = isOn
    ? (device === 'pump' ? 'Pump OFF' : 'Fan OFF')
    : (device === 'pump' ? 'Pump ON'  : 'Fan ON');
  btn.className = `toggle ${isOn ? 'on' : 'off'}`;

  // Disable the toggle button in auto mode so it doesn't confuse users
  // (they must switch to Manual first)
  btn.disabled = !isAutoMode ? false : true;

  // Mode buttons
  autoBtn.classList.toggle('active',   isAutoMode);
  manualBtn.classList.toggle('active', !isAutoMode);

  // Control item glow
  controlItem.classList.toggle('active', isOn);

  // Subtitle reason hint
  const gpio = device === 'pump' ? 'GPIO 26' : 'GPIO 27';
  const relay = device === 'pump' ? 'Relay 1' : 'Relay 2';
  let hint = '';
  if (isOn && reason && REASON_LABELS[reason]) {
    const cls = reason === 'manual' ? 'manual-on' : 'auto-on';
    hint = ` <span class="reason-hint ${cls}">${REASON_LABELS[reason]}</span>`;
  }
  subtitle.innerHTML = `${relay} · ${gpio}${hint}`;
}

function updateToggleButtons() {
  updateActuatorUI('pump', pumpOn, pumpAuto, '');
  updateActuatorUI('fan',  fanOn,  fanAuto,  '');
}

// ═══════════════════════════════════════════════════════════
//  AIR QUALITY
// ═══════════════════════════════════════════════════════════
function classifyAir(ppm) {
  if (ppm == null) return { label:'Waiting…', cls:'' };
  if (ppm < 400)   return { label:'Excellent', cls:'good' };
  if (ppm < 600)   return { label:'Good',      cls:'good' };
  if (ppm < 800)   return { label:'Moderate',  cls:'moderate' };
  if (ppm < 1000)  return { label:'Poor',      cls:'poor' };
  return              { label:'Very Poor', cls:'poor' };
}

// ═══════════════════════════════════════════════════════════
//  TELEMETRY HANDLER
// ═══════════════════════════════════════════════════════════
function updateTelemetry(data) {
  const t = data.temperature ?? data.t ?? null;
  const h = data.humidity    ?? data.h ?? null;
  const s = data.soil_percent ?? data.s ?? null;
  const a = data.air_ppm     ?? data.a ?? null;

  lastT = t; lastH = h; lastS = s; lastA = a;

  if (t !== null) {
    tempValue.textContent = Number(t).toFixed(1);
    tempBar.style.width   = Math.min(Math.max(t / 50 * 100, 0), 100) + '%';
  }
  if (h !== null) {
    humidityValue.textContent = Number(h).toFixed(1);
    humBar.style.width        = Math.min(Math.max(h, 0), 100) + '%';
  }
  if (s !== null) {
    soilValue.textContent = Number(s).toFixed(0);
    soilBar.style.width   = Math.min(Math.max(s, 0), 100) + '%';
  }
  if (data.soil_raw != null) soilRawValue.textContent = data.soil_raw;
  if (a !== null) {
    airValue.textContent = Number(a).toFixed(0);
    airBar.style.width   = Math.min(Math.max(a / 1000 * 100, 0), 100) + '%';
    const aq = classifyAir(a);
    airQualLabel.textContent = aq.label;
    aqPill.textContent = aq.label;
    aqPill.className   = `air-quality-pill ${aq.cls}`;
  }

  // Sync auto mode and actuator state from firmware
  if (typeof data.pumpAuto === 'boolean') pumpAuto = data.pumpAuto;
  if (typeof data.fanAuto  === 'boolean') fanAuto  = data.fanAuto;
  if (typeof data.pump     === 'boolean') pumpOn   = data.pump;
  if (typeof data.pump_on  === 'boolean') pumpOn   = data.pump_on;
  if (typeof data.fan      === 'boolean') fanOn    = data.fan;
  if (typeof data.fan_on   === 'boolean') fanOn    = data.fan_on;

  // Update actuator cards (with reason hints)
  updateActuatorUI('pump', pumpOn, pumpAuto, data.pumpReason || '');
  updateActuatorUI('fan',  fanOn,  fanAuto,  data.fanReason  || '');

  // Update condition panel
  updateConditionPanel(t, h, s, a);

  const timeLabel = new Date().toLocaleTimeString();
  lastUpdateValue.textContent = timeLabel;
  addChartPoint(timeLabel, t, h, s, a);
}

// ═══════════════════════════════════════════════════════════
//  LOGGING
// ═══════════════════════════════════════════════════════════
function appendLog(message) {
  const time = new Date().toLocaleTimeString();
  logBox.textContent += `[${time}] ${message}\n`;
  logBox.scrollTop = logBox.scrollHeight;
}

// ═══════════════════════════════════════════════════════════
//  SERIAL — WRITE
// ═══════════════════════════════════════════════════════════
async function writeChar(cmd) {
  if (!port?.writable) return;
  const w = port.writable.getWriter();
  try { await w.write(new TextEncoder().encode(cmd)); }
  finally { w.releaseLock(); }
}

// ═══════════════════════════════════════════════════════════
//  SERIAL — CONNECT / DISCONNECT / READ
// ═══════════════════════════════════════════════════════════
function setConnectedUI(connected) {
  statusBadge.innerHTML = '';
  const dot = document.createElement('span');
  dot.className = 'badge-dot';
  statusBadge.appendChild(dot);
  statusBadge.appendChild(document.createTextNode(connected ? ' Connected' : ' Disconnected'));
  statusBadge.className = `badge ${connected ? 'online' : 'offline'}`;

  connectBtn.disabled    = connected;
  disconnectBtn.disabled = !connected;

  // Enable mode buttons only when connected
  for (const b of [pumpAutoBtn, pumpManualBtn, fanAutoBtn, fanManualBtn]) {
    b.disabled = !connected;
  }
  // Toggle buttons managed per-mode in updateActuatorUI
  pumpBtn.disabled = !connected;
  fanBtn.disabled  = !connected;
}

async function connectSerial() {
  if (!('serial' in navigator)) {
    alert('Web Serial API is not available. Use Chrome or Edge on desktop.');
    return;
  }
  try {
    port = await navigator.serial.requestPort();
    await port.open({ baudRate: 115200 });
    appendLog('Serial port opened at 115200 baud.');
    setConnectedUI(true);

    const dec = new TextDecoderStream();
    inputDone   = port.readable.pipeTo(dec.writable);
    inputStream = dec.readable;
    keepReading = true;
    readLoop();

    setTimeout(() => writeChar('S'), 500);
  } catch (err) {
    if (err.name !== 'NotFoundError') appendLog(`Connection failed: ${err.message}`);
    setConnectedUI(false);
  }
}

async function readLoop() {
  let buffer = '';
  while (port?.readable && keepReading) {
    reader = inputStream.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop();
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          appendLog(`RX ← ${trimmed}`);
          try {
            const data = JSON.parse(trimmed);
            if (data.boot) {
              appendLog(`Device: ${data.device || 'ESP32'} v${data.version || '?'}`);
            } else if (data.t !== undefined || data.temperature !== undefined || data.type === 'telemetry') {
              updateTelemetry(data);
            } else if (data.type === 'state') {
              if (typeof data.pump_on  === 'boolean') pumpOn   = data.pump_on;
              if (typeof data.fan_on   === 'boolean') fanOn    = data.fan_on;
              if (typeof data.pumpAuto === 'boolean') pumpAuto = data.pumpAuto;
              if (typeof data.fanAuto  === 'boolean') fanAuto  = data.fanAuto;
              updateToggleButtons();
            }
          } catch { appendLog(`Non-JSON: ${trimmed}`); }
        }
      }
    } catch (err) {
      appendLog(`Read error: ${err.message}`);
    } finally {
      reader.releaseLock();
    }
  }
}

async function disconnectSerial() {
  keepReading = false;
  try {
    if (reader)    { await reader.cancel(); reader.releaseLock(); reader = null; }
    if (inputDone) { await inputDone.catch(() => {}); inputDone = null; }
    if (port)      { await port.close(); appendLog('Serial port closed.'); }
  } catch (err) {
    appendLog(`Disconnect error: ${err.message}`);
  } finally {
    port = null;
    setConnectedUI(false);
  }
}

// ═══════════════════════════════════════════════════════════
//  EVENT LISTENERS
// ═══════════════════════════════════════════════════════════
connectBtn.addEventListener('click',    connectSerial);
disconnectBtn.addEventListener('click', disconnectSerial);

// Mode buttons
pumpAutoBtn.addEventListener('click', async () => {
  pumpAuto = true;
  pumpAutoBtn.classList.add('active');
  pumpManualBtn.classList.remove('active');
  appendLog('TX → Pump mode: AUTO (A)');
  await writeChar('A');
  updateActuatorUI('pump', pumpOn, pumpAuto, '');
});
pumpManualBtn.addEventListener('click', async () => {
  pumpAuto = false;
  pumpManualBtn.classList.add('active');
  pumpAutoBtn.classList.remove('active');
  appendLog('TX → Pump mode: MANUAL (M)');
  await writeChar('M');
  updateActuatorUI('pump', pumpOn, pumpAuto, 'manual');
});
fanAutoBtn.addEventListener('click', async () => {
  fanAuto = true;
  fanAutoBtn.classList.add('active');
  fanManualBtn.classList.remove('active');
  appendLog('TX → Fan mode: AUTO (B)');
  await writeChar('B');
  updateActuatorUI('fan', fanOn, fanAuto, '');
});
fanManualBtn.addEventListener('click', async () => {
  fanAuto = false;
  fanManualBtn.classList.add('active');
  fanAutoBtn.classList.remove('active');
  appendLog('TX → Fan mode: MANUAL (N)');
  await writeChar('N');
  updateActuatorUI('fan', fanOn, fanAuto, 'manual');
});

// Manual toggle buttons (only active in manual mode)
pumpBtn.addEventListener('click', async () => {
  pumpOn = !pumpOn;
  appendLog(`TX → Pump toggle (P) → ${pumpOn ? 'ON' : 'OFF'}`);
  await writeChar('P');
  updateActuatorUI('pump', pumpOn, pumpAuto, 'manual');
});
fanBtn.addEventListener('click', async () => {
  fanOn = !fanOn;
  appendLog(`TX → Fan toggle (F) → ${fanOn ? 'ON' : 'OFF'}`);
  await writeChar('F');
  updateActuatorUI('fan', fanOn, fanAuto, 'manual');
});

themeToggleBtn.addEventListener('click', () => {
  const cur = document.body.getAttribute('data-theme') || 'dark';
  applyTheme(cur === 'dark' ? 'light' : 'dark');
});

// ═══════════════════════════════════════════════════════════
//  INIT
// ═══════════════════════════════════════════════════════════
const savedTheme = localStorage.getItem('dashboardTheme') || 'dark';
applyTheme(savedTheme);
updateToggleButtons();
setConnectedUI(false);
appendLog('Dashboard ready — click ⚡ Connect to begin.');
appendLog('Pump & Fan start in AUTO mode. Switch to MANUAL to override.');
