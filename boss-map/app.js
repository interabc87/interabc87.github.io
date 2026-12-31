/* 보스 출현 지도 — 정적 사이트용 스크립트 (외부 의존 없음) */
(function () {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var ZOOM_MAX = 6;            // "전체 지도" 배율(1배) 기준 최대 확대 배율
  var ANIM_MS = 230;

  var STATUS_BADGE = {
    reference: { text: '참고 자료', cls: 'ref' },
    conflict: { text: '자료마다 시간이 달라요', cls: 'conflict' },
    season: { text: '시즌 당시 자료', cls: 'season' }
  };
  var KIND_TEXT = {
    fixed: '정해진 시각',
    interval: '재등장 간격',
    availability: '출현 시간 조건',
    window: '출현 시간대',
    sequence: '순차 출현',
    review: '검토가 필요한 자료'
  };
  var KIND_CLASS = { availability: 'cond', review: 'review' };
  var KIND_CHIP = { availability: '출현 조건', review: '과거·검토 자료' };

  var state = {
    data: null,
    maps: [], mapsByCat: {}, mapsById: new Map(),
    bosses: [], bossesById: new Map(), bossCountByMap: new Map(),
    cat: 'field', mapId: null, bossId: null,
    scope: 'map', areaFilter: '', timeFilter: 'all', query: '',
    showOthers: true,
    view: { scale: 1, tx: 0, ty: 0 }, minScale: 1, vw: 0, vh: 0,
    selGeos: [], selNo: null,
    anim: null, msgTimer: null, sheetQuery: '', lastTap: null,
    filtered: []
  };

  var els = {};
  var ptrs = new Map();
  var drag = null, pinch = null;

  /* ---------------- 유틸 ---------------- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/\s+/g, ''); }
  function uniq(arr) {
    var seen = {}, out = [];
    for (var i = 0; i < arr.length; i++) { if (!seen[arr[i]]) { seen[arr[i]] = 1; out.push(arr[i]); } }
    return out;
  }
  function round1(n) { return Math.round(n * 10) / 10; }

  /* ---------------- 데이터 준비 ---------------- */
  function toPx(map, wx, wy) {
    var dx = wx - map.baseWorld[0];
    var dy = wy - map.baseWorld[1];
    return [
      map.basePixel[0] + (dx + dy) * 24 / map.ratio,
      map.basePixel[1] + (dy - dx) * 12 / map.ratio
    ];
  }

  function computeGeo(a) {
    var map = state.mapsById.get(a.mapId);
    if (!map) return { mapId: a.mapId, hasMap: false, drawable: false, isPoint: false };
    var b = a.bounds || [0, 0, 0, 0];
    var x1 = b[0], y1 = b[1], x2 = b[2], y2 = b[3];
    if (a.kind === 'point' || (x1 === x2 && y1 === y2)) {
      if (x1 !== x2 || y1 !== y2) { x1 = x2 = (x1 + x2) / 2; y1 = y2 = (y1 + y2) / 2; }
      var pp = toPx(map, x1, y1);
      var insideP = pp[0] >= 0 && pp[0] <= map.width && pp[1] >= 0 && pp[1] <= map.height;
      return {
        mapId: a.mapId, hasMap: true, isPoint: true,
        cx: pp[0], cy: pp[1],
        inside: insideP,
        drawable: a.plot === true && insideP
      };
    }
    var corners = [
      toPx(map, x1, y1), toPx(map, x2, y1), toPx(map, x2, y2), toPx(map, x1, y2)
    ];
    var inside = true;
    for (var i = 0; i < corners.length; i++) {
      var p = corners[i];
      if (!(p[0] >= 0 && p[0] <= map.width && p[1] >= 0 && p[1] <= map.height)) inside = false;
    }
    var c = toPx(map, (x1 + x2) / 2, (y1 + y2) / 2);
    return {
      mapId: a.mapId, hasMap: true, isPoint: false,
      pts: corners, cx: c[0], cy: c[1],
      inside: inside,
      drawable: a.plot === true && inside
    };
  }

  function prepData(data) {
    state.mapsById = new Map();
    state.bossesById = new Map();
    state.mapsByCat = {};
    state.bossCountByMap = new Map();
    state.maps = data.maps;
    state.bosses = data.bosses;

    data.categories.forEach(function (c) { state.mapsByCat[c.id] = []; });
    data.maps.forEach(function (m) {
      state.mapsById.set(m.id, m);
      if (!state.mapsByCat[m.category]) state.mapsByCat[m.category] = [];
      state.mapsByCat[m.category].push(m);
    });

    // 같은 그룹에 이름이 겹치는 지도 (예: 개미굴 1층 ×5) 표시용
    var nameCount = {}, seen = {};
    data.maps.forEach(function (m) {
      var k = (m.group || '') + '|' + m.name;
      nameCount[k] = (nameCount[k] || 0) + 1;
    });
    data.maps.forEach(function (m) {
      var k = (m.group || '') + '|' + m.name;
      if (nameCount[k] > 1) { seen[k] = (seen[k] || 0) + 1; m._dup = seen[k] + '/' + nameCount[k]; }
    });

    // 지도별 보스 수 (해당 지도에 area가 있는 보스, 중복 제거)
    data.bosses.forEach(function (b) {
      state.bossesById.set(b.id, b);
      b._aliases = (b.schedule && Array.isArray(b.schedule.aliases)) ? b.schedule.aliases : [];
      b._hay = norm([b.name].concat(b._aliases).concat(b.areas.map(function (a) { return a.name; })).join(' '));
      b._drawable = 0;
      b.areas.forEach(function (a) {
        a._geo = computeGeo(a);
        if (a._geo.drawable) b._drawable++;
        if (a._geo.hasMap) {
          if (!state.bossCountByMap.has(a.mapId)) state.bossCountByMap.set(a.mapId, new Set());
          state.bossCountByMap.get(a.mapId).add(b.id);
        }
      });
    });
  }

  function catName(id) {
    var cats = (state.data && state.data.categories) || [];
    for (var i = 0; i < cats.length; i++) if (cats[i].id === id) return cats[i].name;
    return id || '';
  }
  function currentMap() { return (state.mapsById && state.mapId) ? state.mapsById.get(state.mapId) : null; }
  function selectedBoss() { return (state.bossId && state.bossesById) ? state.bossesById.get(state.bossId) || null : null; }

  /* ---------------- 필터 ---------------- */
  function passesTime(b, t) {
    var s = b.schedule;
    var rows = (s && s.rows) || [];
    var st = s && s.status;
    if (t === 'all') return true;
    if (t === 'has') return rows.length > 0 && st !== 'conflict' && st !== 'season';
    if (t === 'check') {
      if (st === 'conflict' || st === 'season') return true;
      for (var i = 0; i < rows.length; i++) if (rows[i].kind === 'review' || rows[i].kind === 'availability') return true;
      return false;
    }
    if (t === 'none') return !s || rows.length === 0;
    return true;
  }

  function computeFiltered() {
    var tokens = state.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    var out = [];
    for (var i = 0; i < state.bosses.length; i++) {
      var b = state.bosses[i];
      if (state.scope === 'map') {
        var on = false;
        for (var j = 0; j < b.areas.length; j++) if (b.areas[j].mapId === state.mapId) { on = true; break; }
        if (!on) continue;
      } else if (state.scope === 'cat') {
        if (b.categories.indexOf(state.cat) === -1) continue;
      } else if (state.scope === 'need') {
        if (b._drawable > 0) continue;
      }
      if (state.areaFilter) {
        var has = false;
        for (var k = 0; k < b.areas.length; k++) if (b.areas[k].name === state.areaFilter) { has = true; break; }
        if (!has) continue;
      }
      if (!passesTime(b, state.timeFilter)) continue;
      if (tokens.length) {
        var ok = true;
        for (var t = 0; t < tokens.length; t++) if (b._hay.indexOf(tokens[t]) === -1) { ok = false; break; }
        if (!ok) continue;
      }
      out.push(b);
    }
    state.filtered = out;
    return out;
  }

  function renderResults() {
    var list = computeFiltered();
    els.resultCount.textContent = list.length + '종';
    els.ftCount.textContent = list.length + '종';
    if (!list.length) {
      els.results.innerHTML = '<li class="results-empty">조건에 맞는 보스가 없습니다.<br>검색어나 필터를 바꿔 보세요.</li>';
      return;
    }
    var html = '';
    for (var i = 0; i < list.length; i++) {
      var b = list[i];
      var s = b.schedule;
      var sum = (s && s.summary) ? s.summary : '등장시간 자료 없음';
      var areas = uniq(b.areas.map(function (a) { return a.name; })).join(' · ');
      var flag = '';
      if (s && s.status === 'conflict') flag = '<span class="res-flag conflict">시간 자료 차이</span>';
      else if (s && s.status === 'season') flag = '<span class="res-flag season">시즌 자료</span>';
      html += '<li><button type="button" class="res' + (b.id === state.bossId ? ' active' : '') + '" data-boss="' + esc(b.id) + '">' +
        '<span class="res-top"><span class="res-name">' + esc(b.name) + '</span>' + flag + '</span>' +
        '<span class="res-areas">' + esc(areas || '출현 지역 미확인') + '</span>' +
        '<span class="res-sum' + (s && s.summary ? '' : ' none') + '">' + esc(sum) + '</span>' +
        '</button></li>';
    }
    els.results.innerHTML = html;
  }

  function refilter() {
    renderResults();
    els.results.scrollTop = 0;
  }

  function renderTabs() {
    var html = '';
    state.data.categories.forEach(function (c) {
      var n = (state.mapsByCat[c.id] || []).length;
      html += '<button type="button" class="tab" role="tab" data-cat="' + esc(c.id) + '" aria-selected="' + (c.id === state.cat ? 'true' : 'false') + '">' +
        '<span class="tname">' + esc(c.name) + '</span><span class="tcnt">' + n + '개 지도</span></button>';
    });
    els.tabs.innerHTML = html;
  }

  function fillAreaOptions() {
    var names = uniq(state.bosses.reduce(function (acc, b) {
      return acc.concat(b.areas.map(function (a) { return a.name; }));
    }, []));
    names.sort(function (a, b) { return a.localeCompare(b, 'ko'); });
    var html = '<option value="">전체 지역</option>';
    names.forEach(function (n) { html += '<option value="' + esc(n) + '">' + esc(n) + '</option>'; });
    els.areaSel.innerHTML = html;
  }

  /* ---------------- 지도 텍스트 ---------------- */
  function updateHead() {
    var map = currentMap();
    if (!map) return;
    var sel = selectedBoss();
    els.mhMapName.textContent = map.name;
    els.mhMapSub.textContent = catName(map.category) + (map.group && map.group !== map.name ? ' · ' + map.group : '');
    if (sel) {
      var n = state.selGeos.length;
      if (n > 0) {
        els.mhSel.textContent = sel.name + ' · 후보 구역 ' + n + '곳';
        els.mhSel.classList.remove('none');
      } else {
        els.mhSel.textContent = sel.name + ' · 이 지도에 후보 구역 없음';
        els.mhSel.classList.add('none');
      }
    } else {
      els.mhSel.textContent = '보스를 선택하세요';
      els.mhSel.classList.add('none');
    }
    els.mpName.textContent = map.name;
    var meta = catName(map.category);
    if (map.group && map.group !== map.name) meta += ' · ' + map.group;
    if (map.floor) meta += ' · ' + map.floor;
    els.mpMeta.textContent = meta;
  }

  /* ---------------- 지도 렌더 ---------------- */
  function renderMap() {
    var map = currentMap();
    if (!map) return;
    els.world.style.width = map.width + 'px';
    els.world.style.height = map.height + 'px';
    els.world.innerHTML = '';

    var img = new Image();
    img.className = 'map-img';
    img.alt = map.name + ' 지도';
    img.draggable = false;
    img.width = map.width;
    img.height = map.height;
    img.decoding = 'async';
    els.vpLoading.textContent = '지도 불러오는 중…';
    els.vpLoading.classList.remove('hidden');
    img.onload = function () { if (els.world.contains(img)) els.vpLoading.classList.add('hidden'); };
    img.onerror = function () { els.vpLoading.textContent = '지도 이미지를 불러오지 못했습니다.'; };
    els.world.appendChild(img);
    img.src = 'images/' + map.imageId + '.webp';

    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'overlay');
    svg.setAttribute('width', map.width);
    svg.setAttribute('height', map.height);
    svg.setAttribute('viewBox', '0 0 ' + map.width + ' ' + map.height);
    svg.setAttribute('aria-hidden', 'true');
    els.world.appendChild(svg);
    els.overlay = svg;

    state.minScale = computeMinScale();
    buildOverlay();
    applyView();
  }

  function buildOverlay() {
    var map = currentMap();
    var svg = els.overlay;
    if (!map || !svg) return;
    var sel = selectedBoss();
    var others = [], sels = [], marks = [];
    var geos = [];
    var noMap = new Map();

    if (state.showOthers) {
      for (var i = 0; i < state.bosses.length; i++) {
        var ob = state.bosses[i];
        if (sel && ob.id === sel.id) continue;
        for (var j = 0; j < ob.areas.length; j++) {
          var oa = ob.areas[j];
          var og = oa._geo;
          if (!og || !og.drawable || og.mapId !== map.id) continue;
          if (og.isPoint) {
            others.push('<g transform="translate(' + round1(og.cx) + ' ' + round1(og.cy) + ')"><g class="inv">' +
              '<circle class="omk-hit" r="13" data-boss="' + esc(ob.id) + '"><title>' + esc(ob.name + ' · ' + oa.name) + '</title></circle>' +
              '<circle class="omk-dot" r="5.5" data-boss="' + esc(ob.id) + '"></circle></g></g>');
          } else {
            var opts = og.pts.map(function (p) { return round1(p[0]) + ',' + round1(p[1]); }).join(' ');
            others.push('<polygon class="ov-other" points="' + opts + '" data-boss="' + esc(ob.id) + '"><title>' + esc(ob.name + ' · ' + oa.name) + '</title></polygon>' +
              '<polygon class="ov-hit" points="' + opts + '" data-boss="' + esc(ob.id) + '"></polygon>');
          }
        }
      }
    }

    if (sel) {
      var n = 0;
      for (var k = 0; k < sel.areas.length; k++) {
        var a = sel.areas[k];
        var g = a._geo;
        if (!g || !g.drawable || g.mapId !== map.id) continue;
        n++;
        noMap.set(a.id, n);
        if (!g.isPoint) {
          var pts = g.pts.map(function (p) { return round1(p[0]) + ',' + round1(p[1]); }).join(' ');
          sels.push('<polygon class="ov-sel-glow" points="' + pts + '"></polygon><polygon class="ov-sel" points="' + pts + '"></polygon>');
        }
        marks.push('<g transform="translate(' + round1(g.cx) + ' ' + round1(g.cy) + ')"><g class="inv">' +
          '<title>' + esc(sel.name + ' · ' + a.name) + '</title>' +
          '<circle class="mk-halo" r="19"></circle><circle class="mk-badge" r="12.5"></circle>' +
          '<text class="mk-num" y="4.6">' + n + '</text></g></g>');
        geos.push(g);
      }
    }

    svg.innerHTML = '<g>' + others.join('') + '</g><g>' + sels.join('') + '</g><g>' + marks.join('') + '</g>';
    state.selGeos = geos;
    state.selNo = noMap;
    applyView();
    updateHead();
  }

  /* ---------------- 보기(팬·줌) ---------------- */
  function vpSize() { return { w: els.viewport.clientWidth, h: els.viewport.clientHeight }; }

  function computeMinScale() {
    var m = currentMap(); var sz = vpSize();
    if (!m || !sz.w || !sz.h) return 0;
    return Math.min(sz.w / m.width, sz.h / m.height);
  }

  function clampPan(v) {
    var m = currentMap(); var sz = vpSize();
    var w = sz.w, h = sz.h;
    var sw = m.width * v.scale, sh = m.height * v.scale;
    var slackX = Math.min(w * 0.24, 150), slackY = Math.min(h * 0.24, 150);
    var tx, ty;
    if (sw <= w) tx = (w - sw) / 2;
    else { var loX = w - sw - slackX, hiX = slackX; tx = Math.min(hiX, Math.max(loX, v.tx)); }
    if (sh <= h) ty = (h - sh) / 2;
    else { var loY = h - sh - slackY, hiY = slackY; ty = Math.min(hiY, Math.max(loY, v.ty)); }
    return { scale: v.scale, tx: tx, ty: ty };
  }

  function applyView() {
    var v = state.view;
    var sz = vpSize();
    state.vw = sz.w; state.vh = sz.h;
    els.world.style.transform = 'translate(' + v.tx + 'px, ' + v.ty + 'px) scale(' + v.scale + ')';
    if (els.overlay) els.overlay.style.setProperty('--inv', String(1 / v.scale));
    if (state.minScale > 0) els.zoomVal.textContent = '×' + (v.scale / state.minScale).toFixed(1);
  }

  function cancelAnim() {
    if (state.anim) { cancelAnimationFrame(state.anim); state.anim = null; }
  }

  function setView(target, animate) {
    var m = currentMap();
    if (!m) return;
    target = clampPan(target);
    cancelAnim();
    if (!animate || !els.world.animate) { state.view = target; applyView(); return; }
    var from = { scale: state.view.scale, tx: state.view.tx, ty: state.view.ty };
    var t0 = performance.now();
    function step(now) {
      var k = Math.min(1, (now - t0) / ANIM_MS);
      k = 1 - Math.pow(1 - k, 3);
      state.view = {
        scale: from.scale + (target.scale - from.scale) * k,
        tx: from.tx + (target.tx - from.tx) * k,
        ty: from.ty + (target.ty - from.ty) * k
      };
      applyView();
      if (k < 1) state.anim = requestAnimationFrame(step);
      else { state.anim = null; state.view = target; applyView(); }
    }
    state.anim = requestAnimationFrame(step);
  }

  function fitFull(animate) {
    var m = currentMap(); var sz = vpSize();
    if (!m || !sz.w || !sz.h) return;
    state.minScale = computeMinScale();
    var s = state.minScale;
    setView({ scale: s, tx: (sz.w - m.width * s) / 2, ty: (sz.h - m.height * s) / 2 }, animate);
  }

  function fitGeos(geos, animate) {
    var m = currentMap(); var sz = vpSize();
    if (!m || !sz.w || !sz.h) return;
    if (!geos || !geos.length) { fitFull(animate); return; }
    state.minScale = computeMinScale();
    var x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    geos.forEach(function (g) {
      if (g.isPoint) {
        x1 = Math.min(x1, g.cx - 14); x2 = Math.max(x2, g.cx + 14);
        y1 = Math.min(y1, g.cy - 14); y2 = Math.max(y2, g.cy + 14);
      } else {
        g.pts.forEach(function (p) {
          x1 = Math.min(x1, p[0]); x2 = Math.max(x2, p[0]);
          y1 = Math.min(y1, p[1]); y2 = Math.max(y2, p[1]);
        });
      }
    });
    var bw = Math.max(1, x2 - x1), bh = Math.max(1, y2 - y1);
    var pad = Math.max(bw, bh) * 0.42 + 22;
    var tw = bw + pad * 2, th = bh + pad * 2;
    var s = Math.min(sz.w / tw, sz.h / th);
    var minS = state.minScale, maxS = state.minScale * ZOOM_MAX;
    s = Math.min(maxS, Math.max(minS, s));
    var cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
    setView({ scale: s, tx: sz.w / 2 - cx * s, ty: sz.h / 2 - cy * s }, animate);
  }

  function fitToSelection(animate) {
    if (state.selGeos && state.selGeos.length) fitGeos(state.selGeos, animate);
    else fitFull(animate);
  }

  function zoomAtPoint(px, py, factor, animate) {
    var v = state.view;
    if (!(state.minScale > 0)) state.minScale = computeMinScale();
    if (!(state.minScale > 0)) return;
    var minS = state.minScale, maxS = state.minScale * ZOOM_MAX;
    var ns = Math.min(maxS, Math.max(minS, v.scale * factor));
    var k = ns / v.scale;
    if (k === 1) return;
    setView({ scale: ns, tx: px - (px - v.tx) * k, ty: py - (py - v.ty) * k }, animate);
  }

  function zoomCenter(factor, animate) {
    var sz = vpSize();
    zoomAtPoint(sz.w / 2, sz.h / 2, factor, animate);
  }

  function showMsg(text, ms) {
    els.vpMsg.textContent = text;
    els.vpMsg.hidden = false;
    clearTimeout(state.msgTimer);
    state.msgTimer = setTimeout(function () { els.vpMsg.hidden = true; }, ms || 2600);
  }

  /* ---------------- 보스 선택 / 지도 변경 ---------------- */
  function pickMapForBoss(b) {
    var i, a, g;
    for (i = 0; i < b.areas.length; i++) { a = b.areas[i]; g = a._geo; if (g && g.drawable) return state.mapsById.get(a.mapId); }
    for (i = 0; i < b.areas.length; i++) { a = b.areas[i]; g = a._geo; if (g && g.hasMap) return state.mapsById.get(a.mapId); }
    return null;
  }

  function setMap(mapId) {
    var map = state.mapsById.get(mapId);
    if (!map) return;
    if (map.category !== state.cat) {
      state.cat = map.category;
      renderTabs();
    }
    state.mapId = mapId;
    renderResults();
    if (state.scope === 'map') els.results.scrollTop = 0;
    renderMap();
    if (state.selGeos.length) fitToSelection(false); else fitFull(false);
  }

  function selectBoss(id, opts) {
    opts = opts || {};
    var b = state.bossesById.get(id);
    if (!b) return;
    state.bossId = id;
    var jumped = false;
    if (opts.jump) {
      var onCur = b.areas.some(function (a) { return a.mapId === state.mapId; });
      if (!onCur) {
        var target = pickMapForBoss(b);
        if (target && target.id !== state.mapId) { setMap(target.id); jumped = true; }
      }
    }
    renderResults();
    if (!jumped) buildOverlay();
    renderDetail();
    if (!jumped && opts.fit !== false) {
      if (state.selGeos.length) fitToSelection(true); else fitFull(true);
    }
    if (opts.scrollMap) maybeScrollMapIntoView();
  }

  function maybeScrollMapIntoView() {
    if (!window.matchMedia || !window.matchMedia('(max-width: 999px)').matches) return;
    var card = els.viewport.closest('.map-card');
    if (!card) return;
    var r = card.getBoundingClientRect();
    var vh = window.innerHeight || document.documentElement.clientHeight;
    if (r.top < 0 || r.top > vh - 220) {
      try { card.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { card.scrollIntoView(); }
    }
  }

  /* ---------------- 상세 패널 ---------------- */
  function sourceHtml(src) {
    if (!src) return '';
    var title = src.url
      ? '<a href="' + esc(src.url) + '" target="_blank" rel="noopener">' + esc(src.title || '원문') + '</a>'
      : esc(src.title || '');
    return '<div class="src"><div>출처 ' + title +
      (src.referenceDate ? '<span class="src-date">기준일 ' + esc(src.referenceDate) + '</span>' : '') + '</div>' +
      (src.notice ? '<p class="src-notice">' + esc(src.notice) + '</p>' : '') + '</div>';
  }

  function rowHtml(r) {
    var kind = r.kind || '';
    var cls = KIND_CLASS[kind] ? ' ' + KIND_CLASS[kind] : '';
    var chips = '';
    if (r.days) chips += '<span class="mini">' + esc(r.days) + '</span>';
    if (KIND_CHIP[kind]) chips += '<span class="mini ' + KIND_CLASS[kind] + '">' + esc(KIND_CHIP[kind]) + '</span>';
    if (r.appearance) chips += '<span class="mini' + (r.appearance === '확정' ? ' ok' : '') + '">' + esc(r.appearance) + '</span>';
    var mapsLine = '';
    if (r.mapIds && r.mapIds.length) {
      var names = [];
      r.mapIds.forEach(function (id) { var m = state.mapsById.get(id); if (m) names.push(m.name); });
      names = uniq(names);
      if (names.length) mapsLine = '<div class="srow-maps">적용 지도 · ' + esc(names.join(', ')) + '</div>';
    }
    return '<div class="srow' + cls + '">' +
      '<div class="srow-top"><span class="srow-label">' + esc(r.label || '') + '</span>' +
      (chips ? '<span class="srow-chips">' + chips + '</span>' : '') + '</div>' +
      '<div class="srow-main"><span class="srow-display">' + esc(r.display || '') + '</span>' +
      (KIND_TEXT[kind] ? '<span class="srow-kind">' + esc(KIND_TEXT[kind]) + '</span>' : '') + '</div>' +
      mapsLine + sourceHtml(r.source) + '</div>';
  }

  function renderDetail() {
    var b = selectedBoss();
    if (!b) {
      els.detail.innerHTML = '<div class="detail-empty">목록에서 보스를 선택하면 상세 정보가 표시됩니다.</div>';
      return;
    }
    var s = b.schedule || null;
    var rows = (s && s.rows) || [];
    var st = s && s.status;
    var badge = st && STATUS_BADGE[st] ? '<span class="boss-badge ' + STATUS_BADGE[st].cls + '">' + esc(STATUS_BADGE[st].text) + '</span>' : '';
    var cats = (b.categories || []).map(function (c) { return catName(c); }).join(' · ');
    var aliases = uniq((b._aliases || []).filter(function (x) { return x && x !== b.name; }));
    var sumText = (s && s.summary) ? s.summary : '등장시간 자료 없음';

    // 출현 지역
    var areaHtml = '';
    if (!b.areas.length) {
      areaHtml = '<div class="empty-time">데이터에 등록된 출현 지역이 없습니다. 위치 확인이 필요합니다.</div>';
    } else {
      b.areas.forEach(function (a) {
        var g = a._geo || {};
        var map = state.mapsById.get(a.mapId);
        var no = (state.selNo && state.selNo.get(a.id)) || 0;
        var noHtml = no ? '<span class="ai-no">' + no + '</span>' : '';
        if (g.drawable) {
          var sub = map.name + (a.category ? ' · ' + catName(a.category) : '');
          areaHtml += '<li><button type="button" class="area-item' + (a.mapId === state.mapId ? ' cur' : '') + '" data-area="' + esc(a.id) + '">' +
            '<span class="ai-name">' + noHtml + esc(a.name) + '</span><span class="ai-map">' + esc(sub) + '</span></button></li>';
        } else {
          var warn;
          if (!g.hasMap) warn = '지도 자료 없음 · 위치 확인 필요';
          else if (a.plot !== true) warn = map.name + ' · 위치 확인 필요';
          else warn = map.name + ' · 지도 범위 밖(위치 확인 필요)';
          areaHtml += '<li><div class="area-item off"><span class="ai-name">' + esc(a.name) + '</span>' +
            '<span class="ai-map warn">' + esc(warn) + '</span></div></li>';
        }
      });
    }

    // 등장시간
    var timeHtml = '';
    if (!s || !rows.length) {
      timeHtml = '<div class="empty-time">등록된 등장시간 자료가 없습니다.<br>시간표는 확인되는 대로 업데이트됩니다.</div>';
    } else {
      timeHtml = '<div class="srows">' + rows.map(rowHtml).join('') + '</div>';
    }
    if (s && s.notes && s.notes.length) {
      timeHtml += '<ul class="notes">' + s.notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul>';
    }
    if (s && s.verification) {
      var v = s.verification;
      timeHtml += '<div class="verif"><div class="verif-title">' + esc(v.title || '확인 메모') +
        (v.checkedAt ? '<span>확인일 ' + esc(v.checkedAt) + '</span>' : '') + '</div>' +
        (v.notice ? '<p>' + esc(v.notice) + '</p>' : '') + '</div>';
    }

    els.detail.innerHTML =
      '<article class="boss">' +
        '<div class="boss-head">' +
          '<div><h2 class="boss-name">' + esc(b.name) + '</h2>' +
            '<div class="boss-cats">' + esc(cats) + (aliases.length ? ' · 다른 이름 ' + esc(aliases.join(', ')) : '') + '</div>' +
          '</div>' +
          (badge ? '<div class="boss-badges">' + badge + '</div>' : '') +
        '</div>' +
        '<p class="boss-sum' + (s && s.summary ? '' : ' none') + '">' + esc(sumText) + '</p>' +
        '<div class="boss-cols">' +
          '<section class="b-sec"><h3>출현 지역 <span class="cnt">' + b.areas.length + '곳</span></h3><ul class="area-list">' + areaHtml + '</ul></section>' +
          '<section class="b-sec"><h3>등장시간 자료</h3>' + timeHtml + '</section>' +
        '</div>' +
        '<div class="boss-foot">' +
          '<a class="ext-link" href="https://singgumtv.com/boss-book" target="_blank" rel="noopener">보스 도감 · 드랍 정보 <span aria-hidden="true">↗</span></a>' +
        '</div>' +
      '</article>';
  }

  function renderNotice() {
    var d = state.data; var src = d.scheduleSource || {};
    var h = '<h2>등장시간 자료 안내</h2>';
    if (d.scheduleNotice) h += '<p>' + esc(d.scheduleNotice) + '</p>';
    var inner = '';
    if (src.title) inner += '<p><b>' + esc(src.title) + '</b>' + (src.referenceDate ? ' <span class="nb-date">기준일 ' + esc(src.referenceDate) + '</span>' : '') + '</p>';
    var links = [];
    if (src.url) links.push('<a href="' + esc(src.url) + '" target="_blank" rel="noopener">정리글 원문 보기</a>');
    if (src.pdfUrl) links.push('<a href="' + esc(src.pdfUrl) + '" target="_blank" rel="noopener">시간표 PDF 보기</a>');
    if (links.length) inner += '<p class="nb-links">' + links.join(' · ') + '</p>';
    if (src.notice) inner += '<p class="nb-notice">' + esc(src.notice) + '</p>';
    if (d.scheduleCheckedAt) inner += '<p class="nb-checked">시간표 대조일 ' + esc(d.scheduleCheckedAt) + '</p>';
    if (inner) h += '<div class="nb-src">' + inner + '</div>';
    els.noticeBox.innerHTML = h;
  }

  /* ---------------- 지도 선택 시트 ---------------- */
  function renderSheet() {
    var maps = state.mapsByCat[state.cat] || [];
    var q = norm(state.sheetQuery || '');
    var list = q ? maps.filter(function (m) { return norm(m.name + ' ' + m.group + ' ' + m.floor).indexOf(q) !== -1; }) : maps;

    var groupSizes = {};
    maps.forEach(function (m) { groupSizes[m.group] = (groupSizes[m.group] || 0) + 1; });

    els.sheetInfo.textContent = list.length + ' / ' + maps.length + '개';
    if (!list.length) {
      els.sheetList.innerHTML = '<div class="sh-empty">검색어와 맞는 지도가 없습니다.</div>';
      return;
    }
    var html = '';
    var lastGroup = null;
    list.forEach(function (m) {
      if (m.group !== lastGroup) {
        lastGroup = m.group;
        if (groupSizes[m.group] > 1) {
          html += '<div class="sh-group">' + esc(m.group) + '<small>' + groupSizes[m.group] + '개 지도</small></div>';
        }
      }
      var metaParts = [];
      if (m.group && m.group !== m.name) metaParts.push(m.group);
      if (m.floor) metaParts.push(m.floor);
      if (m._dup) metaParts.push('같은 이름 ' + m._dup);
      var cnt = (state.bossCountByMap.get(m.id) || new Set()).size;
      html += '<button type="button" class="sh-item' + (m.id === state.mapId ? ' cur' : '') + '" data-map="' + esc(m.id) + '">' +
        '<span class="sh-main"><span class="sh-name">' + esc(m.name) + (m.id === state.mapId ? '<span class="now">현재</span>' : '') + '</span>' +
        '<span class="sh-meta">' + esc(metaParts.join(' · ') || '전체 지도') + '</span></span>' +
        (cnt ? '<span class="sh-cnt">보스 ' + cnt + '종</span>' : '') + '</button>';
    });
    els.sheetList.innerHTML = html;
    els.sheetList.scrollTop = 0;
  }

  function openSheet() {
    state.sheetQuery = '';
    els.sheetSearch.value = '';
    renderSheet();
    els.sheetBg.hidden = false;
    document.body.classList.add('no-scroll');
    setTimeout(function () { try { els.sheetSearch.focus({ preventScroll: true }); } catch (e) { } }, 40);
  }

  function closeSheet() {
    if (els.sheetBg.hidden) return;
    els.sheetBg.hidden = true;
    document.body.classList.remove('no-scroll');
    try { els.mapPicker.focus({ preventScroll: true }); } catch (e) { }
  }

  /* ---------------- 포인터 조작 ---------------- */
  function localPoint(e) {
    var r = els.viewport.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function onDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    cancelAnim();
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { els.viewport.setPointerCapture(e.pointerId); } catch (err) { }
    if (ptrs.size === 1) {
      drag = {
        id: e.pointerId, sx: e.clientX, sy: e.clientY,
        tx: state.view.tx, ty: state.view.ty,
        moved: false, target: e.target, pointerType: e.pointerType
      };
    } else if (ptrs.size === 2) {
      var pts = Array.from(ptrs.values());
      var a = pts[0], b = pts[1];
      var r = els.viewport.getBoundingClientRect();
      var mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top;
      pinch = {
        d0: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        s0: state.view.scale,
        cx: (mx - state.view.tx) / state.view.scale,
        cy: (my - state.view.ty) / state.view.scale
      };
      drag = null;
      els.viewport.classList.remove('dragging');
    }
  }

  function onMove(e) {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    var m = currentMap();
    if (!m) return;

    if (pinch && ptrs.size >= 2) {
      var pts = Array.from(ptrs.values());
      var a = pts[0], b = pts[1];
      var d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      var r = els.viewport.getBoundingClientRect();
      var mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top;
      var minS = state.minScale, maxS = state.minScale * ZOOM_MAX;
      var s = Math.min(maxS, Math.max(minS, pinch.s0 * d / pinch.d0));
      state.view = clampPan({ scale: s, tx: mx - pinch.cx * s, ty: my - pinch.cy * s });
      applyView();
      return;
    }
    if (drag && e.pointerId === drag.id) {
      var dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
      if (!drag.moved && Math.hypot(dx, dy) > 5) {
        drag.moved = true;
        els.viewport.classList.add('dragging');
      }
      if (drag.moved) {
        state.view = clampPan({ scale: state.view.scale, tx: drag.tx + dx, ty: drag.ty + dy });
        applyView();
      }
    }
  }

  function onUp(e) {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.delete(e.pointerId);
    try { els.viewport.releasePointerCapture(e.pointerId); } catch (err) { }
    if (pinch) {
      if (ptrs.size < 2) { pinch = null; drag = null; els.viewport.classList.remove('dragging'); }
      return;
    }
    if (drag && e.pointerId === drag.id) {
      var wasMoved = drag.moved;
      var target = drag.target;
      var ptype = drag.pointerType;
      els.viewport.classList.remove('dragging');
      drag = null;
      if (wasMoved || e.type !== 'pointerup') return;

      var hit = target && target.closest ? target.closest('[data-boss]') : null;
      if (hit) {
        var id = hit.getAttribute('data-boss');
        if (id && id !== state.bossId) selectBoss(id, { jump: false });
        return;
      }
      if (ptype !== 'mouse') {
        var now = performance.now();
        var lt = state.lastTap;
        if (lt && now - lt.t < 320 && Math.abs(e.clientX - lt.x) < 28 && Math.abs(e.clientY - lt.y) < 28) {
          state.lastTap = null;
          var p = localPoint(e);
          zoomAtPoint(p.x, p.y, 1.8, true);
        } else {
          state.lastTap = { t: now, x: e.clientX, y: e.clientY };
        }
      }
    }
  }

  function onWheel(e) {
    e.preventDefault();
    var p = localPoint(e);
    var dy = e.deltaY;
    if (e.deltaMode === 1) dy *= 16;
    else if (e.deltaMode === 2) dy *= 100;
    var factor = Math.exp(-dy * 0.0018);
    cancelAnim();
    zoomAtPoint(p.x, p.y, factor, false);
  }

  function onDblClick(e) {
    if (e.target && e.target.closest && e.target.closest('[data-boss]')) return;
    var p = localPoint(e);
    cancelAnim();
    zoomAtPoint(p.x, p.y, 1.8, true);
  }

  function onViewportKey(e) {
    var handled = true;
    if (e.key === '+' || e.key === '=') zoomCenter(1.35, true);
    else if (e.key === '-' || e.key === '_') zoomCenter(1 / 1.35, true);
    else if (e.key === 'ArrowLeft') panBy(70, 0);
    else if (e.key === 'ArrowRight') panBy(-70, 0);
    else if (e.key === 'ArrowUp') panBy(0, 70);
    else if (e.key === 'ArrowDown') panBy(0, -70);
    else if (e.key === '0' || e.key === 'Home') fitFull(true);
    else handled = false;
    if (handled) e.preventDefault();
  }

  function panBy(dx, dy) {
    cancelAnim();
    setView({ scale: state.view.scale, tx: state.view.tx + dx, ty: state.view.ty + dy }, true);
  }

  /* ---------------- 리사이즈 ---------------- */
  function handleResize() {
    if (!state.data) return;
    var m = currentMap();
    var sz = vpSize();
    if (!m || !sz.w || !sz.h) return;
    if (sz.w === state.vw && sz.h === state.vh) return;
    var oldW = state.vw || sz.w, oldH = state.vh || sz.h;
    var cx = (oldW / 2 - state.view.tx) / state.view.scale;
    var cy = (oldH / 2 - state.view.ty) / state.view.scale;
    var zf = state.minScale > 0 ? state.view.scale / state.minScale : 1;
    state.minScale = computeMinScale();
    var ns = Math.min(state.minScale * ZOOM_MAX, Math.max(state.minScale, state.minScale * zf));
    state.view = clampPan({ scale: ns, tx: sz.w / 2 - cx * ns, ty: sz.h / 2 - cy * ns });
    applyView();
  }

  /* ---------------- 영역(상세 목록) 클릭 ---------------- */
  function onAreaClick(areaId) {
    var b = selectedBoss();
    if (!b) return;
    var a = null;
    for (var i = 0; i < b.areas.length; i++) if (b.areas[i].id === areaId) { a = b.areas[i]; break; }
    if (!a || !a._geo || !a._geo.drawable) return;
    var g = a._geo;
    if (a.mapId !== state.mapId) {
      setMap(a.mapId);       // 지도가 바뀌면 오버레이·목록도 새로 그려진다
    }
    fitGeos([g], true);
    if (window.matchMedia && window.matchMedia('(max-width: 999px)').matches) {
      var card = els.viewport.closest('.map-card');
      if (card) { try { card.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { } }
    }
  }

  /* ---------------- 초기화 ---------------- */
  function cacheEls() {
    els.tabs = $('#tabs');
    els.filters = $('#filters');
    els.filtersToggle = $('#filtersToggle');
    els.ftCount = $('#ftCount');
    els.q = $('#q');
    els.scope = $('#scope');
    els.areaSel = $('#areaSel');
    els.timeSel = $('#timeSel');
    els.resultCount = $('#resultCount');
    els.results = $('#results');
    els.mapPicker = $('#mapPicker');
    els.mpName = $('#mpName');
    els.mpMeta = $('#mpMeta');
    els.mhMapName = $('#mhMapName');
    els.mhMapSub = $('#mhMapSub');
    els.mhSel = $('#mhSel');
    els.viewport = $('#viewport');
    els.world = $('#world');
    els.vpMsg = $('#vpMsg');
    els.vpLoading = $('#vpLoading');
    els.zoomOut = $('#zoomOut');
    els.zoomIn = $('#zoomIn');
    els.zoomVal = $('#zoomVal');
    els.btnFit = $('#btnFit');
    els.btnSel = $('#btnSel');
    els.chkOthers = $('#chkOthers');
    els.detail = $('#detail');
    els.noticeBox = $('#noticeBox');
    els.dataNote = $('#dataNote');
    els.dataAsOf = $('#dataAsOf');
    els.dataStatus = $('#dataStatus');
    els.sheetBg = $('#sheetBg');
    els.sheetClose = $('#sheetClose');
    els.sheetSearch = $('#sheetSearch');
    els.sheetInfo = $('#sheetInfo');
    els.sheetList = $('#sheetList');
    els.overlay = null;
  }

  function bindUi() {
    els.tabs.addEventListener('click', function (e) {
      var t = e.target.closest ? e.target.closest('.tab') : null;
      if (!t) return;
      var cat = t.getAttribute('data-cat');
      if (!cat || cat === state.cat) return;
      state.cat = cat;
      var list = state.mapsByCat[cat] || [];
      if (!list.length) return;
      renderTabs();
      setMap(list[0].id);
    });

    els.filtersToggle.addEventListener('click', function () {
      var open = els.filters.classList.toggle('open');
      els.filtersToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });

    els.q.addEventListener('input', function () { state.query = els.q.value; refilter(); });
    els.scope.addEventListener('change', function () { state.scope = els.scope.value; refilter(); });
    els.areaSel.addEventListener('change', function () { state.areaFilter = els.areaSel.value; refilter(); });
    els.timeSel.addEventListener('change', function () { state.timeFilter = els.timeSel.value; refilter(); });

    els.results.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('.res') : null;
      if (!btn) return;
      var id = btn.getAttribute('data-boss');
      if (id) selectBoss(id, { jump: true, scrollMap: true });
    });

    els.mapPicker.addEventListener('click', openSheet);
    els.sheetClose.addEventListener('click', closeSheet);
    els.sheetBg.addEventListener('click', function (e) { if (e.target === els.sheetBg) closeSheet(); });
    els.sheetSearch.addEventListener('input', function () { state.sheetQuery = els.sheetSearch.value; renderSheet(); });
    els.sheetList.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('.sh-item') : null;
      if (!btn) return;
      var id = btn.getAttribute('data-map');
      closeSheet();
      if (id) setMap(id);
      else return;
      if (!state.selGeos.length) showMsg('이 지도에는 선택한 보스의 후보 구역이 없습니다.');
    });

    els.zoomIn.addEventListener('click', function () { zoomCenter(1.4, true); });
    els.zoomOut.addEventListener('click', function () { zoomCenter(1 / 1.4, true); });
    els.btnFit.addEventListener('click', function () { cancelAnim(); fitFull(true); });
    els.btnSel.addEventListener('click', function () {
      cancelAnim();
      if (state.selGeos.length) fitToSelection(true);
      else if (selectedBoss()) showMsg('이 지도에는 ' + selectedBoss().name + '의 후보 구역이 없습니다. 다른 지도를 골라 보세요.');
      else showMsg('먼저 보스를 선택하세요.');
    });

    els.chkOthers.addEventListener('change', function () {
      state.showOthers = els.chkOthers.checked;
      buildOverlay();
    });

    els.detail.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-area]') : null;
      if (btn) onAreaClick(btn.getAttribute('data-area'));
    });

    els.viewport.addEventListener('pointerdown', onDown);
    els.viewport.addEventListener('pointermove', onMove);
    els.viewport.addEventListener('pointerup', onUp);
    els.viewport.addEventListener('pointercancel', onUp);
    els.viewport.addEventListener('wheel', onWheel, { passive: false });
    els.viewport.addEventListener('dblclick', onDblClick);
    els.viewport.addEventListener('keydown', onViewportKey);

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !els.sheetBg.hidden) closeSheet();
    });

    window.addEventListener('resize', handleResize);
    window.addEventListener('orientationchange', function () { setTimeout(handleResize, 120); });
    if (window.ResizeObserver) {
      try { new ResizeObserver(handleResize).observe(els.viewport); } catch (e) { }
    }
  }

  function showLoadError(err) {
    els.vpLoading.textContent = '보스 지도 데이터를 불러오지 못했습니다.';
    els.detail.innerHTML = '<div class="detail-empty">데이터를 불러오는 중 문제가 생겼습니다. 페이지를 새로 고침해 보세요.</div>';
    if (window.console && console.error) console.error('boss-map data load failed', err);
  }

  function init() {
    cacheEls();
    bindUi();

    fetch('data.json')
      .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
      .then(function (data) {
        state.data = data;
        prepData(data);

        els.dataNote.textContent = data.note || '';
        els.dataAsOf.textContent = data.asOf || '–';
        els.dataStatus.textContent = data.status || '참고 정보';

        renderTabs();
        fillAreaOptions();
        renderNotice();

        // 처음 지도: 보스가 가장 많은 '아덴 대륙'(있으면), 없으면 필드 첫 지도
        var firstCat = (state.mapsByCat.field && state.mapsByCat.field.length) ? 'field' : data.categories[0].id;
        state.cat = firstCat;
        var initMap = state.mapsById.get('aden');
        if (!initMap || initMap.category !== state.cat) initMap = state.mapsByCat[firstCat][0];
        state.mapId = initMap.id;

        // 처음 선택 보스: 현재 지도 범위 첫 결과
        state.bossId = null;
        var list = computeFiltered();
        if (list.length) state.bossId = list[0].id;

        renderTabs();
        renderResults();
        renderMap();
        if (state.selGeos.length) fitToSelection(false); else fitFull(false);
        renderDetail();
      })
      .catch(showLoadError);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
