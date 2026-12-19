/* 주식·환율 대시보드 프론트엔드 */
(() => {
  'use strict';

  const MARKET_LABEL = { domestic: '국내주식', overseas: '해외주식' };
  const DEFAULT_CATEGORIES = {
    domestic: ['배당', '금융', '일상', '반도체', '제약', '기타'],
    overseas: ['배당', '컨텐츠', '금융', '일상', '중국', '일본'],
  };
  const LS_KEY = 'stock-dashboard:custom:v1';
  const UP = '#e5484d', DOWN = '#2563eb', FLAT = '#64748b';
  const REER_COLORS = { kr: '#e5484d', us: '#2563eb', jp: '#16a34a', cn: '#f59e0b', ea: '#8b5cf6' };

  const state = {
    stocksDoc: null,
    macro: null,
    custom: [],
    detail: null,       // { type: 'default' | 'custom', id }
    detailDoc: null,
    finMode: 'annual',
    activeTab: 'stocks',
    stockCache: new Map(),
    detailCharts: [],
    macroCharts: [],
    addPreset: null,
    svgSeq: 0,
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // ---------------------------------------------------------------- 포맷터
  function fmtNum(v, digits = 2) {
    if (v == null || !isFinite(v)) return '-';
    return Number(v).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: digits });
  }
  function fmtPrice(v, cur) {
    if (v == null || !isFinite(v)) return '-';
    if (cur === 'KRW') return Math.round(v).toLocaleString('ko-KR') + '원';
    const sym = { USD: '$', HKD: 'HK$', JPY: '¥', CNY: '¥', EUR: '€', GBP: '£' }[cur] || '';
    const d = (cur === 'JPY' || cur === 'USD' && Math.abs(v) < 10) ? 3 : 2;
    return sym + Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: Math.max(2, d) });
  }
  function fmtSignedPrice(v, cur) {
    if (v == null || !isFinite(v)) return '-';
    const abs = fmtPrice(Math.abs(v), cur);
    return (v > 0 ? '+' : v < 0 ? '-' : '') + abs;
  }
  function fmtPerShare(v, cur) {
    if (v == null || !isFinite(v)) return '-';
    if (cur === 'KRW') return fmtNum(v, Math.abs(v) >= 100 ? 0 : 2) + '원';
    return cur + ' ' + fmtNum(v, 2);
  }
  function fmtMoney(v, cur) {
    if (v == null || !isFinite(v)) return '-';
    const a = Math.abs(v);
    if (cur === 'KRW') {
      if (a >= 1e12) return fmtNum(v / 1e12, 2) + '조';
      if (a >= 1e8) return fmtNum(v / 1e8, 0) + '억';
      return fmtNum(v, 0) + '원';
    }
    if (a >= 1e9) return fmtNum(v / 1e9, 2) + 'B';
    if (a >= 1e6) return fmtNum(v / 1e6, 1) + 'M';
    return fmtNum(v, 1);
  }
  function fmtDateKST(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d)) return iso;
    const parts = new Intl.DateTimeFormat('ko-KR', {
      timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(d);
    const get = t => (parts.find(p => p.type === t) || {}).value || '';
    return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
  }
  function chgInfo(change, pct) {
    if (change == null && pct == null) return { cls: 'flat', arrow: '', text: '-' };
    const v = change != null ? change : pct;
    const cls = v > 0 ? 'up' : v < 0 ? 'down' : 'flat';
    const arrow = v > 0 ? '▲' : v < 0 ? '▼' : '–';
    return { cls, arrow };
  }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => t.classList.remove('show'), 2400);
  }

  async function fetchJSON(url, bust) {
    const u = bust ? `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}` : url;
    const res = await fetch(u, { cache: 'no-store' });
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    return res.json();
  }

  // ---------------------------------------------------------------- 수동 새로고침
  let refreshing = false;
  async function refreshData() {
    if (refreshing) return;
    refreshing = true;
    const btn = $('#btnRefresh');
    const orig = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
      btn.innerHTML = '<span class="ric spin" aria-hidden="true">↻</span> 불러오는 중…';
    }
    const stamp = () => {
      const d = new Date();
      const p = n => String(n).padStart(2, '0');
      return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    };
    try {
      const [sd, mc] = await Promise.all([
        fetchJSON('data/stocks.json', true),
        fetchJSON('data/macro.json', true),
      ]);
      state.stocksDoc = sd;
      state.macro = mc;
      state.stockCache.clear();
      if (state.detail && state.detail.type === 'default') {
        const doc = await fetchJSON(`data/stocks/${encodeURIComponent(state.detail.id)}.json`, true);
        state.stockCache.set(state.detail.id, doc);
        state.detailDoc = doc;
      }
      renderUpdatedAt();
      if (state.activeTab === 'macro') {
        renderMacro();
      } else if (state.detail) {
        if (state.detail.type === 'default' && state.detailDoc) renderDetailDefault(state.detailDoc);
        else if (state.detail.type === 'custom') renderDetailCustom(findStock('custom', state.detail.id));
      } else {
        renderStockGroups();
      }
      toast(`최신 데이터로 새로고침했습니다 (${stamp()})`);
    } catch (e) {
      toast('새로고침 실패: ' + (e.message || e));
    } finally {
      refreshing = false;
      if (btn) {
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
        btn.innerHTML = orig;
      }
    }
  }

  // ---------------------------------------------------------------- localStorage
  function loadCustom() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      state.custom = Array.isArray(arr) ? arr.filter(validCustom) : [];
    } catch (e) { state.custom = []; }
  }
  function saveCustom() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(state.custom)); } catch (e) { /* ignore */ }
  }
  function validCustom(c) {
    return c && typeof c.name === 'string' && typeof c.ticker === 'string' &&
      (c.market === 'domestic' || c.market === 'overseas') && typeof c.category === 'string';
  }

  function allStocks() {
    const base = (state.stocksDoc?.stocks || []).map(s => ({ ...s, type: 'default' }));
    const custom = state.custom.map(c => ({ ...c, type: 'custom' }));
    return [...base, ...custom];
  }
  function findStock(type, id) {
    if (type === 'default') return (state.stocksDoc?.stocks || []).find(s => s.id === id);
    return state.custom.find(c => c.id === id);
  }

  // ---------------------------------------------------------------- 상단/탭
  function renderUpdatedAt() {
    const up = state.stocksDoc?.updated_at || state.macro?.updated_at;
    $('#updatedAt').textContent = up ? `데이터 갱신 ${fmtDateKST(up)} KST` : '데이터 갱신 시각 없음';
  }

  function switchTab(tab) {
    state.activeTab = tab;
    $$('.tab').forEach(b => {
      const on = b.dataset.tab === tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $('#viewStocks').classList.toggle('active', tab === 'stocks');
    $('#viewMacro').classList.toggle('active', tab === 'macro');
    if (tab === 'macro') {
      renderMacro();
    } else if (state.detail) {
      if (state.detail.type === 'default' && state.detailDoc) renderDetailDefault(state.detailDoc);
      else if (state.detail.type === 'custom') renderDetailCustom(findStock('custom', state.detail.id));
    }
  }

  // ---------------------------------------------------------------- 종목 목록
  function sparkSvg(vals, color) {
    if (!vals || vals.length < 2) return '';
    const W = 200, H = 30, pad = 2;
    const min = Math.min(...vals), max = Math.max(...vals);
    const span = (max - min) || 1;
    const pts = vals.map((v, i) => {
      const x = pad + (i / (vals.length - 1)) * (W - pad * 2);
      const y = H - pad - ((v - min) / span) * (H - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1.8" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
  }

  function cardHTML(s) {
    const isCustom = s.type === 'custom';
    const price = s.price || {};
    const cur = s.currency || price.currency || 'KRW';
    const hasPrice = price.last != null;
    const ci = chgInfo(price.change, price.pct);
    const chgText = hasPrice
      ? `${ci.arrow} ${fmtPrice(Math.abs(price.change), cur)} (${price.pct != null ? (price.pct > 0 ? '+' : '') + price.pct.toFixed(2) + '%' : '-'})`
      : (isCustom ? '시세 데이터 없음' : '-');
    const sparkColor = (price.pct != null && price.pct < 0) ? DOWN : UP;
    return `
      <article class="stock-card" tabindex="0" role="button" data-type="${s.type}" data-id="${esc(s.id)}" aria-label="${esc(s.name)} 상세 보기">
        <div class="card-top">
          <span class="badge ${isCustom ? 'custom' : ''}">${esc(s.category || '기타')}${isCustom ? ' · 직접 추가' : ''}</span>
          ${isCustom ? `<button class="remove-btn" data-remove="${esc(s.id)}" title="종목 삭제" aria-label="${esc(s.name)} 삭제">✕</button>` : ''}
        </div>
        <h3>${esc(s.name)}</h3>
        <p class="ticker">${esc(s.ticker)}${s.exchange ? ' · ' + esc(s.exchange) : ''}</p>
        <div class="price-row">
          <span class="price">${hasPrice ? fmtPrice(price.last, cur) : '—'}</span>
          <span class="chg ${ci.cls}">${hasPrice || isCustom ? chgText : ''}</span>
        </div>
        <div class="spark">${hasPrice ? sparkSvg(s.spark, sparkColor) : ''}</div>
        <p class="asof">${hasPrice && price.date ? price.date + ' 종가 기준' : (isCustom ? '상세에서 차트 확인' : '')}</p>
      </article>`;
  }

  function renderStockGroups() {
    const cats = state.stocksDoc?.categories || DEFAULT_CATEGORIES;
    const stocks = allStocks();
    const wrap = $('#stockGroups');
    let html = '';
    for (const market of ['domestic', 'overseas']) {
      const list = stocks.filter(s => s.market === market);
      html += `<section class="market-section">
        <h3 class="market-title"><span class="dot"></span>${MARKET_LABEL[market]}<span class="cnt">${list.length}종목</span></h3>`;
      for (const cat of (cats[market] || [])) {
        const inCat = list.filter(s => s.category === cat);
        html += `<div class="cat-block">
          <div class="cat-head">
            <span class="cat-name">${esc(cat)}</span>
            <span class="cat-count">${inCat.length}</span>
            <button class="cat-add" data-add-market="${market}" data-add-category="${esc(cat)}">＋ 추가</button>
          </div>
          ${inCat.length
            ? `<div class="card-grid">${inCat.map(cardHTML).join('')}</div>`
            : `<div class="cat-empty">아직 종목이 없습니다. <b>＋ 추가</b>로 이 카테고리에 종목을 넣어 보세요.</div>`}
        </div>`;
      }
      // 정의되지 않은 카테고리(가져온 JSON 등)도 표시
      const extraCats = [...new Set(list.map(s => s.category).filter(c => !(cats[market] || []).includes(c)))];
      for (const cat of extraCats) {
        const inCat = list.filter(s => s.category === cat);
        html += `<div class="cat-block">
          <div class="cat-head"><span class="cat-name">${esc(cat)}</span><span class="cat-count">${inCat.length}</span></div>
          <div class="card-grid">${inCat.map(cardHTML).join('')}</div>
        </div>`;
      }
      html += '</section>';
    }
    wrap.innerHTML = html;
  }

  // ---------------------------------------------------------------- 상세 화면
  function destroyCharts(list) {
    for (const c of list) { try { c.remove(); } catch (e) { /* ignore */ } }
    list.length = 0;
  }

  async function openDetail(type, id) {
    state.detail = { type, id };
    state.finMode = 'annual';
    $('#stockListView').classList.add('hidden');
    const dv = $('#detailView');
    dv.classList.remove('hidden');
    window.scrollTo({ top: 0, behavior: 'auto' });

    if (type === 'custom') {
      const c = findStock('custom', id);
      if (!c) { closeDetail(); return; }
      renderDetailCustom(c);
      return;
    }
    dv.innerHTML = `<div class="panel"><p class="muted">데이터를 불러오는 중…</p></div>`;
    try {
      let doc = state.stockCache.get(id);
      if (!doc) {
        doc = await fetchJSON(`data/stocks/${encodeURIComponent(id)}.json`);
        state.stockCache.set(id, doc);
      }
      state.detailDoc = doc;
      renderDetailDefault(doc);
    } catch (e) {
      dv.innerHTML = `<div class="detail-head"><button class="btn ghost" id="btnBack">← 목록으로</button></div>
        <div class="panel"><p>종목 데이터를 불러오지 못했습니다. (<code>${esc(String(e.message || e))}</code>)</p></div>`;
      const b = $('#btnBack'); if (b) b.onclick = closeDetail;
    }
  }

  function closeDetail() {
    state.detail = null;
    state.detailDoc = null;
    destroyCharts(state.detailCharts);
    $('#detailView').classList.add('hidden');
    $('#detailView').innerHTML = '';
    $('#stockListView').classList.remove('hidden');
    renderStockGroups();
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function renderDetailDefault(doc) {
    const dv = $('#detailView');
    destroyCharts(state.detailCharts);
    const cur = doc.currency || 'KRW';
    const finCur = doc.financial_currency || cur;
    const p = doc.price || {};
    const ci = chgInfo(p.change, p.pct);
    const chgText = p.last != null
      ? `${ci.arrow} ${fmtPrice(Math.abs(p.change), cur)} (${p.pct != null ? (p.pct > 0 ? '+' : '') + p.pct.toFixed(2) + '%' : '-'})`
      : '-';
    const chgCls = ci.cls;

    dv.innerHTML = `
      <div class="detail-head">
        <button class="btn ghost" id="btnBack">← 목록으로</button>
        <div class="detail-title">
          <h2>${esc(doc.name)}</h2>
          <div class="sub">${esc(doc.ticker)} · ${esc(doc.exchange)} · ${MARKET_LABEL[doc.market] || doc.market} · ${esc(doc.category)}${doc.name_en ? ' · ' + esc(doc.name_en) : ''}</div>
        </div>
      </div>

      <div class="price-panel">
        <div class="big-price">${fmtPrice(p.last, cur)}</div>
        <div class="chg ${ci.cls}">${chgText}</div>
        <div class="meta">
          <div>최근 거래일 <b>${esc(p.date || '-')}</b> · 통화 ${esc(cur)}</div>
          <div>전일 종가 ${fmtPrice(p.prev, cur)} · 시세 출처 ${esc(p.source || 'Yahoo Finance')}</div>
        </div>
      </div>

      <section class="panel">
        <div class="panel-head">
          <h3>3년 일봉 차트</h3>
          <span class="sub">${esc(doc.chart_range?.from || '')} ~ ${esc(doc.chart_range?.to || '')} · 일별 OHLC·거래량</span>
        </div>
        <div id="candleChart" class="chart-lg"></div>
        <div id="candleLegend" class="legend muted">차트 위를 움직여 해당 날짜의 시가·고가·저가·종가·거래량을 확인하세요.</div>
      </section>

      <section class="panel">
        <div class="panel-head">
          <h3>5개년 재무지표</h3>
          <div class="seg" id="finToggle" role="tablist" aria-label="연간·분기 전환">
            <button type="button" data-mode="annual" role="tab">연간</button>
            <button type="button" data-mode="quarterly" role="tab">분기</button>
          </div>
        </div>
        <div id="finBody"></div>
      </section>
    `;
    $('#btnBack').onclick = closeDetail;
    buildCandleChart($('#candleChart'), doc.ohlcv, cur);
    $$('#finToggle button').forEach(b => {
      b.classList.toggle('active', b.dataset.mode === state.finMode);
      b.onclick = () => {
        state.finMode = b.dataset.mode;
        $$('#finToggle button').forEach(x => x.classList.toggle('active', x === b));
        renderFinancials(doc);
      };
    });
    renderFinancials(doc);
  }

  function buildCandleChart(el, ohlcv, cur) {
    if (!el || !ohlcv || !ohlcv.dates || !ohlcv.dates.length) return;
    const LWC = window.LightweightCharts;
    if (!LWC) { el.innerHTML = '<p class="muted">차트 라이브러리를 불러오지 못했습니다.</p>'; return; }
    const chart = LWC.createChart(el, {
      autoSize: true,
      layout: { background: { color: '#ffffff' }, textColor: '#64748b', fontSize: 11 },
      grid: { vertLines: { color: '#eef2f7' }, horzLines: { color: '#eef2f7' } },
      rightPriceScale: { borderColor: '#e2e8f0' },
      timeScale: { borderColor: '#e2e8f0', rightOffset: 4, fixLeftEdge: true },
      crosshair: { mode: 1 },
      localization: { locale: 'ko-KR' },
    });
    const candle = chart.addCandlestickSeries({
      upColor: UP, downColor: DOWN, borderUpColor: UP, borderDownColor: DOWN,
      wickUpColor: UP, wickDownColor: DOWN,
      priceFormat: { type: 'price', precision: cur === 'KRW' ? 0 : 2, minMove: cur === 'KRW' ? 1 : 0.01 },
    });
    const candles = [];
    const volumes = [];
    let prevClose = null;
    for (let i = 0; i < ohlcv.dates.length; i++) {
      const d = ohlcv.dates[i];
      const o = ohlcv.open[i], h = ohlcv.high[i], l = ohlcv.low[i], c = ohlcv.close[i];
      candles.push({ time: d, open: o, high: h, low: l, close: c });
      const upBar = prevClose == null ? c >= o : c >= prevClose;
      volumes.push({ time: d, value: ohlcv.volume[i] || 0, color: upBar ? 'rgba(229,72,77,0.28)' : 'rgba(37,99,235,0.28)' });
      prevClose = c;
    }
    candle.setData(candles);
    candle.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.10 } });
    // 거래량은 메인 가격축과 분리된 오버레이 스케일(축에 숫자 안 보임)을 쓰고 차트 하단에 겹쳐 그린다
    const vol = chart.addHistogramSeries({ priceFormat: { type: 'volume' }, priceScaleId: '', lastValueVisible: false, priceLineVisible: false });
    vol.setData(volumes);
    vol.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    chart.timeScale().fitContent();

    const legend = $('#candleLegend');
    const last = candles[candles.length - 1];
    const fmtOHLC = v => cur === 'KRW' ? fmtNum(v, 0) + '원' : fmtPrice(v, cur);
    const setLegend = (bar, v) => {
      if (!bar) { legend.textContent = '차트 위를 움직여 해당 날짜의 시가·고가·저가·종가·거래량을 확인하세요.'; return; }
      legend.innerHTML = `<b>${bar.time}</b> · 시가 ${fmtOHLC(bar.open)} · 고가 ${fmtOHLC(bar.high)} · 저가 ${fmtOHLC(bar.low)} · 종가 <b>${fmtOHLC(bar.close)}</b> · 거래량 ${fmtNum(v || 0, 0)}`;
    };
    setLegend(last, ohlcv.volume[ohlcv.dates.length - 1]);
    chart.subscribeCrosshairMove(param => {
      if (!param || !param.time || !param.seriesData) { setLegend(last, ohlcv.volume[ohlcv.dates.length - 1]); return; }
      const bar = param.seriesData.get(candle);
      const v = param.seriesData.get(vol);
      if (bar) setLegend(bar, v ? v.value : 0); else setLegend(last, ohlcv.volume[ohlcv.dates.length - 1]);
    });
    state.detailCharts.push(chart);
  }

  // ---------------------------------------------------------------- 재무 표 + 미니 차트
  function renderFinancials(doc) {
    const body = $('#finBody');
    if (!body) return;
    const fin = doc.financials || {};
    const mode = state.finMode;
    const periods = (fin[mode] || []).slice().sort((a, b) => (a.date < b.date ? -1 : 1)); // 오래된→최신
    const cur = doc.currency || 'KRW';
    const finCur = doc.financial_currency || cur;

    if (!periods.length) {
      const msg = (mode === 'quarterly' && fin.quarterly_note) ? fin.quarterly_note :
        (mode === 'quarterly' ? '분기 재무 데이터가 없습니다.' : '연간 재무 데이터가 없습니다.');
      body.innerHTML = `<div class="mini-empty">${esc(msg)}</div>${notesHTML(fin, doc)}`;
      return;
    }

    const latestFirst = periods.slice().reverse();
    const fmtCell = (v, fn) => v == null ? '<td class="na">-</td>' : `<td>${fn(v)}</td>`;
    const rowsHtml = latestFirst.map((p, idx) => {
      const cls = idx === 0 ? 'latest' : '';
      const epsCls = (p.eps != null && p.eps < 0) ? ' class="neg"' : '';
      const opCls = (p.opMargin != null && p.opMargin < 0) ? ' class="neg"' : '';
      return `<tr class="${cls}">
        <td title="${esc(p.date || '')}">${esc(p.label || p.date)}</td>
        ${p.revenue == null ? '<td class="na">-</td>' : `<td>${fmtMoney(p.revenue, finCur)}</td>`}
        ${p.opIncome == null ? '<td class="na">-</td>' : `<td>${fmtMoney(p.opIncome, finCur)}</td>`}
        ${p.opMargin == null ? '<td class="na">-</td>' : `<td${opCls}>${fmtNum(p.opMargin, 2)}%</td>`}
        ${p.per == null ? '<td class="na">-</td>' : `<td>${fmtNum(p.per, 2)}배</td>`}
        ${p.pbr == null ? '<td class="na">-</td>' : `<td>${fmtNum(p.pbr, 2)}배</td>`}
        ${p.eps == null ? '<td class="na">-</td>' : `<td${epsCls}>${fmtPerShare(p.eps, finCur)}</td>`}
        ${p.bps == null ? '<td class="na">-</td>' : `<td>${fmtPerShare(p.bps, finCur)}</td>`}
        ${p.dps == null ? '<td class="na">-</td>' : `<td>${fmtPerShare(p.dps, cur)}</td>`}
        ${p.dividendYield == null ? '<td class="na">-</td>' : `<td>${fmtNum(p.dividendYield, 2)}%</td>`}
      </tr>`;
    }).join('');

    const unitNote = finCur === 'KRW'
      ? '매출액·영업이익은 조/억 원 단위로 표시'
      : `매출액·영업이익은 보고통화(${finCur}) 기준(십억 B / 백만 M)`;
    const curNote = finCur === cur ? '' : ` · EPS·BPS는 보고통화(${finCur}), DPS·배당수익률은 거래통화(${cur}) 기준`;

    body.innerHTML = `
      <p class="fin-meta">${mode === 'annual' ? '최근 5개 사업연도' : (periods.length + '개 분기')} · 최신 기간이 맨 위 · ${unitNote}${curNote}</p>
      <div class="table-scroll">
        <table class="fin">
          <thead><tr>
            <th>기간</th><th>매출액</th><th>영업이익</th><th>영업이익률</th><th>PER</th><th>PBR</th>
            <th>EPS</th><th>BPS</th><th>DPS</th><th>배당수익률</th>
          </tr></thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
      <p class="table-caption">'-'는 해당 기간 데이터가 공개 소스에 없음을 뜻합니다. PER·PBR이 빈 값인 기간은 적자 등으로 계산할 수 없는 경우입니다.</p>
      <div class="fin-charts" id="finCharts"></div>
      ${notesHTML(fin, doc)}
    `;

    const chartWrap = $('#finCharts');
    const cards = [
      { key: 'per', title: 'PER (배)', fmt: v => fmtNum(v, 2) + '배', get: p => p.per },
      { key: 'pbr', title: 'PBR (배)', fmt: v => fmtNum(v, 2) + '배', get: p => p.pbr },
      { key: 'opm', title: '영업이익률 (%)', fmt: v => fmtNum(v, 2) + '%', get: p => p.opMargin },
      { key: 'yld', title: '배당수익률 (%)', fmt: v => fmtNum(v, 2) + '%', get: p => p.dividendYield },
      { key: 'dps', title: '주당배당금 (DPS)', fmt: v => fmtPerShare(v, cur), get: p => p.dps, bar: true },
    ];
    chartWrap.innerHTML = cards.map(c => `<div class="mini-card" data-chart="${c.key}"></div>`).join('');
    for (const c of cards) {
      const el = chartWrap.querySelector(`[data-chart="${c.key}"]`);
      const pts = periods.map(p => ({ label: p.label || p.date, v: c.get(p) }));
      el.innerHTML = miniChartHTML(c.title, pts, c.fmt, c.bar);
    }
  }

  function notesHTML(fin, doc) {
    const notes = fin.notes || [];
    const src = fin.sources && fin.sources.length ? fin.sources.join(' · ') : '';
    return `<div class="notes">
      ${src ? `<div><span class="src">데이터 출처</span> ${esc(src)}</div>` : ''}
      ${notes.length ? `<ul>${notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    </div>`;
  }

  // --- SVG 미니 차트 (라인/막대) -----------------------------------------
  function miniChartHTML(title, points, fmt, isBar) {
    const valid = points.filter(p => p.v != null && isFinite(p.v));
    const latest = points.length ? points[points.length - 1] : null;
    const head = `<div class="mini-head"><span class="mini-title">${esc(title)}</span><span class="mini-val">${latest && latest.v != null ? esc(fmt(latest.v)) : '-'}</span></div>`;
    if (valid.length === 0) {
      return head + `<div class="mini-empty">데이터 없음</div>`;
    }
    const W = 320, H = 150, padL = 46, padR = 10, padT = 12, padB = 22;
    const n = points.length;
    const vals = valid.map(p => p.v);
    let min = Math.min(...vals), max = Math.max(...vals);
    if (min === max) { const d = Math.abs(min) * 0.1 || 1; min -= d; max += d; }
    const span = max - min;
    let lo = min - span * 0.1, hi = max + span * 0.1;
    if (min >= 0) lo = Math.max(0, lo);
    if (isBar) { lo = Math.min(0, lo); }
    const xAt = i => padL + (n <= 1 ? (W - padL - padR) / 2 : (i / (n - 1)) * (W - padL - padR));
    const yAt = v => padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB);
    const id = 'g' + (++state.svgSeq);
    const color = '#2563eb';
    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)} 추이" xmlns="http://www.w3.org/2000/svg">
      <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${color}" stop-opacity="0.22"/><stop offset="100%" stop-color="${color}" stop-opacity="0"/>
      </linearGradient></defs>`;

    // y 눈금 3개
    for (const frac of [0, 0.5, 1]) {
      const v = lo + (hi - lo) * (1 - frac);
      const y = yAt(v);
      svg += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="#eef2f7" stroke-width="1"/>`;
      svg += `<text x="${padL - 5}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="9.5" fill="#94a3b8">${esc(fmt(v))}</text>`;
    }
    if (lo < 0 && hi > 0) {
      const y0 = yAt(0);
      svg += `<line x1="${padL}" y1="${y0.toFixed(1)}" x2="${W - padR}" y2="${y0.toFixed(1)}" stroke="#cbd5e1" stroke-dasharray="3 3" stroke-width="1"/>`;
    }

    if (isBar) {
      const step = n > 1 ? (W - padL - padR) / (n - 1) : (W - padL - padR);
      const bw = Math.max(4, Math.min(18, step * 0.55));
      const y0 = yAt(Math.max(0, lo));
      points.forEach((p, i) => {
        if (p.v == null || !isFinite(p.v)) return;
        const x = xAt(i), yv = yAt(p.v);
        const top = Math.min(yv, y0), hgt = Math.max(1, Math.abs(yv - y0));
        svg += `<rect x="${(x - bw / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${hgt.toFixed(1)}" rx="1.5" fill="${p.v >= 0 ? 'rgba(37,99,235,0.55)' : 'rgba(229,72,77,0.55)'}"><title>${esc(p.label)}: ${esc(fmt(p.v))}</title></rect>`;
      });
    } else {
      // null 구간에서 선을 끊는 path
      let linePath = '', areaPath = '', seg = [];
      const flush = () => {
        if (!seg.length) return;
        const pts = seg.map(s => `${xAt(s.i).toFixed(1)},${yAt(s.v).toFixed(1)}`);
        linePath += `M${pts.join(' L')}`;
        areaPath += `M${xAt(seg[0].i).toFixed(1)},${yAt(0 * 0 + Math.max(lo, Math.min(hi, 0))).toFixed(1)} L${pts.join(' L')} L${xAt(seg[seg.length - 1].i).toFixed(1)},${yAt(Math.max(lo, Math.min(hi, 0))).toFixed(1)} Z`;
        seg = [];
      };
      points.forEach((p, i) => {
        if (p.v == null || !isFinite(p.v)) { flush(); return; }
        seg.push({ i, v: p.v });
      });
      flush();
      const baseVal = (lo < 0 && hi > 0) ? 0 : lo;
      // area는 다시 계산(기준선 baseVal)
      let area2 = '', seg2 = [];
      const flush2 = () => {
        if (!seg2.length) return;
        const pts = seg2.map(s => `${xAt(s.i).toFixed(1)},${yAt(s.v).toFixed(1)}`);
        area2 += `M${xAt(seg2[0].i).toFixed(1)},${yAt(baseVal).toFixed(1)} L${pts.join(' L')} L${xAt(seg2[seg2.length - 1].i).toFixed(1)},${yAt(baseVal).toFixed(1)} Z`;
        seg2 = [];
      };
      points.forEach((p, i) => {
        if (p.v == null || !isFinite(p.v)) { flush2(); return; }
        seg2.push({ i, v: p.v });
      });
      flush2();
      if (area2) svg += `<path d="${area2}" fill="url(#${id})"/>`;
      if (linePath) svg += `<path d="${linePath}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
      points.forEach((p, i) => {
        if (p.v == null || !isFinite(p.v)) return;
        const isLast = i === n - 1 || (i < n - 1 && points.slice(i + 1).every(x => x.v == null));
        svg += `<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(p.v).toFixed(1)}" r="${isLast ? 3.4 : 2.2}" fill="#fff" stroke="${color}" stroke-width="1.8"><title>${esc(p.label)}: ${esc(fmt(p.v))}</title></circle>`;
      });
    }

    // x축 라벨 (처음/가운데/마지막)
    const idxs = n <= 3 ? points.map((_, i) => i) : [...new Set([0, Math.floor((n - 1) / 2), n - 1])];
    for (const i of idxs) {
      const anchor = i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle';
      svg += `<text x="${xAt(i).toFixed(1)}" y="${H - 5}" text-anchor="${anchor}" font-size="9.5" fill="#94a3b8">${esc(points[i].label)}</text>`;
    }
    svg += '</svg>';
    return head + svg;
  }

  // ---------------------------------------------------------------- 사용자 추가 종목 상세
  function tvSymbol(c) {
    const t = String(c.ticker || '').trim().toUpperCase();
    let m;
    if (/^\d{6}\.(KS|KQ)$/.test(t)) return (t.endsWith('.KS') ? 'KRX:' : 'KOSDAQ:') + t.slice(0, 6);
    if (/^\d{6}$/.test(t)) return (c.exchange === 'KOSDAQ' ? 'KOSDAQ:' : 'KRX:') + t;
    if ((m = t.match(/^0*(\d{1,4})\.HK$/))) return 'HKEX:' + m[1].padStart(4, '0');
    if ((m = t.match(/^(\d{4})\.T$/))) return 'TSE:' + m[1];
    if (t.endsWith('.SS')) return 'SSE:' + t.slice(0, -3);
    if (t.endsWith('.SZ')) return 'SZSE:' + t.slice(0, -3);
    if (c.exchange === 'HKEX' && /^\d+$/.test(t)) return 'HKEX:' + t.replace(/^0+/, '').padStart(4, '0');
    if (c.exchange === 'NYSE') return 'NYSE:' + t;
    if (c.exchange === 'NASDAQ') return 'NASDAQ:' + t;
    return t;
  }
  function tvIframe(symbol) {
    const url = 'https://s.tradingview.com/widgetembed/?frameElementId=tradingview_dash&'
      + 'symbol=' + encodeURIComponent(symbol)
      + '&interval=D&hidesidetoolbar=1&symboledit=0&saveimage=0&toolbarbg=f1f3f6&studies=[]&theme=light&style=1'
      + '&timezone=Asia%2FSeoul&withdateranges=1&hide_side_toolbar=1&allow_symbol_change=0&locale=ko';
    return `<iframe src="${url}" title="TradingView ${esc(symbol)} 차트" loading="lazy" allowfullscreen></iframe>`;
  }

  function externalLinksHTML(c) {
    const t = String(c.ticker || '').trim().toUpperCase();
    const links = [];
    const code = t.replace(/\..*$/, '');
    if (c.market === 'domestic' || /^\d{6}$/.test(code)) {
      links.push(`<a class="btn ghost sm" href="https://finance.naver.com/item/main.naver?code=${encodeURIComponent(code)}" target="_blank" rel="noopener">네이버금융에서 차트 보기</a>`);
    }
    links.push(`<a class="btn ghost sm" href="https://finance.yahoo.com/quote/${encodeURIComponent(c.ticker)}/" target="_blank" rel="noopener">Yahoo Finance에서 보기</a>`);
    links.push(`<a class="btn ghost sm" href="https://www.tradingview.com/symbols/${encodeURIComponent(tvSymbol(c).replace(':', '-'))}/" target="_blank" rel="noopener">TradingView에서 보기</a>`);
    return links.join(' ');
  }

  function renderDetailCustom(c) {
    if (!c) { closeDetail(); return; }
    destroyCharts(state.detailCharts);
    const dv = $('#detailView');
    const sym = tvSymbol(c);
    const isUs = ['NYSE', 'NASDAQ'].includes(c.exchange);
    const chartPanel = `<div class="tv-wrap">${tvIframe(sym)}</div>
         <p class="table-caption">TradingView 무료 위젯이 차단되거나 차트가 비어 있으면 아래 링크에서 확인하세요. (한국·홍콩 종목은 위젯 로딩이 조금 걸릴 수 있습니다.)</p>
         <div class="link-row" style="margin-top:8px">${externalLinksHTML(c)}</div>`;
    const example = {
      id: c.ticker, name: c.name, ticker: c.ticker, yahoo: c.ticker,
      market: c.market, exchange: c.exchange, currency: c.currency,
      financial_currency: c.currency, category: c.category,
      naver_code: c.market === 'domestic' ? c.ticker.replace(/\..*$/, '') : null,
      sa_symbol: null, data_mode: 'sa'
    };
    dv.innerHTML = `
      <div class="detail-head">
        <button class="btn ghost" id="btnBack">← 목록으로</button>
        <div class="detail-title">
          <h2>${esc(c.name)}</h2>
          <div class="sub">${esc(c.ticker)} · ${esc(c.exchange || '')} · ${MARKET_LABEL[c.market] || c.market} · ${esc(c.category)} · 직접 추가한 종목</div>
        </div>
        <button class="btn danger sm" id="btnRemoveCustom" style="margin-left:auto">종목 삭제</button>
      </div>

      <div class="custom-note">
        <b>사용자 추가 종목</b>입니다. 목록·카테고리는 이 브라우저(<code>localStorage</code>)에만 저장되었습니다.
        아래 차트는 TradingView 무료 위젯으로 바로 표시됩니다.
        <b>현재가·3년 일봉·5개년 재무지표</b>를 이 대시보드에 표시하려면 저장소의 <code>data/tickers.json</code>에 종목을 추가하고
        GitHub Actions의 <b>Update data</b> 워크플로를 실행하세요(또는 다음 정기 갱신을 기다리세요).
      </div>

      <section class="panel">
        <div class="panel-head"><h3>차트</h3><span class="sub">TradingView 일봉 · 심볼 ${esc(sym)}</span></div>
        ${chartPanel}
      </section>

      <section class="panel">
        <div class="panel-head"><h3>공개 데이터로 등록하는 방법</h3></div>
        <p class="small muted">저장소 <code>data/tickers.json</code>의 <code>tickers</code> 배열에 아래 항목을 추가한 뒤, GitHub Actions → <b>Update data</b> → <b>Run workflow</b>를 실행하면 이 종목의 현재가·일봉·재무지표가 자동으로 채워집니다.</p>
        <pre class="code-block">${esc(JSON.stringify(example, null, 2))}</pre>
        <p class="small muted" style="margin-top:8px">또는 종목을 <a href="https://github.com/mydong135-hub/stock-dashboard" target="_blank" rel="noopener">GitHub 저장소</a>에 이슈로 요청해도 됩니다.</p>
      </section>
    `;
    $('#btnBack').onclick = closeDetail;
    $('#btnRemoveCustom').onclick = () => removeCustom(c.id);
  }

  function removeCustom(id) {
    const c = state.custom.find(x => x.id === id);
    if (!c) return;
    if (!window.confirm(`'${c.name}' (${c.ticker}) 종목을 목록에서 삭제할까요?`)) return;
    state.custom = state.custom.filter(x => x.id !== id);
    saveCustom();
    toast('종목을 삭제했습니다.');
    if (state.detail && state.detail.id === id) closeDetail(); else renderStockGroups();
  }

  // ---------------------------------------------------------------- 종목 추가 모달
  function openAddModal(preset) {
    state.addPreset = preset || null;
    const modal = $('#addModal');
    const market = preset?.market || 'domestic';
    const radio = $(`#addForm input[name="market"][value="${market}"]`);
    if (radio) radio.checked = true;
    fillCategoryOptions(market, preset?.category);
    suggestExchangeCurrency(state.addPreset?.ticker || '');
    modal.classList.remove('hidden');
    setTimeout(() => $('#addName').focus(), 30);
  }
  function closeModal(id) { $('#' + id).classList.add('hidden'); }

  function fillCategoryOptions(market, selected) {
    const cats = state.stocksDoc?.categories?.[market] || DEFAULT_CATEGORIES[market];
    const sel = $('#addCategory');
    sel.innerHTML = cats.map(c => `<option value="${esc(c)}"${c === selected ? ' selected' : ''}>${esc(c)}</option>`).join('');
  }

  function suggestExchangeCurrency(ticker, force = false) {
    const t = String(ticker || '').trim().toUpperCase();
    const exSel = $('#addExchange'), curSel = $('#addCurrency');
    let ex = null, cur = null;
    if (/^\d{6}\.KS$/.test(t)) { ex = 'KOSPI'; cur = 'KRW'; }
    else if (/^\d{6}\.KQ$/.test(t)) { ex = 'KOSDAQ'; cur = 'KRW'; }
    else if (/^\d{6}$/.test(t)) { ex = $('#addForm input[name="market"]:checked')?.value === 'domestic' ? 'KOSPI' : ex; cur = 'KRW'; }
    else if (/^\d{1,5}\.HK$/.test(t)) { ex = 'HKEX'; cur = 'HKD'; }
    else if (/^\d{4}\.T$/.test(t)) { ex = '기타'; cur = 'JPY'; }
    else if (/\.(SS|SZ)$/.test(t)) { ex = '기타'; cur = 'CNY'; }
    else if (/^[A-Z][A-Z0-9.\-]{0,9}$/.test(t)) { ex = $('#addForm input[name="market"]:checked')?.value === 'overseas' ? 'NYSE' : ex; cur = $('#addForm input[name="market"]:checked')?.value === 'overseas' ? 'USD' : cur; }
    if (force || (ex && exSel.dataset.auto !== 'false')) { if (ex) exSel.value = ex; else exSel.value = '기타'; }
    if (force || (cur && curSel.dataset.auto !== 'false')) { if (cur && [...curSel.options].some(o => o.value === cur)) curSel.value = cur; }
  }

  function handleAddSubmit(ev) {
    ev.preventDefault();
    const market = $('#addForm input[name="market"]:checked')?.value || 'domestic';
    const category = $('#addCategory').value;
    const name = $('#addName').value.trim();
    const ticker = $('#addTicker').value.trim().toUpperCase();
    const exchange = $('#addExchange').value;
    const currency = $('#addCurrency').value;
    if (!name || !ticker) { toast('종목명과 티커를 입력해 주세요.'); return; }
    const exists = allStocks().some(s => String(s.ticker || '').toUpperCase() === ticker || String(s.id || '').toUpperCase() === ticker);
    if (exists) { toast('이미 목록에 있는 티커입니다: ' + ticker); return; }
    const item = {
      id: 'custom:' + ticker, name, ticker, market, category, exchange, currency,
      addedAt: new Date().toISOString(),
    };
    state.custom.push(item);
    saveCustom();
    closeModal('addModal');
    $('#addForm').reset();
    toast(`'${name}' 종목을 ${category} 카테고리에 추가했습니다.`);
    renderStockGroups();
    // 추가한 종목의 카드로 스크롤
    const card = $(`.stock-card[data-id="${CSS.escape(item.id)}"]`);
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // ---------------------------------------------------------------- 백업/복원
  function openBackupModal() {
    $('#exportCount').textContent = `사용자 추가 종목 ${state.custom.length}개`;
    $('#backupModal').classList.remove('hidden');
  }
  function exportCustom() {
    const payload = {
      app: 'stock-dashboard',
      version: 1,
      exportedAt: new Date().toISOString(),
      customStocks: state.custom,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    a.href = URL.createObjectURL(blob);
    a.download = `stock-dashboard-custom-stocks-${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    toast('JSON 파일을 내려받았습니다.');
  }
  function importCustomFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.customStocks) ? parsed.customStocks : null);
        if (!arr) throw new Error('customStocks 배열이 없습니다.');
        let added = 0, skipped = 0;
        for (const raw of arr) {
          if (!validCustom(raw)) { skipped++; continue; }
          const ticker = String(raw.ticker).trim().toUpperCase();
          if (allStocks().some(s => String(s.ticker || '').toUpperCase() === ticker)) { skipped++; continue; }
          if (!DEFAULT_CATEGORIES[raw.market].includes(raw.category) && !(state.stocksDoc?.categories?.[raw.market] || []).includes(raw.category)) { skipped++; continue; }
          state.custom.push({
            id: 'custom:' + ticker, name: String(raw.name).slice(0, 40), ticker,
            market: raw.market, category: raw.category,
            exchange: raw.exchange || (raw.market === 'domestic' ? 'KOSPI' : 'NYSE'),
            currency: raw.currency || (raw.market === 'domestic' ? 'KRW' : 'USD'),
            addedAt: raw.addedAt || new Date().toISOString(),
          });
          added++;
        }
        saveCustom();
        renderStockGroups();
        closeModal('backupModal');
        toast(`가져오기 완료: ${added}개 추가, ${skipped}개 건너뜀`);
      } catch (e) {
        toast('가져오기 실패: ' + (e.message || e));
      }
    };
    reader.readAsText(file);
  }

  // ---------------------------------------------------------------- 통화·정책
  function deltaHTML(d, unit, digits) {
    if (d.change == null && d.pct == null) return `<span class="chg flat">-</span>`;
    const ci = chgInfo(d.change, d.pct);
    const sign = d.change > 0 ? '+' : d.change < 0 ? '-' : '';
    const chg = d.change != null ? `${ci.arrow} ${sign}${fmtNum(Math.abs(d.change), digits)}${unit || ''}` : '';
    const pct = d.pct != null ? ` (${d.pct > 0 ? '+' : ''}${fmtNum(d.pct, 2)}%)` : '';
    return `<span class="chg ${ci.cls}">${chg}${pct}</span>`;
  }

  function macroCardHTML(key, d, opts) {
    const digits = opts.digits;
    return `<div class="macro-card" data-macro="${key}">
      <div class="m-head"><span class="m-name">${esc(d.name)}</span><span class="m-pair">${esc(opts.pair || '')}</span></div>
      <div class="m-value">${fmtNum(d.latest, digits)}<small>${esc(opts.unit || d.unit || '')}</small></div>
      <div class="m-delta">${deltaHTML(d, opts.deltaUnit || opts.unit || '', digits)}<span class="muted" style="font-weight:600">${esc(opts.deltaNote || '전일 대비')}</span></div>
      <div class="m-foot"><span>${esc(opts.desc || '')}</span><span>${esc(d.date || '')} 기준</span></div>
      <div class="chart-macro" id="chart-${key}"></div>
    </div>`;
  }

  function renderMacro() {
    const m = state.macro;
    const root = $('#macroContent');
    destroyCharts(state.macroCharts);
    if (!m) { root.innerHTML = `<div class="panel"><p class="muted">거시 데이터를 불러오지 못했습니다.</p></div>`; return; }

    const fx = m.fx || {}, oil = m.oil || {}, m2 = m.m2 || {}, reer = m.reer || {};
    const reerSeries = reer.series || {};
    const reerOrder = ['kr', 'us', 'jp', 'cn', 'ea'].filter(k => reerSeries[k]);

    let html = '';
    html += `<section class="macro-section">
      <h3>환율</h3>
      <p class="sec-sub">원화 대비 주요 통화 환율 · 최근 5년 일별 · 출처 Yahoo Finance (위안/원은 USD/KRW ÷ USD/CNY 교차환율)</p>
      <div class="macro-grid">
        ${fx.usdkrw ? macroCardHTML('usdkrw', fx.usdkrw, { digits: 2, unit: '원', desc: 'USD 1 = ? KRW', deltaNote: '전일 대비' }) : ''}
        ${fx.jpkrw ? macroCardHTML('jpkrw', fx.jpkrw, { digits: 4, unit: '원', desc: '1엔 = ? KRW', deltaNote: '전일 대비' }) : ''}
        ${fx.eurkrw ? macroCardHTML('eurkrw', fx.eurkrw, { digits: 2, unit: '원', desc: 'EUR 1 = ? KRW', deltaNote: '전일 대비' }) : ''}
        ${fx.cnukrw ? macroCardHTML('cnukrw', fx.cnukrw, { digits: 2, unit: '원', desc: 'CNY 1 = ? KRW', deltaNote: '전일 대비' }) : ''}
      </div>
    </section>`;

    html += `<section class="macro-section">
      <h3>유가</h3>
      <p class="sec-sub">국제 원유 가격 · 최근 5년 일별 · 출처 Yahoo Finance (선물 기준)</p>
      <div class="macro-grid">
        ${oil.wti ? macroCardHTML('wti', oil.wti, { digits: 2, unit: ' USD/배럴', deltaUnit: ' 달러', desc: '서부 텍사스산 원유', deltaNote: '전일 대비' }) : ''}
        ${oil.brent ? macroCardHTML('brent', oil.brent, { digits: 2, unit: ' USD/배럴', deltaUnit: ' 달러', desc: '브렌트유', deltaNote: '전일 대비' }) : ''}
      </div>
    </section>`;

    html += `<section class="macro-section">
      <h3>정책 지표 · 통화량 (M2)</h3>
      <p class="sec-sub">최근 5년 월별 · 미국: 연준 H.6 계절조정 M2(십억 USD) · 한국: IMF IFS Broad Money(한국은행 원자료, 조원)</p>
      <div class="macro-grid">
        ${m2.us ? macroCardHTML('m2us', { ...m2.us, name: '미국 M2' }, { digits: 1, unit: ' 십억 USD', deltaUnit: ' 십억 USD', desc: '계절조정 · Fed H.6', deltaNote: '전월 대비' }) : ''}
        ${m2.kr ? macroCardHTML('m2kr', { ...m2.kr, name: '한국 M2' }, { digits: 1, unit: ' 조원', deltaUnit: ' 조원', desc: 'IMF IFS 최신 제공분', deltaNote: '전월 대비' }) : ''}
      </div>
      <p class="table-caption">${m2.kr ? esc(m2.kr.note || '') : ''}${m2.kr && m2.us ? ' · ' : ''}${m2.us ? esc(m2.us.source) : ''}</p>
    </section>`;

    if (reerOrder.length) {
      const chips = reerOrder.map(k => {
        const s = reerSeries[k];
        const ci = chgInfo(s.change, s.pct);
        return `<span class="reer-chip"><span class="sw" style="background:${REER_COLORS[k]}"></span>${esc(s.name)}
          <span class="v">${fmtNum(s.latest, 2)}</span><span class="d ${ci.cls}">${ci.arrow} ${fmtNum(Math.abs(s.change || 0), 2)}</span></span>`;
      }).join('');
      html += `<section class="macro-section">
        <h3>정책 지표 · 실질실효환율 (REER)</h3>
        <p class="sec-sub">BIS 실질실효환율(Real, Broad basket, 2020=100) · 최근 5년 월별 · 수치가 높을수록 해당 통화의 실질 가치가 강세</p>
        <div class="reer-legend">${chips}</div>
        <div class="panel" style="padding:12px">
          <div id="reerChart" class="chart-reer"></div>
          <p class="table-caption">${esc(reer.full_name || reer.name || '')} · 출처 ${esc(reer.source || 'BIS')} · ${esc(reerSeries[reerOrder[0]].date || '')} 기준</p>
        </div>
      </section>`;
    }

    root.innerHTML = html;

    // --- 차트 생성
    const LWC = window.LightweightCharts;
    if (!LWC) return;
    const makeArea = (el, d, color, digits) => {
      if (!el || !d || !d.series) return;
      const chart = LWC.createChart(el, {
        autoSize: true,
        layout: { background: { color: '#ffffff' }, textColor: '#64748b', fontSize: 10 },
        grid: { vertLines: { color: '#f1f5f9' }, horzLines: { color: '#f1f5f9' } },
        rightPriceScale: { borderColor: '#e2e8f0' },
        timeScale: { borderColor: '#e2e8f0', borderVisible: false },
        crosshair: { mode: 1 },
        localization: { locale: 'ko-KR' },
        handleScale: false, handleScroll: false,
      });
      const s = chart.addAreaSeries({
        lineColor: color, lineWidth: 2, topColor: color + '33', bottomColor: color + '05',
        priceFormat: { type: 'price', precision: digits, minMove: 1 / Math.pow(10, digits) },
        lastValueVisible: false, priceLineVisible: false,
      });
      const isMonthly = d.series.length && /^\d{4}-\d{2}$/.test(d.series[0][0]);
      s.setData(d.series.map(([t, v]) => ({ time: isMonthly ? t + '-01' : t, value: v })));
      chart.timeScale().fitContent();
      state.macroCharts.push(chart);
    };
    for (const [key, d, digits] of [
      ['usdkrw', fx.usdkrw, 2], ['jpkrw', fx.jpkrw, 4], ['eurkrw', fx.eurkrw, 2], ['cnukrw', fx.cnukrw, 2],
      ['wti', oil.wti, 2], ['brent', oil.brent, 2],
      ['m2us', m2.us, 1], ['m2kr', m2.kr, 1],
    ]) {
      if (d) makeArea($('#chart-' + key), d, '#2563eb', digits);
    }

    if (reerOrder.length && $('#reerChart')) {
      const el = $('#reerChart');
      const chart = LWC.createChart(el, {
        autoSize: true,
        layout: { background: { color: '#ffffff' }, textColor: '#64748b', fontSize: 10 },
        grid: { vertLines: { color: '#f1f5f9' }, horzLines: { color: '#f1f5f9' } },
        rightPriceScale: { borderColor: '#e2e8f0' },
        timeScale: { borderColor: '#e2e8f0', borderVisible: false },
        crosshair: { mode: 1 },
        localization: { locale: 'ko-KR' },
      });
      for (const k of reerOrder) {
        const s = chart.addLineSeries({
          color: REER_COLORS[k], lineWidth: 2, lastValueVisible: false, priceLineVisible: false,
          priceFormat: { type: 'price', precision: 1, minMove: 0.1 },
        });
        s.setData(reerSeries[k].series.map(([t, v]) => ({ time: t + '-01', value: v })));
      }
      chart.timeScale().fitContent();
      state.macroCharts.push(chart);
    }
  }

  // ---------------------------------------------------------------- 이벤트 바인딩
  function bindUI() {
    $$('.tab').forEach(b => b.onclick = () => switchTab(b.dataset.tab));

    $('#stockGroups').addEventListener('click', ev => {
      const rm = ev.target.closest('[data-remove]');
      if (rm) { ev.stopPropagation(); removeCustom(rm.dataset.remove); return; }
      const add = ev.target.closest('[data-add-market]');
      if (add) { ev.stopPropagation(); openAddModal({ market: add.dataset.addMarket, category: add.dataset.addCategory }); return; }
      const card = ev.target.closest('.stock-card');
      if (card) openDetail(card.dataset.type, card.dataset.id);
    });
    $('#stockGroups').addEventListener('keydown', ev => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      const card = ev.target.closest('.stock-card');
      if (card) { ev.preventDefault(); openDetail(card.dataset.type, card.dataset.id); }
    });
    $('#detailView').addEventListener('keydown', ev => { if (ev.key === 'Escape' && state.detail) closeDetail(); });

    $('#btnRefresh').onclick = refreshData;
    $('#btnAdd').onclick = () => openAddModal();
    $('#btnBackup').onclick = openBackupModal;

    $$('[data-close]').forEach(b => b.onclick = () => closeModal(b.dataset.close));
    $$('.modal').forEach(m => m.addEventListener('mousedown', ev => { if (ev.target === m) m.classList.add('hidden'); }));
    document.addEventListener('keydown', ev => {
      if (ev.key === 'Escape') $$('.modal').forEach(m => m.classList.add('hidden'));
    });

    $('#addForm').addEventListener('submit', handleAddSubmit);
    $$('#addForm input[name="market"]').forEach(r => r.addEventListener('change', () => {
      fillCategoryOptions(r.value);
      suggestExchangeCurrency($('#addTicker').value, false);
    }));
    $('#addTicker').addEventListener('input', () => suggestExchangeCurrency($('#addTicker').value, false));
    $('#addExchange').addEventListener('change', () => { $('#addExchange').dataset.auto = 'false'; });
    $('#addCurrency').addEventListener('change', () => { $('#addCurrency').dataset.auto = 'false'; });

    $('#btnExport').onclick = exportCustom;
    $('#importFile').addEventListener('change', ev => {
      importCustomFile(ev.target.files && ev.target.files[0]);
      ev.target.value = '';
    });
    $('#btnReset').onclick = () => {
      if (!state.custom.length) { toast('삭제할 사용자 추가 종목이 없습니다.'); return; }
      if (!window.confirm(`사용자 추가 종목 ${state.custom.length}개를 모두 삭제할까요?`)) return;
      state.custom = [];
      saveCustom();
      renderStockGroups();
      closeModal('backupModal');
      toast('사용자 추가 종목을 모두 삭제했습니다.');
    };
  }

  async function init() {
    bindUI();
    loadCustom();
    try {
      const [sd, mc] = await Promise.all([
        fetchJSON('data/stocks.json'),
        fetchJSON('data/macro.json'),
      ]);
      state.stocksDoc = sd;
      state.macro = mc;
    } catch (e) {
      $('#stockGroups').innerHTML = `<div class="panel"><p>데이터를 불러오지 못했습니다: <code>${esc(String(e.message || e))}</code></p><p class="muted small">GitHub Pages 배포 직후이거나 네트워크 문제일 수 있습니다. 잠시 후 새로고침해 주세요.</p></div>`;
    }
    renderUpdatedAt();
    renderStockGroups();
    renderMacro();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
