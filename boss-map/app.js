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
  var KIND_RANK = { fixed: 0, window: 0, sequence: 0, availability: 1, interval: 2, review: 4 };

  var state = {
    data: null,
    maps: [], mapsByCat: {}, mapsById: new Map(),
    bosses: [], bossesById: new Map(), bossCountByMap: new Map(),
    cat: 'field', mapId: null, bossId: null,
    scope: 'map', areaFilter: '', timeFilter: 'all', query: '',
    showOthers: true, showTimes: true,
    badges: [], badgeItems: [], badgeLayoutScale: 0, badgeRaf: 0,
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

  /* ---------------- 리젠 시간 배지 문구 ---------------- */
  function dayShort(days) {
    if (!days) return '';
    var t = String(days).trim();
    if (!t || t.indexOf('미기재') !== -1) return '';
    if (t === '매일') return t;
    return t.replace(/요일/g, '');
  }
  function compTime(disp) {
    var s = String(disp == null ? '' : disp).trim();
    var m = s.match(/^(\d{1,2}):00\s*[–\-~]\s*(\d{1,2}):00$/);
    if (m) return (+m[1]) + '–' + (+m[2]) + '시';
    if (s.indexOf(' · ') !== -1) {
      var parts = s.split(' · ');
      var allHour = true;
      for (var i = 0; i < parts.length; i++) if (!/^\d{2}:00$/.test(parts[i])) { allHour = false; break; }
      if (allHour) return parts.map(function (p) { return p.slice(0, 2); }).join('·') + '시';
    }
    return s;
  }
  /* 보스·구역 → 지도 배지에 넣을 짧은 리젠 시간 문구와 종류 */
  function badgeFor(boss, area) {
    var s = boss.schedule || {};
    var rows = s.rows || [];
    if (!rows.length) return { text: '시간 미확인', cls: 'k-unknown', rank: 5 };
    var spec = [], gen = [], i;
    for (i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (r.mapIds && r.mapIds.length) { if (r.mapIds.indexOf(area.mapId) !== -1) spec.push(r); }
      else gen.push(r);
    }
    var use = spec.length ? spec : (gen.length ? gen : rows);
    var nonrev = [];
    for (i = 0; i < use.length; i++) if (use[i].kind !== 'review') nonrev.push(use[i]);
    if (!nonrev.length) return { text: '검토', cls: 'k-review', rank: 4 };
    nonrev.sort(function (a, b) {
      var ra = KIND_RANK[a.kind] != null ? KIND_RANK[a.kind] : 3;
      var rb = KIND_RANK[b.kind] != null ? KIND_RANK[b.kind] : 3;
      return ra - rb;
    });
    var best = nonrev[0];
    var kind = best.kind || '';
    var disp = best.display || '';
    var days = dayShort(best.days);
    var text = disp, cls = 'k-fixed', rank = 0;
    if (kind === 'interval') {
      var mins = [], dispSet = {};
      for (i = 0; i < nonrev.length; i++) if (nonrev[i].kind === 'interval') { dispSet[nonrev[i].display] = 1; if (nonrev[i].minutes) mins.push(nonrev[i].minutes); }
      var distinct = Object.keys(dispSet);
      if (distinct.length > 1) {
        mins = uniq(mins).sort(function (a, b) { return a - b; });
        var hh = mins.length > 0;
        for (i = 0; i < mins.length; i++) if (mins[i] % 60 !== 0) { hh = false; break; }
        text = hh ? mins.map(function (m) { return m / 60; }).join('·') + '시간' : disp;
      } else text = disp;
      cls = 'k-interval'; rank = 2;
    } else if (kind === 'availability') {
      text = (days ? days + ' ' : '') + compTime(disp);
      cls = 'k-cond'; rank = 1;
    } else if (kind === 'window') {
      var wins = [];
      for (i = 0; i < nonrev.length; i++) if (nonrev[i].kind === 'window') wins.push(nonrev[i]);
      if (wins.length > 1) {
        var hrs = [], ok = true;
        for (i = 0; i < wins.length; i++) {
          var mm = String(wins[i].display || '').match(/^(\d{1,2}):\d\d/);
          if (mm) hrs.push(+mm[1]); else ok = false;
        }
        hrs = uniq(hrs);
        text = (ok && hrs.length > 1) ? ((days ? days + ' ' : '') + hrs.join('·') + '시') : ((days ? days + ' ' : '') + disp);
      } else {
        text = (days && disp.indexOf(days) !== 0) ? days + ' ' + compTime(disp) : disp;
      }
      cls = 'k-fixed'; rank = 0;
    } else if (kind === 'fixed' || kind === 'sequence') {
      text = (days && disp.indexOf(days) !== 0) ? days + ' ' + compTime(disp) : compTime(disp);
      cls = 'k-fixed'; rank = 0;
    } else {
      text = disp; cls = 'k-fixed'; rank = 0;
    }
    if (s.status === 'conflict') { cls += ' conflict'; text += '·차이'; }
    else if (s.status === 'season') { cls += ' season'; text = '시즌4 ' + text; }
    return { text: text, cls: cls, rank: rank };
  }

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
    var others = [], sels = [], marks = [], bItems = [];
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
          bItems.push({ boss: ob, area: oa, geo: og, sel: false });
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
        bItems.push({ boss: sel, area: a, geo: g, sel: true, no: n });
      }
    }

    svg.innerHTML = '<g>' + others.join('') + '</g><g>' + sels.join('') + '</g><g>' + marks.join('') + '</g>';
    state.selGeos = geos;
    state.selNo = noMap;
    state.badgeItems = bItems;
    state.badges = [];
    applyView();
    renderBadges();
    updateHead();
  }

  /* ---------------- 리젠 시간 배지 (지도 핀·구역 위 pill) ---------------- */
  var _twCache = {};

  function measureBadgeText(text, fs) {
    var key = fs + '|' + text;
    if (_twCache[key] != null) return _twCache[key];
    var svg = els.overlay;
    if (!svg) return text.length * 9;
    var meas = svg.querySelector('.tb-measure');
    if (!meas) {
      var holder = document.createElementNS(SVG_NS, 'g');
      holder.setAttribute('class', 'inv tb-measure-wrap');
      meas = document.createElementNS(SVG_NS, 'text');
      meas.setAttribute('class', 'tb-tx tb-measure');
      holder.appendChild(meas);
      svg.appendChild(holder);
    }
    meas.style.fontSize = fs + 'px';
    meas.textContent = text;
    var w = 0;
    try { w = meas.getComputedTextLength(); } catch (e) { w = 0; }
    if (!w || !isFinite(w)) w = text.length * 9;
    _twCache[key] = w;
    return w;
  }

  function renderBadges() {
    var svg = els.overlay;
    if (!svg) { state.badges = []; return; }
    var old = svg.querySelector('.badges');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    state.badges = [];
    var items = state.badgeItems || [];
    if (!state.showTimes || !items.length) return;
    var g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('class', 'badges');
    var html = '';
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var bi = badgeFor(it.boss, it.area);
      it.text = bi.text; it.cls = bi.cls; it.rank = bi.rank;
      var gg = it.geo;
      html += '<g class="tbadge ' + bi.cls + (it.sel ? ' sel' : '') + '" data-bi="' + i + '" data-boss="' + esc(it.boss.id) + '" transform="translate(' + round1(gg.cx) + ' ' + round1(gg.cy) + ')">' +
        '<g class="inv"><g class="tb-o">' +
        '<rect class="tb-ring"></rect>' +
        '<rect class="tb-bg"></rect>' +
        '<circle class="tb-dot" r="3"></circle>' +
        '<text class="tb-tx">' + esc(it.text) + '</text>' +
        '<title>' + esc(it.boss.name + (it.sel ? ' ' + it.no + '번' : '') + ' · ' + it.area.name + ' · ' + it.text) + '</title>' +
        '</g></g></g>';
    }
    g.innerHTML = html;
    svg.appendChild(g);
    var nodes = g.querySelectorAll('.tbadge');
    for (var j = 0; j < nodes.length && j < items.length; j++) {
      var item = items[j], node = nodes[j];
      item.el = node;
      item.o = node.querySelector('.tb-o');
      item.tx = node.querySelector('.tb-tx');
      item.bg = node.querySelector('.tb-bg');
      item.ring = node.querySelector('.tb-ring');
      item.dot = node.querySelector('.tb-dot');
      var geo = item.geo;
      if (geo.isPoint) {
        var rr = item.sel ? 14 : 7;
        item.mb = [geo.cx - rr, geo.cy - rr, geo.cx + rr, geo.cy + rr];
      } else {
        var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (var q = 0; q < geo.pts.length; q++) {
          var p = geo.pts[q];
          if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0];
          if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1];
        }
        item.mb = [x0, y0, x1, y1];
      }
      item.gx = geo.cx; item.gy = geo.cy;
      item.ord = j;
      state.badges.push(item);
    }
    layoutBadges();
  }

  function rectHit(r, p) { return r[2] > p[0] && r[0] < p[2] && r[3] > p[1] && r[1] < p[3]; }

  /* 화면(px) 기준으로 배지 크기를 고정하고, 겹치는 배지는 위·아래·좌·우로 밀거나 숨긴다.
     같은 문구의 가까운 마커들은 하나로 묶어 "×N" 으로 표시한다. */
  function layoutBadges() {
    var items = state.badges;
    if (!items || !items.length) return;
    var s = state.view.scale || 1;
    state.badgeLayoutScale = s;
    state.badgeLayoutTx = state.view.tx;
    state.badgeLayoutTy = state.view.ty;
    var compact = state.vw > 0 && state.vw < 560;
    var CLUSTER_R = compact ? 38 : 46, GAP = 3;
    var vL = -state.view.tx, vR = vL + state.vw, vT = -state.view.ty, vB = vT + state.vh;
    var doClamp = state.vw > 0 && state.vh > 0;
    var i, it;
    for (i = 0; i < items.length; i++) {
      it = items[i];
      it._sx = it.gx * s; it._sy = it.gy * s;
      it._mb = [it.mb[0] * s, it.mb[1] * s, it.mb[2] * s, it.mb[3] * s];
    }
    var units = [], clByText = {};
    for (i = 0; i < items.length; i++) {
      it = items[i];
      if (it.sel) {
        units.push({ members: [it], rep: it, sel: true, text: it.text, rank: -1, ord: it.ord });
        continue;
      }
      var arr = clByText[it.text] || (clByText[it.text] = []);
      var u = null;
      for (var k = 0; k < arr.length; k++) {
        var c = arr[k];
        if (Math.hypot(c._cx - it._sx, c._cy - it._sy) <= CLUSTER_R && c.members.length < 24) { u = c; break; }
      }
      if (!u) {
        u = { members: [it], rep: it, sel: false, text: it.text, rank: it.rank, ord: it.ord, _sumx: it._sx, _sumy: it._sy, _cx: it._sx, _cy: it._sy };
        arr.push(u); units.push(u);
      } else {
        u.members.push(it);
        u._sumx += it._sx; u._sumy += it._sy;
        u._cx = u._sumx / u.members.length; u._cy = u._sumy / u.members.length;
      }
    }
    // 보여 줄 우선순위: 선택 보스 → 종류(정해진 시각 > 조건 > 간격 > 검토 > 미확인)
    units.sort(function (a, b) {
      if (a.sel !== b.sel) return a.sel ? -1 : 1;
      if (a.rank !== b.rank) return a.rank - b.rank;
      return a.ord - b.ord;
    });
    // 다른 마커(점·선택 원)를 가리지 않도록 작은 금지 영역
    var keeps = [];
    for (i = 0; i < items.length; i++) {
      it = items[i];
      if (it.sel || it.geo.isPoint) {
        var hh = it.sel ? 13 : 6.5;
        keeps.push({ it: it, r: [it._sx - hh, it._sy - hh, it._sx + hh, it._sy + hh] });
      }
    }
    var placed = [];
    for (var ui = 0; ui < units.length; ui++) {
      var un = units[ui];
      var n = un.members.length;
      var label = n > 1 ? un.text + ' ×' + n : un.text;
      var big = un.sel;
      var fs = big ? (compact ? 11.5 : 13.5) : (compact ? 10.5 : 12.5);
      var bh = big ? (compact ? 21 : 25) : (compact ? 19 : 22);
      var padL = big ? (compact ? 8 : 10) : (compact ? 6 : 8);
      var padR = big ? (compact ? 9 : 11) : (compact ? 7 : 9);
      var dotGap = compact ? 4 : 5;
      var tw = measureBadgeText(label, fs);
      var bw = padL + 6 + dotGap + tw + padR;
      un.w = bw; un.h = bh; un.label = label;
      var box;
      if (big) box = un.rep._mb;
      else if (n > 1) box = [un._cx - 3, un._cy - 3, un._cx + 3, un._cy + 3];
      else box = un.rep._mb;
      var ax = (box[0] + box[2]) / 2, ay = (box[1] + box[3]) / 2;
      if (doClamp && (ax < vL - 1 || ax > vR + 1 || ay < vT - 1 || ay > vB + 1)) {
        for (var hv = 0; hv < un.members.length; hv++) un.members[hv].el.style.display = 'none';
        continue;
      }
      var top = box[1], bot = box[3], lf = box[0], rt = box[2];
      var step = bh + 3;
      var cands = [
        [ax, top - 4 - bh / 2],
        [ax, bot + 4 + bh / 2],
        [rt + 5 + bw / 2, ay],
        [lf - 5 - bw / 2, ay],
        [ax, top - 4 - bh / 2 - step],
        [ax, bot + 4 + bh / 2 + step],
        [ax, top - 4 - bh / 2 - step * 2],
        [ax, bot + 4 + bh / 2 + step * 2],
        [rt + 5 + bw / 2, top - 4 - bh / 2],
        [lf - 5 - bw / 2, top - 4 - bh / 2],
        [ax, top - 4 - bh / 2 - step * 3]
      ];
      var chosen = null;
      for (var ci = 0; ci < cands.length; ci++) {
        var cc = cands[ci];
        var cxx = cc[0], cyy = cc[1];
        if (doClamp) {
          var minx = vL + 4 + bw / 2, maxx = vR - 4 - bw / 2;
          if (minx <= maxx) cxx = Math.min(maxx, Math.max(minx, cxx));
          var miny = vT + 2 + bh / 2, maxy = vB - 2 - bh / 2;
          if (miny <= maxy) cyy = Math.min(maxy, Math.max(miny, cyy));
        }
        var rect = [cxx - bw / 2, cyy - bh / 2, cxx + bw / 2, cyy + bh / 2];
        var hit = false;
        for (var pi = 0; pi < placed.length; pi++) if (rectHit(rect, placed[pi])) { hit = true; break; }
        if (!hit) {
          for (var kk = 0; kk < keeps.length; kk++) {
            var ko = keeps[kk];
            if (un.members.indexOf(ko.it) !== -1) continue;
            if (rectHit(rect, ko.r)) { hit = true; break; }
          }
        }
        if (!hit) { chosen = [cxx, cyy]; break; }
      }
      if (!chosen) {
        if (big) chosen = cands[0];
        else {
          for (var h = 0; h < un.members.length; h++) un.members[h].el.style.display = 'none';
          continue;
        }
      }
      placed.push([chosen[0] - bw / 2 - GAP, chosen[1] - bh / 2 - GAP, chosen[0] + bw / 2 + GAP, chosen[1] + bh / 2 + GAP]);
      var rep = un.rep;
      for (var m = 0; m < un.members.length; m++) {
        un.members[m].el.style.display = (un.members[m] === rep) ? '' : 'none';
      }
      rep.el.style.display = '';
      rep.tx.textContent = label;
      rep.bg.setAttribute('x', round1(-bw / 2)); rep.bg.setAttribute('y', round1(-bh / 2));
      rep.bg.setAttribute('width', round1(bw)); rep.bg.setAttribute('height', bh);
      rep.bg.setAttribute('rx', bh / 2);
      rep.ring.setAttribute('x', round1(-bw / 2 - 3.5)); rep.ring.setAttribute('y', round1(-bh / 2 - 3.5));
      rep.ring.setAttribute('width', round1(bw + 7)); rep.ring.setAttribute('height', bh + 7);
      rep.ring.setAttribute('rx', bh / 2 + 3.5);
      rep.dot.setAttribute('cx', round1(-bw / 2 + padL + 3)); rep.dot.setAttribute('cy', 0);
      rep.dot.setAttribute('r', compact ? 2.6 : 3);
      rep.tx.style.fontSize = fs + 'px';
      rep.tx.setAttribute('x', round1(-bw / 2 + padL + 6 + dotGap)); rep.tx.setAttribute('y', round1(fs * 0.36));
      rep.o.setAttribute('transform', 'translate(' + round1(chosen[0] - rep._sx) + ' ' + round1(chosen[1] - rep._sy) + ')');
    }
  }

  function scheduleBadgeLayout() {
    if (state.badgeRaf) return;
    state.badgeRaf = requestAnimationFrame(function () {
      state.badgeRaf = 0;
      layoutBadges();
    });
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
    if (state.badges && state.badges.length && (!state.badgeLayoutScale || Math.abs(v.scale - state.badgeLayoutScale) > state.badgeLayoutScale * 0.003 || Math.abs(v.tx - state.badgeLayoutTx) > 1.5 || Math.abs(v.ty - state.badgeLayoutTy) > 1.5)) scheduleBadgeLayout();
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
    els.btnTimes = $('#btnTimes');
    els.btnTimesTx = $('#btnTimesTx');
    els.mapLegend = $('#mapLegend');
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

    els.btnTimes.addEventListener('click', function () {
      state.showTimes = !state.showTimes;
      els.btnTimes.classList.toggle('on', state.showTimes);
      els.btnTimes.setAttribute('aria-pressed', state.showTimes ? 'true' : 'false');
      els.btnTimesTx.textContent = state.showTimes ? '리젠 시간 ON' : '리젠 시간 OFF';
      if (els.mapLegend) els.mapLegend.classList.toggle('times-off', !state.showTimes);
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
        if (document.fonts && document.fonts.ready) {
          document.fonts.ready.then(function () { if (state.badges && state.badges.length) layoutBadges(); });
        }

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
