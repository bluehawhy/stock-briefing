'use strict';
const $ = id => document.getElementById(id);
const number = value => value == null ? '—' : new Intl.NumberFormat('ko-KR', {maximumFractionDigits: 2}).format(value);
let overview = null, historyCursor = null, historyLoaded = false, selectedDay = null, pollTimer = null;
let historyRequest = 0, pollCount = 0, historyItems = [];
function notice(message) { $('notice').textContent = message; }
async function api(path, options = {}) {
  const response = await fetch('/stock-briefing/api' + path, {
    ...options, credentials: 'same-origin', cache: 'no-store',
    headers: {'X-Dashboard-Request': '1', ...(options.body ? {'Content-Type': 'application/json'} : {})},
    signal: AbortSignal.timeout(45000)
  });
  if (response.status === 401) { window.location.replace('/stock-briefing/login'); throw new Error('로그인이 필요합니다.'); }
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(response.status === 401 ? '인증이 만료되었습니다. 페이지를 다시 열어 로그인하세요.' :
      typeof error.detail === 'string' ? error.detail : '요청을 처리하지 못했습니다. 잠시 후 다시 시도하세요.');
  }
  return response.json();
}
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function showView(view) {
  const titles = {home: '오늘의 시장을 한눈에.', watch: '관심을 기록하고, 흐름을 읽다.', history: '지난 시장의 흐름을 다시.'};
  if (!(view in titles)) view = 'home';
  document.querySelectorAll('.view').forEach(node => { node.hidden = node.id !== view; });
  document.querySelectorAll('nav [data-view]').forEach(node => {
    if (node.dataset.view === view) node.setAttribute('aria-current', 'page');
    else node.removeAttribute('aria-current');
  });
  $('page-title').textContent = titles[view];
  if (view === 'history' && !historyLoaded) loadHistory().catch(error => notice(error.message));
}
function renderWatch() {
  const root = $('watch-list'); root.replaceChildren();
  if (!overview.watchlist.length) {
    root.append(element('p', '아직 관심종목이 없습니다. 첫 종목을 추가해 보세요.', 'empty')); return;
  }
  for (const record of overview.watchlist) {
    const card = element('article', null, 'card stock-card');
    card.addEventListener('click', event => { if (!event.target.closest('button, details')) showStockBriefing(record); });
    const head = element('div', null, 'stock-head'), label = element('div', null, 'stock-label');
    const name = element('button', record.name, 'stock-open'); name.type = 'button'; name.title = record.name + ' 오늘 브리핑 보기';
    name.addEventListener('click', () => showStockBriefing(record));
    label.append(name, element('small', record.symbol));
    const action = {'매수': '매수 검토', '매도': '매도 검토'}[record.action] || record.action;
    let opinion = element('span', action, 'pill');
    if (record.reason) {
      opinion = element('details', null, 'stock-opinion');
      const summary = element('summary', action, 'pill');
      summary.setAttribute('aria-label', action + ' · 분석 사유 보기');
      opinion.append(summary, element('p', record.reason, 'stock-reason'));
    }
    head.append(label, opinion);
    const quote = element('div', null, 'stock-quote');
    quote.append(element('span', record.close == null ? '분석 대기' : number(record.close) + '원', 'price'));
    if (record.daily_return != null) {
      const change = element('span', (record.daily_return > 0 ? '+' : '') + (record.daily_return * 100).toFixed(1) + '%', record.daily_return >= 0 ? 'up' : 'down');
      change.setAttribute('aria-label', '전일 대비 ' + change.textContent);
      quote.append(change);
    }
    const basis = element('span', record.day ? record.day.slice(5) + ' 종가' : '기준일 없음', 'stock-basis');
    basis.title = record.day ? record.day + ' 종가' : '갱신 후 의견 표시';
    basis.setAttribute('aria-label', basis.title);
    quote.append(basis);
    const remove = element('button', '제거', 'remove'); remove.type = 'button';
    remove.setAttribute('aria-label', record.name + ' 관심종목에서 제거');
    remove.addEventListener('click', async () => {
      if (!confirm(record.name + '을(를) 관심종목에서 제거할까요? 과거 기록은 유지됩니다.')) return;
      remove.disabled = true;
      try { const result = await api('/watchlist/' + encodeURIComponent(record.symbol), {method: 'DELETE'}); await loadOverview(); notice(result.message); }
      catch (error) { notice(error.message); }
      finally { remove.disabled = false; }
    });
    head.append(remove); card.append(head, quote); root.append(card);
  }
}
async function showStockBriefing(record) {
  const dialog = $('stock-dialog');
  $('stock-dialog-title').textContent = record.name + ' · 오늘 브리핑';
  $('stock-dialog-body').textContent = '불러오는 중…';
  if (!dialog.open) dialog.showModal();
  try {
    const result = await api('/watchlist/' + encodeURIComponent(record.symbol) + '/today');
    $('stock-dialog-body').textContent = result.text;
  } catch (error) { $('stock-dialog-body').textContent = error.message; }
}
$('stock-dialog-close').addEventListener('click', () => $('stock-dialog').close());
let marketPoints = [];
function drawMarketChart() {
  const canvas = $('market-chart');
  const width = Math.max(200, Math.round(canvas.clientWidth)), height = 150;
  const scale = window.devicePixelRatio || 1;
  canvas.width = width * scale; canvas.height = height * scale;
  const ctx = canvas.getContext('2d'); ctx.scale(scale, scale);
  ctx.clearRect(0, 0, width, height);
  if (marketPoints.length < 2) return;
  const values = marketPoints.map(point => point.close);
  const min = Math.min(...values), max = Math.max(...values), range = max - min || 1;
  const left = 12, right = width - 12, top = 12, bottom = height - 25;
  ctx.strokeStyle = '#245e49'; ctx.lineWidth = 2; ctx.beginPath();
  values.forEach((value, i) => {
    const x = left + (right - left) * i / (values.length - 1);
    const y = bottom - (value - min) / range * (bottom - top);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.fillStyle = '#536e5c'; ctx.font = '11px sans-serif';
  ctx.fillText(marketPoints[0].day, left, height - 5);
  const end = marketPoints[marketPoints.length - 1].day;
  ctx.fillText(end, right - ctx.measureText(end).width, height - 5);
}
async function loadMarketChart() {
  try {
    const result = await api('/market-history');
    marketPoints = result.items;
    $('chart-status').textContent = marketPoints.length ? '최근 ' + marketPoints.length + '거래일 종가 · ' + result.source : '지수 데이터가 없습니다.';
    drawMarketChart();
  } catch (error) { $('chart-status').textContent = '지수 그래프를 불러오지 못했습니다.'; }
}
window.addEventListener('resize', drawMarketChart);
loadMarketChart();
document.querySelectorAll('.watch-metric').forEach(card => card.addEventListener('keydown', event => {
  if ((event.key === 'Enter' || event.key === ' ') && event.target === card) { event.preventDefault(); showView('watch'); }
}));
function schedulePoll() {
  clearTimeout(pollTimer);
  const busy = overview?.job && ['queued', 'running'].includes(overview.job.status);
  $('refresh').disabled = !!busy;
  $('refresh').textContent = busy ? '갱신 진행 중…' : '브리핑 갱신 ↗';
  if (busy && pollCount < 720) pollTimer = setTimeout(async () => {
    pollCount++;
    try { await loadOverview(); }
    catch (error) { notice(error.message); $('refresh').disabled = false; }
  }, 10000);
  else if (busy) notice('갱신이 오래 걸리고 있습니다. 페이지를 다시 열어 상태를 확인하세요.');
}
async function loadOverview() {
  overview = await api('/overview');
  $('watch-count').replaceChildren(document.createTextNode(String(overview.watchlist.length)), element('small', '종목'));
  $('latest-day').textContent = overview.latest?.day || '기록 없음';
  $('briefing').textContent = overview.latest?.body || '아직 저장된 브리핑이 없습니다. 첫 브리핑을 갱신해 보세요.';
  const statuses = {queued: '갱신 대기 중', running: '브리핑 분석 중', done: '최근 갱신 완료', failed: '최근 갱신 실패 · 서버 로그를 확인하세요'};
  $('job-state').textContent = statuses[overview.job?.status] || '갱신 요청 이력 없음';
  const m = overview.market;
  $('kospi').textContent = m ? number(m.close) : '—';
  $('phase').textContent = m?.phase || '분석 대기';
  $('market-basis').textContent = m ? m.day + ' 종가 · 저장된 코스피 분석' : '브리핑 생성 후 코스피 분석을 표시합니다.';
  $('market-detail').textContent = m ? '20일선 ' + number(m.ma20) + ' / 60일선 ' + number(m.ma60) + ' · K ' + number(m.k) + ' / D ' + number(m.d) : '';
  renderWatch(); schedulePoll();
}
function historyDayOffset(day, endDay) {
  return Math.round((Date.parse(day + 'T00:00:00Z') - Date.parse(endDay + 'T00:00:00Z')) / 86400000) + 29;
}
function historyGraph(group, endDay) {
  const ns = 'http://www.w3.org/2000/svg';
  const chart = document.createElementNS(ns, 'svg');
  chart.setAttribute('viewBox', '0 0 600 200');
  chart.setAttribute('role', 'img');
  chart.setAttribute('aria-label', group.name + ' 최근 30일 매매 점수 추이');
  const ordered = [...group.rows].sort((a, b) => a.day.localeCompare(b.day));
  const valid = ordered.filter(row => typeof row.score === 'number' && Number.isFinite(row.score));
  const max = Math.max(7, ...valid.map(row => Math.abs(row.score)));
  const x = index => 42 + index * 540 / 29;
  const y = score => 90 - score / max * 70;
  function svg(tag, attrs, parent = chart) {
    const node = document.createElementNS(ns, tag);
    Object.entries(attrs).forEach(([key, value]) => node.setAttribute(key, value));
    parent.appendChild(node); return node;
  }
  for (const score of [max, 0, -max]) {
    const yy = y(score);
    svg('line', {x1: 42, y1: yy, x2: 582, y2: yy, class: score === 0 ? 'history-zero' : 'history-grid'});
    const label = svg('text', {x: 35, y: yy + 4, 'text-anchor': 'end', class: 'history-axis'});
    label.textContent = score > 0 ? '+' + score : String(score);
  }
  const start = new Date(Date.parse(endDay + 'T00:00:00Z') - 29 * 86400000).toISOString().slice(0, 10);
  for (const [day, xx, anchor] of [[start, 42, 'start'], [endDay, 582, 'end']]) {
    const label = svg('text', {x: xx, y: 190, 'text-anchor': anchor, class: 'history-axis'});
    label.textContent = day.slice(5);
  }
  const byDay = new Map(ordered.map(row => [row.day, row]));
  let points = [];
  function flush() {
    if (points.length > 1) svg('polyline', {points: points.join(' '), class: 'history-line'});
    points = [];
  }
  for (let index = 0; index < 30; index++) {
    const day = new Date(Date.parse(start + 'T00:00:00Z') + index * 86400000).toISOString().slice(0, 10);
    const row = byDay.get(day);
    if (!row || typeof row.score !== 'number' || !Number.isFinite(row.score)) { flush(); continue; }
    points.push(x(index) + ',' + y(row.score));
  }
  flush();
  for (const row of valid) {
    const index = historyDayOffset(row.day, endDay);
    if (index < 0 || index > 29) continue;
    const detail = row.day + ' · ' + row.action + ' · ' + (row.score > 0 ? '+' : '') + row.score + '점';
    const point = svg('circle', {cx: x(index), cy: y(row.score), r: 5, tabindex: 0, class: 'history-point', 'aria-label': detail});
    const title = svg('title', {}, point); title.textContent = detail;
    const show = () => { info.textContent = detail; };
    point.addEventListener('click', show); point.addEventListener('focus', show);
  }
  const wrapper = element('div', null, 'history-chart');
  const info = element('p', valid.length ? '점을 누르면 해당 날짜와 의견을 볼 수 있습니다.' : '점수 기록이 없습니다.', 'muted');
  wrapper.append(chart, info);
  return wrapper;
}
function renderHistory() {
  const root = $('history-list'); root.replaceChildren();
  const groups = new Map();
  const endDay = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date());
  for (const day of historyItems) for (const entry of day.entries) {
    const key = entry.section + ':' + entry.symbol;
    if (!groups.has(key)) groups.set(key, {name: entry.name, section: entry.section, rows: []});
    groups.get(key).rows.push({day: day.day, ...entry});
  }
  for (const group of groups.values()) {
    const card = element('article', null, 'card history-day');
    card.append(element('h2', group.name + ' · ' + group.section));
    card.append(historyGraph(group, endDay));
    root.append(card);
  }
  if (!groups.size) root.append(element('p', '최근 30일에 표시할 종목별 의견이 없습니다.', 'muted'));
  if (historyItems.some(item => !item.snapshot_available))
    root.append(element('p', '일부 날짜는 종목별 기록이 없습니다.', 'muted'));
}
async function loadHistory() {
  const result = await api('/history?days=30');
  historyItems = result.items;
  renderHistory(); historyLoaded = true;
}
document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => showView(button.dataset.view)));

$('refresh').addEventListener('click', async () => {
  $('refresh').disabled = true;
  try { const result = await api('/refresh', {method: 'POST'}); pollCount = 0; historyLoaded = false; notice(result.message + ' 완료까지 이 화면에서 기다릴 수 있습니다.'); await loadOverview(); }
  catch (error) { notice(error.message); $('refresh').disabled = false; }
});
$('watch-form').addEventListener('submit', async event => {
  event.preventDefault(); const button = event.currentTarget.querySelector('button');
  const query = $('query').value.trim(); if (!query) return;
  button.disabled = true; notice('종목을 확인하고 있습니다…');
  try { const result = await api('/watchlist', {method: 'POST', body: JSON.stringify({query})}); $('query').value = ''; await loadOverview(); notice(result.name + ' 추가 완료. 브리핑 갱신 후 최신 의견을 볼 수 있습니다.'); }
  catch (error) { notice(error.message); }
  finally { button.disabled = false; }
});
$('today').textContent = new Intl.DateTimeFormat('ko-KR', {timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric', weekday: 'long'}).format(new Date()) + ' · DAILY NOTE';
loadOverview().then(() => notice('저장된 최신 분석입니다. 새 분석은 브리핑 갱신으로 요청하세요.')).catch(error => notice(error.message));

$('logout').addEventListener('click', async () => {
  try {
    const response = await fetch('/stock-briefing/api/logout', {method: 'POST', credentials: 'same-origin', headers: {'X-Dashboard-Request': '1'}});
    if (!response.ok) throw new Error('로그아웃하지 못했습니다. 다시 시도하세요.');
    window.location.replace('/stock-briefing/login');
  } catch (error) { notice(error.message); }
});
