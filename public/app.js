const state = {
  selectedCompany: null,
  companies: [],
  busy: false
};

const elements = {
  companySearch: document.querySelector('#companySearch'),
  companyList: document.querySelector('#companyList'),
  selectedTitle: document.querySelector('#selectedTitle'),
  selectedSymbol: document.querySelector('#selectedSymbol'),
  selectedName: document.querySelector('#selectedName'),
  dataSource: document.querySelector('#dataSource'),
  csvPath: document.querySelector('#csvPath'),
  yahooRange: document.querySelector('#yahooRange'),
  testDays: document.querySelector('#testDays'),
  initialCash: document.querySelector('#initialCash'),
  transactionCostBps: document.querySelector('#transactionCostBps'),
  episodes: document.querySelector('#episodes'),
  maxDrawdownPct: document.querySelector('#maxDrawdownPct'),
  onlineLearning: document.querySelector('#onlineLearning'),
  backtestBtn: document.querySelector('#backtestBtn'),
  trainBtn: document.querySelector('#trainBtn'),
  paperBtn: document.querySelector('#paperBtn'),
  runTitle: document.querySelector('#runTitle'),
  runStatus: document.querySelector('#runStatus'),
  metrics: document.querySelector('#metrics'),
  canvas: document.querySelector('#equityCanvas'),
  tradeRows: document.querySelector('#tradeRows'),
  tradeCount: document.querySelector('#tradeCount'),
  journalList: document.querySelector('#journalList'),
  journalCount: document.querySelector('#journalCount')
};

boot();

function boot() {
  elements.companySearch.addEventListener('input', debounce(() => {
    loadCompanies(elements.companySearch.value);
  }, 180));
  elements.backtestBtn.addEventListener('click', () => runAction('backtest'));
  elements.trainBtn.addEventListener('click', () => runAction('train'));
  elements.paperBtn.addEventListener('click', () => runAction('paper'));
  elements.dataSource.addEventListener('change', syncSourceFields);

  syncSourceFields();
  drawEmptyChart();
  renderEmptyState();
  loadCompanies('RELIANCE');
}

async function loadCompanies(query) {
  const payload = await getJson(`/api/companies?q=${encodeURIComponent(query)}`);
  state.companies = payload.companies;
  renderCompanies();

  if (!state.selectedCompany && state.companies.length > 0) {
    selectCompany(state.companies[0]);
  }
}

function renderCompanies() {
  elements.companyList.innerHTML = '';

  if (state.companies.length === 0) {
    elements.companyList.innerHTML = '<p class="empty">No matching equity.</p>';
    return;
  }

  for (const company of state.companies) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = `company-item ${state.selectedCompany?.symbol === company.symbol ? 'selected' : ''}`;
    item.innerHTML = `
      <strong>${escapeHtml(company.symbol)}</strong>
      <span>${escapeHtml(company.name)}</span>
      <span>${escapeHtml(company.yahooSymbol)} / ${escapeHtml(company.listedOn)}</span>
    `;
    item.addEventListener('click', () => selectCompany(company));
    elements.companyList.appendChild(item);
  }
}

function selectCompany(company) {
  state.selectedCompany = company;
  elements.selectedTitle.textContent = company.name;
  elements.selectedSymbol.textContent = company.yahooSymbol;
  elements.selectedName.textContent = `${company.symbol} / ${company.isin}`;
  renderCompanies();
}

async function runAction(action) {
  if (!state.selectedCompany || state.busy) {
    return;
  }

  setBusy(true, action);

  try {
    const payload = formPayload();
    const result = await postJson(`/api/${action}`, payload);

    if (action === 'train') {
      elements.runTitle.textContent = `Model trained for ${state.selectedCompany.symbol}`;
      elements.runStatus.textContent = `${result.qStates} states`;
      renderMetrics([
        ['Candles', result.candles],
        ['Feature rows', result.featureRows],
        ['Q states', result.qStates],
        ['Epsilon', formatNumber(result.epsilon, 4)]
      ]);
      return;
    }

    elements.runTitle.textContent = action === 'paper'
      ? `Paper replay for ${state.selectedCompany.symbol}`
      : `Backtest for ${state.selectedCompany.symbol}`;
    elements.runStatus.textContent = action;
    renderRun(result);
  } catch (error) {
    elements.runTitle.textContent = 'Run failed';
    elements.runStatus.textContent = 'error';
    renderMetrics([['Error', error.message]]);
  } finally {
    setBusy(false);
  }
}

function formPayload() {
  return {
    symbol: state.selectedCompany.yahooSymbol,
    yahooSymbol: state.selectedCompany.yahooSymbol,
    rawSymbol: state.selectedCompany.symbol,
    dataSource: elements.dataSource.value,
    csvPath: elements.csvPath.value,
    yahooRange: elements.yahooRange.value,
    testDays: Number(elements.testDays.value),
    initialCash: Number(elements.initialCash.value),
    transactionCostBps: Number(elements.transactionCostBps.value),
    episodes: Number(elements.episodes.value),
    maxDrawdownPct: Number(elements.maxDrawdownPct.value),
    onlineLearning: elements.onlineLearning.checked
  };
}

function renderRun(result) {
  const summary = result.summary ?? {};
  renderMetrics([
    ['Final value', formatCurrency(summary.finalValue)],
    ['RL return', `${formatNumber(summary.totalReturnPct, 3)}%`, summary.totalReturnPct],
    ['Buy hold', `${formatNumber(summary.buyHoldReturnPct, 3)}%`, summary.buyHoldReturnPct],
    ['Max drawdown', `${formatNumber(summary.maxDrawdownPct, 3)}%`, -summary.maxDrawdownPct],
    ['Trades', summary.trades ?? 0],
    ['Invalid', summary.invalidActions ?? 0]
  ]);
  drawEquityCurve(result.equityCurve ?? [], result.trades ?? []);
  renderTradePairs(result.tradePairs ?? []);
  renderJournal(result.journal ?? result.decisions ?? []);
}

function renderMetrics(items) {
  elements.metrics.innerHTML = '';
  for (const [label, value, signValue] of items) {
    const metric = document.createElement('div');
    const sign = Number(signValue);
    metric.className = `metric ${Number.isFinite(sign) ? (sign >= 0 ? 'positive' : 'negative') : ''}`;
    metric.innerHTML = `<span>${escapeHtml(label)}</span><strong>${escapeHtml(String(value))}</strong>`;
    elements.metrics.appendChild(metric);
  }
}

function renderTradePairs(pairs) {
  elements.tradeRows.innerHTML = '';
  elements.tradeCount.textContent = `${pairs.length} trades`;

  if (pairs.length === 0) {
    elements.tradeRows.innerHTML = '<tr><td colspan="6" class="empty">No completed entries yet.</td></tr>';
    return;
  }

  for (const pair of pairs) {
    const row = document.createElement('tr');
    row.innerHTML = `
      <td>${formatTime(pair.entryTime)}</td>
      <td>${formatTime(pair.exitTime)}</td>
      <td>${formatCurrency(pair.entryPrice)}</td>
      <td>${pair.exitPrice == null ? 'OPEN' : formatCurrency(pair.exitPrice)}</td>
      <td>${pair.pnl == null ? 'OPEN' : formatCurrency(pair.pnl)}</td>
      <td>${pair.returnPct == null ? 'OPEN' : `${formatNumber(pair.returnPct, 3)}%`}</td>
    `;
    elements.tradeRows.appendChild(row);
  }
}

function renderJournal(items) {
  elements.journalList.innerHTML = '';
  elements.journalCount.textContent = `${items.length} signals`;

  if (items.length === 0) {
    elements.journalList.innerHTML = '<p class="empty">No signals yet.</p>';
    return;
  }

  for (const item of items.slice(-80).reverse()) {
    const action = String(item.action ?? 'HOLD').toLowerCase();
    const element = document.createElement('div');
    element.className = `journal-item ${action}`;
    element.innerHTML = `
      <span>${formatTime(item.time)}</span>
      <strong>${escapeHtml(item.action ?? 'HOLD')}</strong>
      <span>${formatCurrency(item.price ?? item.value ?? 0)}</span>
    `;
    elements.journalList.appendChild(element);
  }
}

function drawEquityCurve(points, trades) {
  const canvas = elements.canvas;
  const ctx = canvas.getContext('2d');
  const width = canvas.width;
  const height = canvas.height;
  ctx.clearRect(0, 0, width, height);
  paintCanvasPaper(ctx, width, height);

  if (points.length < 2) {
    drawEmptyChart();
    return;
  }

  const values = points.map((point) => point.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const pad = Math.max(1, (max - min) * 0.12);
  const yMin = min - pad;
  const yMax = max + pad;
  const left = 46;
  const right = width - 18;
  const top = 28;
  const bottom = height - 34;

  ctx.strokeStyle = 'rgba(24, 23, 19, 0.22)';
  ctx.lineWidth = 1;
  for (let index = 0; index < 5; index += 1) {
    const y = top + ((bottom - top) / 4) * index;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
  }

  ctx.strokeStyle = '#181713';
  ctx.lineWidth = 3;
  ctx.beginPath();
  points.forEach((point, index) => {
    const x = left + ((right - left) * index) / (points.length - 1);
    const y = bottom - ((point.value - yMin) / (yMax - yMin)) * (bottom - top);
    if (index === 0) {
      ctx.moveTo(x, y);
    } else {
      ctx.lineTo(x, y);
    }
  });
  ctx.stroke();

  ctx.fillStyle = '#234c7c';
  ctx.font = '16px Georgia';
  ctx.fillText(formatCurrency(values.at(-1)), left, top - 7);

  drawTradeMarks(ctx, points, trades, { left, right, top, bottom, yMin, yMax });
}

function drawTradeMarks(ctx, points, trades, scale) {
  const byTime = new Map(points.map((point, index) => [point.time, { point, index }]));

  for (const trade of trades) {
    const match = byTime.get(trade.time);
    if (!match) {
      continue;
    }
    const x = scale.left + ((scale.right - scale.left) * match.index) / Math.max(1, points.length - 1);
    const y = scale.bottom - ((match.point.value - scale.yMin) / (scale.yMax - scale.yMin)) * (scale.bottom - scale.top);
    ctx.fillStyle = trade.action === 'BUY' ? '#3f6d4b' : '#b73b2f';
    ctx.beginPath();
    ctx.arc(x, y, 6, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawEmptyChart() {
  const canvas = elements.canvas;
  const ctx = canvas.getContext('2d');
  paintCanvasPaper(ctx, canvas.width, canvas.height);
  ctx.fillStyle = '#6f695e';
  ctx.font = '22px Georgia';
  ctx.fillText('Run a paper-only scenario', 46, 86);
}

function paintCanvasPaper(ctx, width, height) {
  ctx.fillStyle = '#fffaf0';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = 'rgba(24, 23, 19, 0.08)';
  for (let x = 0; x < width; x += 17) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + 20, height);
    ctx.stroke();
  }
}

function renderEmptyState() {
  renderMetrics([
    ['Final value', '-'],
    ['RL return', '-'],
    ['Buy hold', '-'],
    ['Max drawdown', '-'],
    ['Trades', '-'],
    ['Invalid', '-']
  ]);
  renderTradePairs([]);
  renderJournal([]);
}

function syncSourceFields() {
  const source = elements.dataSource.value;
  elements.csvPath.disabled = source !== 'csv';
  elements.yahooRange.disabled = source !== 'yahoo';
}

function setBusy(isBusy, label = 'run') {
  state.busy = isBusy;
  elements.backtestBtn.disabled = isBusy;
  elements.trainBtn.disabled = isBusy;
  elements.paperBtn.disabled = isBusy;
  elements.runStatus.textContent = isBusy ? label : 'idle';
}

async function getJson(url) {
  const response = await fetch(url);
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.error ?? `Request failed: ${response.status}`);
  }
  return payload;
}

async function postJson(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.error ?? `Request failed: ${response.status}`);
  }
  return payload;
}

function debounce(fn, delay) {
  let timer = 0;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

function formatCurrency(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return '-';
  }
  return number.toLocaleString('en-IN', {
    maximumFractionDigits: 2
  });
}

function formatNumber(value, decimals = 2) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return '-';
  }
  return number.toFixed(decimals).replace(/\.?0+$/, '');
}

function formatTime(value) {
  if (!value || value === 'OPEN') {
    return value ?? '-';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString('en-IN', {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}
