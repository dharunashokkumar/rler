// Live ops UI: subscribes to /api/events via SSE, hydrates the runs sidebar
// and recent alerts list, and appends incoming events to a small ticker.

const MAX_LIVE_EVENTS = 30;
const MAX_RUNS = 25;

const liveList = document.getElementById('liveEventList');
const liveStatus = document.getElementById('liveEventStatus');
const runList = document.getElementById('runHistoryList');
const runStatus = document.getElementById('runHistoryStatus');
const alertList = document.getElementById('alertList');
const alertCount = document.getElementById('alertCount');

if (liveList && runList && alertList) {
  init();
}

async function init() {
  await refreshRuns();
  await refreshAlerts();

  const stream = new EventSource('/api/events');
  stream.addEventListener('connected', () => {
    liveStatus.textContent = 'live';
    pushLiveEvent('connected', 'SSE stream open');
  });
  stream.addEventListener('run-finalized', (event) => {
    const data = JSON.parse(event.data);
    pushLiveEvent('run-finalized', `${data.kind} ${data.symbol} ${data.status}`);
    refreshRuns();
  });
  stream.addEventListener('alert', (event) => {
    const data = JSON.parse(event.data);
    pushLiveEvent(`alert · ${data.severity}`, `${data.type} (run ${data.runId})`);
    refreshAlerts();
  });
  stream.addEventListener('metric', (event) => {
    pushLiveEvent('metric', truncate(event.data));
  });
  stream.onerror = () => {
    liveStatus.textContent = 'reconnecting';
  };

  setInterval(refreshRuns, 30_000);
  setInterval(refreshAlerts, 60_000);
}

async function refreshRuns() {
  try {
    const res = await fetch('/api/runs?limit=' + MAX_RUNS);
    if (!res.ok) {
      runStatus.textContent = res.status === 503 ? 'no DB' : 'error';
      return;
    }
    const { runs } = await res.json();
    runList.innerHTML = '';
    runStatus.textContent = `${runs.length} runs`;
    for (const run of runs) {
      const li = document.createElement('li');
      li.className = `run-row run-row-${run.status}`;
      const summary = run.summary ?? {};
      const ret = summary.totalReturnPct;
      const dd = summary.maxDrawdownPct;
      li.innerHTML = `
        <span class="run-kind">${escapeHtml(run.kind)}</span>
        <span class="run-symbol">${escapeHtml(run.symbol ?? '-')}</span>
        <span class="run-status ${run.status}">${escapeHtml(run.status)}</span>
        <span class="run-metric">${ret !== undefined && ret !== null ? `${ret.toFixed(2)}%` : '–'}</span>
        <span class="run-metric run-dd">${dd !== undefined && dd !== null ? `dd ${dd.toFixed(2)}%` : ''}</span>
        <span class="run-time">${formatTime(run.startedAt)}</span>
      `;
      runList.appendChild(li);
    }
  } catch (error) {
    runStatus.textContent = 'error';
    pushLiveEvent('error', `runs: ${error.message}`);
  }
}

async function refreshAlerts() {
  try {
    const res = await fetch('/api/alerts?limit=20');
    if (!res.ok) return;
    const { alerts } = await res.json();
    alertList.innerHTML = '';
    alertCount.textContent = alerts.length.toString();
    for (const alert of alerts) {
      const li = document.createElement('li');
      li.className = `alert-row severity-${alert.severity}`;
      const detail = alert.payload ? Object.entries(alert.payload)
        .filter(([k]) => k !== 'symbol')
        .map(([k, v]) => `${k}=${typeof v === 'number' ? v.toFixed(2) : v}`)
        .join(' · ') : '';
      li.innerHTML = `
        <span class="alert-type">${escapeHtml(alert.type)}</span>
        <span class="alert-symbol">${escapeHtml(alert.payload?.symbol ?? '-')}</span>
        <span class="alert-detail">${escapeHtml(detail)}</span>
        <span class="alert-time">${formatTime(alert.t)}</span>
      `;
      alertList.appendChild(li);
    }
  } catch (error) {
    pushLiveEvent('error', `alerts: ${error.message}`);
  }
}

function pushLiveEvent(kind, body) {
  const li = document.createElement('li');
  li.className = `live-event live-event-${kind.replace(/\s+/g, '-')}`;
  const time = new Date().toLocaleTimeString();
  li.innerHTML = `<span class="live-time">${escapeHtml(time)}</span><span class="live-kind">${escapeHtml(kind)}</span><span class="live-body">${escapeHtml(body)}</span>`;
  liveList.prepend(li);
  while (liveList.children.length > MAX_LIVE_EVENTS) {
    liveList.removeChild(liveList.lastChild);
  }
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
}

function formatTime(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString();
}

function truncate(value, max = 80) {
  if (typeof value !== 'string') return '';
  return value.length > max ? value.slice(0, max - 1) + '…' : value;
}
