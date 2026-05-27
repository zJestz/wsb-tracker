const REFRESH_INTERVAL = 90; // seconds

const TF_META = {
  live:  { label: 'LIVE',  desc: 'Live — hot & new posts' },
  hour:  { label: '1H',   desc: 'Top posts · past hour' },
  day:   { label: '24H',  desc: 'Top posts · past 24 hours' },
  week:  { label: '1W',   desc: 'Top posts · past week' },
  month: { label: '1M',   desc: 'Top posts · past month' },
  year:  { label: '1Y',   desc: 'Top posts · past year' },
};

let width = window.innerWidth;
let height = window.innerHeight - 52;
let currentData = [];
let currentTimeframe = 'live';
let simulation;
let countdownTimer;
let secondsLeft = REFRESH_INTERVAL;
let isFetching = false;

const svg = d3.select('#chart')
  .attr('width', width)
  .attr('height', height);

// ── SVG defs: gradients + filters ────────────────────────────────────────────

const defs = svg.append('defs');

const shadowFilter = defs.append('filter')
  .attr('id', 'sphere-shadow')
  .attr('x', '-30%').attr('y', '-30%')
  .attr('width', '160%').attr('height', '160%');
shadowFilter.append('feDropShadow')
  .attr('dx', 0).attr('dy', 3)
  .attr('stdDeviation', 5)
  .attr('flood-color', 'rgba(0,0,0,0.55)');

const g = svg.append('g');

const zoomBehavior = d3.zoom()
  .scaleExtent([0.15, 8])
  .on('zoom', (event) => g.attr('transform', event.transform));

svg.call(zoomBehavior);
svg.on('dblclick.zoom', null);

const rScale = d3.scaleSqrt().range([18, 85]);

// Blue → teal → green → yellow → orange → red
const colorScale = d3.scaleSequentialLog()
  .interpolator(t => d3.hsl(240 - t * 240, 1.0, 0.52).formatHex());

// ── Gradient management ───────────────────────────────────────────────────────

function buildGradients(nodes) {
  defs.selectAll('.bubble-grad').remove();

  nodes.forEach(d => {
    const base      = colorScale(d.count);
    const midColor  = d3.color(base).copy().brighter(0.3).toString();
    const darkColor = d3.color(base).copy().darker(1.6).toString();

    const grad = defs.append('radialGradient')
      .attr('class', 'bubble-grad')
      .attr('id', `grad-${d.ticker}`)
      .attr('cx', '36%').attr('cy', '30%').attr('r', '65%');

    grad.append('stop').attr('offset', '0%')
      .attr('stop-color', 'white').attr('stop-opacity', 0.80);
    grad.append('stop').attr('offset', '30%')
      .attr('stop-color', midColor).attr('stop-opacity', 1);
    grad.append('stop').attr('offset', '65%')
      .attr('stop-color', base).attr('stop-opacity', 1);
    grad.append('stop').attr('offset', '100%')
      .attr('stop-color', darkColor).attr('stop-opacity', 1);
  });
}

// ── Fetch & render ────────────────────────────────────────────────────────────

async function loadData(timeframe = currentTimeframe) {
  if (isFetching) return;
  isFetching = true;
  currentTimeframe = timeframe;

  setRefreshSpinner(true);
  if (currentData.length === 0) showLoading(true);
  hideError();

  const result = await window.wsb.fetchData(timeframe);

  showLoading(false);
  setRefreshSpinner(false);
  isFetching = false;

  if (result.error || !result.data) {
    if (currentData.length === 0) showError(result.error || 'Unknown error');
    return;
  }

  const { tickers, totalPosts, earliestTs, latestTs } = result.data;
  currentData = tickers;

  renderBubbles(tickers);
  updateContextBar(totalPosts, earliestTs, latestTs);
  updateLastUpdated();
  resetCountdown();
}

function renderBubbles(data) {
  if (!data.length) {
    showError('No tickers found — try again shortly.');
    return;
  }

  const maxCount = data[0].count;
  rScale.domain([1, maxCount]);
  colorScale.domain([1, maxCount]);

  const nodes = data.map(d => ({ ...d, r: rScale(d.count) }));

  buildGradients(nodes);

  if (simulation) simulation.stop();

  simulation = d3.forceSimulation(nodes)
    .force('center', d3.forceCenter(width / 2, height / 2))
    .force('charge', d3.forceManyBody().strength(8))
    .force('collide', d3.forceCollide(d => d.r + 3).iterations(4))
    .alphaDecay(0.02)
    .on('tick', ticked);

  const groups = g.selectAll('.bubble-group')
    .data(nodes, d => d.ticker)
    .join(
      enter => {
        const grp = enter.append('g').attr('class', 'bubble-group');
        grp.append('circle').attr('class', 'bubble');
        grp.append('text').attr('class', 'ticker-label');
        grp.append('text').attr('class', 'count-label');
        return grp;
      },
      update => update,
      exit => exit.transition().duration(300).attr('opacity', 0).remove()
    );

  groups.select('.bubble')
    .transition().duration(400)
    .attr('r', d => d.r)
    .attr('fill', d => `url(#grad-${d.ticker})`)
    .attr('stroke', d => d3.color(colorScale(d.count)).brighter(1.2).toString())
    .attr('stroke-width', 1.2)
    .attr('filter', 'url(#sphere-shadow)');

  groups.select('.ticker-label')
    .text(d => d.ticker)
    .attr('text-anchor', 'middle')
    .attr('dominant-baseline', 'middle')
    .attr('dy', d => d.r >= 32 ? '-0.55em' : '0')
    .attr('font-size', d => Math.min(d.r * 0.48, 22));

  groups.select('.count-label')
    .text(d => d.r >= 32 ? `${d.count}` : '')
    .attr('text-anchor', 'middle')
    .attr('dominant-baseline', 'middle')
    .attr('dy', '0.85em')
    .attr('font-size', d => Math.min(d.r * 0.3, 13));

  groups
    .style('cursor', 'pointer')
    .on('click', (event, d) => { event.stopPropagation(); openPanel(d); });

  function ticked() {
    groups.attr('transform', d => `translate(${d.x},${d.y})`);
  }
}

// ── Timeframe filter buttons ──────────────────────────────────────────────────

document.querySelectorAll('.tf-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const tf = btn.dataset.tf;
    if (tf === currentTimeframe && !isFetching) return;

    // Update active state
    document.querySelectorAll('.tf-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');

    // Update description label
    document.getElementById('timeframe-label').textContent = TF_META[tf]?.desc ?? tf;

    // Clear bubbles and refetch
    g.selectAll('.bubble-group').remove();
    currentData = [];
    clearInterval(countdownTimer);
    loadData(tf);
  });
});

// ── Context bar ───────────────────────────────────────────────────────────────

function updateContextBar(totalPosts, earliestTs, latestTs) {
  const rangeEl = document.getElementById('context-range');
  const sepEl   = document.getElementById('context-sep');
  const postsEl = document.getElementById('context-posts');

  postsEl.textContent = `${totalPosts} post${totalPosts !== 1 ? 's' : ''} analyzed`;

  if (earliestTs && latestTs) {
    rangeEl.textContent = formatDateRange(earliestTs, latestTs);
    sepEl.textContent = '·';
  } else {
    rangeEl.textContent = '';
    sepEl.textContent = '';
  }
}

function formatDateRange(earliestTs, latestTs) {
  const earliest = new Date(earliestTs * 1000);
  const latest   = new Date(latestTs   * 1000);
  const now      = new Date();

  const sameDay  = earliest.toDateString() === latest.toDateString();
  const thisYear = earliest.getFullYear() === now.getFullYear();

  const dateOpts      = thisYear
    ? { month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric', year: 'numeric' };
  const timeOpts      = { hour: 'numeric', minute: '2-digit' };

  if (sameDay) {
    return `${earliest.toLocaleDateString(undefined, dateOpts)}, `
         + `${earliest.toLocaleTimeString(undefined, timeOpts)} – `
         + `${latest.toLocaleTimeString(undefined, timeOpts)}`;
  }
  return `${earliest.toLocaleDateString(undefined, dateOpts)} – `
       + `${latest.toLocaleDateString(undefined, dateOpts)}`;
}

// ── Detail panel ──────────────────────────────────────────────────────────────

async function openPanel(d) {
  // ── Reddit section ──
  document.getElementById('detail-ticker').textContent = `$${d.ticker}`;
  document.getElementById('detail-ticker').style.color = colorScale(d.count);
  document.getElementById('detail-name').textContent = '';
  document.getElementById('detail-count').textContent =
    `${d.count} mention${d.count !== 1 ? 's' : ''} · ${TF_META[currentTimeframe]?.desc ?? currentTimeframe}`;

  const bar = document.getElementById('detail-bar');
  bar.style.background = colorScale(d.count);
  bar.style.width = currentData.length
    ? `${Math.round((d.count / currentData[0].count) * 100)}%`
    : '0%';

  const postsEl = document.getElementById('detail-posts');
  postsEl.innerHTML = '';
  if (!d.posts.length) {
    postsEl.innerHTML = '<div style="color:var(--text-muted);font-size:13px;">No post details available.</div>';
  } else {
    for (const post of d.posts) {
      const card = document.createElement('div');
      card.className = 'post-card';
      card.innerHTML = `
        ${post.flair ? `<div class="post-flair">${escHtml(post.flair)}</div>` : ''}
        <div class="post-title">${escHtml(post.title)}</div>
        <div class="post-meta">
          <span>&#9650; ${formatNum(post.score)}</span>
          <span>&#128172; ${formatNum(post.numComments)}</span>
          <span>${timeAgo(post.created)}</span>
        </div>
      `;
      card.addEventListener('click', () => window.wsb.openExternal(post.url));
      postsEl.appendChild(card);
    }
  }

  // ── Stock section: show panel immediately, load price async ──
  showStockLoading(true);
  document.getElementById('stock-data').style.display        = 'none';
  document.getElementById('stock-unavailable').style.display = 'none';

  document.getElementById('detail-panel').classList.add('open');
  document.getElementById('overlay').classList.add('visible');

  const result = await window.wsb.fetchStockData(d.ticker);
  showStockLoading(false);

  if (result?.data) {
    renderStockData(result.data);
  } else {
    document.getElementById('stock-unavailable').style.display = 'block';
  }
}

function showStockLoading(on) {
  document.getElementById('stock-loading').style.display = on ? 'flex' : 'none';
}

function renderStockData(s) {
  // Update company name while we have fresh data
  if (s.name) document.getElementById('detail-name').textContent = s.name;

  const change    = s.price != null && s.open != null ? s.price - s.open : null;
  const changePct = change != null && s.open ? (change / s.open) * 100 : null;
  const dir       = change == null ? 'flat' : change > 0 ? 'up' : change < 0 ? 'down' : 'flat';
  const cls       = { up: 'price-up', down: 'price-down', flat: 'price-flat' }[dir];

  // Price + change
  document.getElementById('stock-price').textContent =
    s.price != null ? formatPrice(s.price, s.currency) : '—';
  document.getElementById('stock-price').className = cls;

  const changeEl = document.getElementById('stock-change');
  if (change != null) {
    const sign = change >= 0 ? '+' : '';
    changeEl.textContent = `${sign}${formatPrice(change)} (${sign}${changePct.toFixed(2)}%)`;
    changeEl.className = `stock-change-badge ${cls}`;
  } else {
    changeEl.textContent = '';
  }

  // Open price
  document.getElementById('stock-open').textContent =
    s.open != null ? formatPrice(s.open, s.currency) : '—';

  // Market state badge
  const stateEl = document.getElementById('stock-state');
  const stateMap = { REGULAR: '● Live', PRE: '◐ Pre-market', POST: '◑ After-hours', CLOSED: '○ Closed' };
  stateEl.textContent = stateMap[s.marketState] ?? '';
  stateEl.className   = `stock-state ${s.marketState === 'REGULAR' ? 'state-live' : 'state-off'}`;

  // Day range bar
  if (s.dayLow != null && s.dayHigh != null && s.price != null) {
    const range = s.dayHigh - s.dayLow || 1;
    const pct   = Math.max(0, Math.min(1, (s.price - s.dayLow) / range)) * 100;
    document.getElementById('stock-low').textContent   = formatPrice(s.dayLow);
    document.getElementById('stock-high').textContent  = formatPrice(s.dayHigh);
    document.getElementById('stock-range-fill').style.width = `${pct}%`;
    document.getElementById('stock-range-dot').style.left   = `${pct}%`;
    document.getElementById('stock-range-row').style.display = 'flex';
  } else {
    document.getElementById('stock-range-row').style.display = 'none';
  }

  // Volume
  const volEl = document.getElementById('stock-volume');
  volEl.textContent = s.volume ? `Vol: ${formatNum(s.volume)}` : '';

  // Mini intraday chart
  renderMiniChart(s);

  document.getElementById('stock-data').style.display = 'block';
}

function renderMiniChart(s) {
  const wrap   = document.getElementById('stock-chart-wrap');
  const svgEl  = document.getElementById('stock-mini-chart');
  const tooltip = document.getElementById('stock-tooltip');

  if (!s.series?.length) {
    wrap.style.display = 'none';
    return;
  }
  wrap.style.display = 'block';

  const W = svgEl.parentElement.clientWidth || 300;
  const H = 88;
  const margin = { top: 8, right: 4, bottom: 18, left: 40 };
  const iw = W - margin.left - margin.right;
  const ih = H - margin.top  - margin.bottom;

  const svg2 = d3.select('#stock-mini-chart')
    .attr('width', W).attr('height', H);
  svg2.selectAll('*').remove();

  const chart = svg2.append('g')
    .attr('transform', `translate(${margin.left},${margin.top})`);

  const prices = s.series.map(p => p.price);
  const times  = s.series.map(p => p.t * 1000);
  const minP   = Math.min(...prices);
  const maxP   = Math.max(...prices);
  const pad    = (maxP - minP) * 0.08 || 1;

  const xScale = d3.scaleTime()
    .domain([Math.min(...times), Math.max(...times)])
    .range([0, iw]);

  const yScale = d3.scaleLinear()
    .domain([minP - pad, maxP + pad])
    .range([ih, 0]);

  const isUp = s.price != null && s.open != null ? s.price >= s.open : true;
  const lineColor = isUp ? '#3fb950' : '#f85149';
  const areaColor = isUp ? 'rgba(63,185,80,0.15)' : 'rgba(248,81,73,0.15)';

  // Area fill
  const area = d3.area()
    .x(d => xScale(d.t * 1000))
    .y0(ih)
    .y1(d => yScale(d.price))
    .curve(d3.curveMonotoneX);

  chart.append('path')
    .datum(s.series)
    .attr('fill', areaColor)
    .attr('d', area);

  // Line
  const line = d3.line()
    .x(d => xScale(d.t * 1000))
    .y(d => yScale(d.price))
    .curve(d3.curveMonotoneX);

  chart.append('path')
    .datum(s.series)
    .attr('fill', 'none')
    .attr('stroke', lineColor)
    .attr('stroke-width', 1.5)
    .attr('d', line);

  // Open price reference line
  if (s.open != null) {
    const oy = yScale(s.open);
    if (oy >= 0 && oy <= ih) {
      chart.append('line')
        .attr('x1', 0).attr('x2', iw)
        .attr('y1', oy).attr('y2', oy)
        .attr('stroke', 'rgba(255,255,255,0.25)')
        .attr('stroke-width', 1)
        .attr('stroke-dasharray', '3,3');
    }
  }

  // Y axis (minimal)
  chart.append('g')
    .call(d3.axisLeft(yScale).ticks(3).tickFormat(d => `$${d3.format(',.0f')(d)}`))
    .selectAll('text').attr('fill', '#8b949e').attr('font-size', 9);
  chart.select('.domain').remove();
  chart.selectAll('.tick line').attr('stroke', '#30363d');

  // X axis (time labels)
  chart.append('g')
    .attr('transform', `translate(0,${ih})`)
    .call(d3.axisBottom(xScale).ticks(4).tickFormat(d => {
      const dt = new Date(d);
      return `${dt.getHours()}:${String(dt.getMinutes()).padStart(2,'0')}`;
    }))
    .selectAll('text').attr('fill', '#8b949e').attr('font-size', 9);
  chart.select('g:last-of-type .domain').remove();

  // Hover crosshair
  const hoverLine = chart.append('line')
    .attr('stroke', 'rgba(255,255,255,0.4)').attr('stroke-width', 1)
    .attr('y1', 0).attr('y2', ih).style('display', 'none');

  const bisect = d3.bisector(d => d.t * 1000).left;

  svg2.append('rect')
    .attr('fill', 'none').attr('pointer-events', 'all')
    .attr('width', iw).attr('height', ih)
    .attr('transform', `translate(${margin.left},${margin.top})`)
    .on('mousemove', function(event) {
      const [mx] = d3.pointer(event, chart.node());
      const xVal = xScale.invert(mx).getTime();
      const idx  = Math.min(bisect(s.series, xVal), s.series.length - 1);
      const pt   = s.series[idx];
      if (!pt) return;

      const px = xScale(pt.t * 1000);
      hoverLine.attr('x1', px).attr('x2', px).style('display', null);

      const dt = new Date(pt.t * 1000);
      const timeStr = `${dt.getHours()}:${String(dt.getMinutes()).padStart(2,'0')}`;
      tooltip.textContent = `${timeStr}  ${formatPrice(pt.price, s.currency)}`;
      tooltip.style.display = 'block';
      tooltip.style.left = `${margin.left + px + 6}px`;
      tooltip.style.top  = `${margin.top}px`;
    })
    .on('mouseleave', () => {
      hoverLine.style('display', 'none');
      tooltip.style.display = 'none';
    });
}

function formatPrice(val, currency) {
  if (val == null) return '—';
  const sym = currency === 'GBp' ? 'p' : '$';
  return `${sym}${val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function closePanel() {
  document.getElementById('detail-panel').classList.remove('open');
  document.getElementById('overlay').classList.remove('visible');
}

document.getElementById('detail-close').addEventListener('click', closePanel);
document.getElementById('overlay').addEventListener('click', closePanel);
svg.on('click', closePanel);

// ── Countdown & refresh ───────────────────────────────────────────────────────

function resetCountdown() {
  secondsLeft = REFRESH_INTERVAL;
  clearInterval(countdownTimer);
  countdownTimer = setInterval(() => {
    secondsLeft--;
    updateCountdownBar();
    if (secondsLeft <= 0) { clearInterval(countdownTimer); loadData(); }
  }, 1000);
  updateCountdownBar();
}

function updateCountdownBar() {
  document.getElementById('countdown-fill').style.width =
    `${(secondsLeft / REFRESH_INTERVAL) * 100}%`;
}

document.getElementById('refresh-btn').addEventListener('click', () => {
  clearInterval(countdownTimer);
  loadData();
});

// ── UI helpers ────────────────────────────────────────────────────────────────

function showLoading(on) {
  document.getElementById('loading').classList.toggle('visible', on);
}

function showError(msg) {
  const el = document.getElementById('error-msg');
  el.textContent = msg;
  el.classList.add('visible');
}

function hideError() {
  document.getElementById('error-msg').classList.remove('visible');
}

function setRefreshSpinner(on) {
  document.getElementById('refresh-btn').classList.toggle('spinning', on);
}

function updateLastUpdated() {
  const now = new Date();
  document.getElementById('last-updated').textContent =
    `Updated ${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}:${String(now.getSeconds()).padStart(2,'0')}`;
}

function timeAgo(utcSeconds) {
  const diff = Math.floor(Date.now() / 1000) - utcSeconds;
  if (diff < 60)    return `${diff}s ago`;
  if (diff < 3600)  return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function formatNum(n) {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

function escHtml(str) {
  return str
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ── Resize ────────────────────────────────────────────────────────────────────

window.addEventListener('resize', () => {
  width  = window.innerWidth;
  height = window.innerHeight - 52;
  svg.attr('width', width).attr('height', height);
  if (simulation) {
    simulation.force('center', d3.forceCenter(width / 2, height / 2));
    simulation.alpha(0.3).restart();
  }
});

// ── Boot ──────────────────────────────────────────────────────────────────────

loadData();
