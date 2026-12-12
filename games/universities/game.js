import { FEED_SIZE, LOCAL_PLAYER } from '../shared/localroom.js';
import { runStandalone } from '../shared/standalone.js';
import { norm } from '../shared/norm.js';
import { loadErrorText } from '../shared/publicmode.js';

// The page only shows the game. A local room (the shell's, or this page's own when it is opened
// outside the shell) matches the answers and keeps the state; the page draws its snapshot and
// events and sends it the host's commands.
(() => {
  'use strict';

  // Key the Discord bot uses to keep this game's scores apart from the others.
  const GAME = 'universities';
  const CATEGORIES = [
    { key: 'university', label: '大學' },
    { key: 'tech', label: '科技大學' },
    { key: 'junior', label: '專科（護專）' },
  ];
  const REGIONS = [
    { key: 'all', label: '全台', counties: null },
    { key: 'taipei', label: '雙北', counties: ['臺北市', '新北市'] },
    { key: 'north', label: '北部', counties: ['基隆市', '臺北市', '新北市', '桃園市', '新竹市', '新竹縣', '宜蘭縣'] },
    { key: 'central', label: '中部', counties: ['苗栗縣', '臺中市', '彰化縣', '南投縣', '雲林縣'] },
    { key: 'south', label: '南部', counties: ['嘉義市', '嘉義縣', '臺南市', '高雄市', '屏東縣', '澎湖縣'] },
    { key: 'east', label: '東部', counties: ['花蓮縣', '臺東縣'] },
  ];
  // Kinmen is drawn in its own box so the main island can stay large.
  const INSET_COUNTY = '金門縣';
  // Matsu has no schools in the MOE list, so it is left off the map.
  const HIDDEN_COUNTIES = new Set(['連江縣']);
  const VIEW = { width: 800, height: 900 };
  const LABEL_ZOOM = 2.2;
  const RANK_SIZE = 5;
  const TOAST_MS = 2600;
  const RANKS = [
    [100, '全破，行走的招生簡章'],
    [80, '大學博覽會常客'],
    [60, '升學顧問等級'],
    [40, '考生家長程度'],
    [20, '只記得自己的學校'],
    [0, '先去翻一下招生簡章'],
  ];

  // Inside the shell page this game sits in an iframe and the shell owns the room and the Discord connection.
  const embedded = window.parent !== window;

  const $ = (id) => document.getElementById(id);
  const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  // What the page shows: load() rebuilds it from a snapshot and apply() changes it per event.
  // Each school's own marks (found, by, item) are kept on its entry in `nodes`.
  const state = {
    schools: [], // public.json: id, category, county and coordinates, no names
    latest: null,
    unlocked: [], // found ids, oldest first
    over: false,
    revealed: false,
    timer: { started: false, bankedMs: 0, runStart: null, stoppedMs: null }, // the room's clock
    clockOffset: 0, // the room's time minus Date.now()
    timerId: null,
    active: true, // false while another game's tab is on screen
    host: null, // sends commands to the room; set by load()
    zoomK: 1,
  };
  // id -> { dot, label, bubble, inset, x, y, found, by, item }. item is the school's record from the
  // room (name, short, county...), known only once the school is found or the answers are revealed.
  const nodes = new Map();
  const isFound = (s) => nodes.get(s.id).found;

  // ---------- timer ----------

  // The room runs the clock; the page shows it and counts the seconds while it runs.
  function elapsed() {
    const { bankedMs, runStart, stoppedMs } = state.timer;
    if (stoppedMs !== null) return Math.floor(stoppedMs / 1000);
    const running = runStart === null ? 0 : Math.max(0, Date.now() + state.clockOffset - runStart);
    return Math.floor((bankedMs + running) / 1000);
  }

  function formatTime(sec) {
    const pad = (n) => String(n).padStart(2, '0');
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    return (h ? `${h}:${pad(m)}` : pad(m)) + `:${pad(sec % 60)}`;
  }

  function renderTimer() {
    $('timer').textContent = formatTime(elapsed());
  }

  function setTimer(timer) {
    state.timer = timer;
    const running = timer.runStart !== null && timer.stoppedMs === null;
    if (running && state.timerId === null) state.timerId = setInterval(renderTimer, 1000);
    if (!running && state.timerId !== null) {
      clearInterval(state.timerId);
      state.timerId = null;
    }
    renderTimer();
  }

  // ---------- map ----------

  let svg;
  let zoomable;
  let insetLayer;
  let mainProj;
  let zoomBehavior;

  function drawMap(topo) {
    svg = d3.select('#map').attr('viewBox', `0 0 ${VIEW.width} ${VIEW.height}`);
    const counties = topojson.feature(topo, topo.objects.counties).features;
    const nameOf = (f) => norm(f.properties.COUNTYNAME);
    const main = counties.filter((f) => nameOf(f) !== INSET_COUNTY && !HIDDEN_COUNTIES.has(nameOf(f)));
    const inset = counties.find((f) => nameOf(f) === INSET_COUNTY);

    mainProj = d3.geoMercator().fitExtent([[20, 20], [VIEW.width - 20, VIEW.height - 20]],
      { type: 'FeatureCollection', features: main });
    const box = { x: 16, y: 16, w: 170, h: 120 };
    const insetProj = d3.geoMercator()
      .fitExtent([[box.x + 10, box.y + 26], [box.x + box.w - 10, box.y + box.h - 10]], inset);

    zoomable = svg.append('g');
    zoomable.append('g').selectAll('path').data(main).join('path')
      .attr('class', 'county').attr('d', d3.geoPath(mainProj));

    insetLayer = svg.append('g');
    insetLayer.append('rect').attr('class', 'inset-frame')
      .attr('x', box.x).attr('y', box.y).attr('width', box.w).attr('height', box.h).attr('rx', 3);
    insetLayer.append('text').attr('class', 'inset-title').attr('x', box.x + 10).attr('y', box.y + 18).text('金門');
    insetLayer.append('path').datum(inset).attr('class', 'county').attr('d', d3.geoPath(insetProj));

    // Labels go below the dots so a label's halo can never hide a school.
    const mainLabels = zoomable.append('g');
    const insetLabels = insetLayer.append('g');
    const layers = {
      main: { labels: mainLabels, dots: zoomable.append('g') },
      inset: { labels: insetLabels, dots: insetLayer.append('g') },
    };
    for (const s of state.schools) {
      const isInset = s.county === INSET_COUNTY;
      const [x, y] = (isInset ? insetProj : mainProj)([s.lon, s.lat]);
      const layer = isInset ? layers.inset : layers.main;
      const dot = layer.dots.append('ellipse')
        .attr('class', `dot ${s.category}`).attr('cx', x).attr('cy', y)
        .on('mouseenter', (event) => showTip(event, s.id))
        .on('mousemove', (event) => moveTip(event))
        .on('mouseleave', hideTip);
      // The label gets its text only when the school is found or revealed.
      const label = layer.labels.append('text').attr('class', 'label').attr('x', x).attr('y', y);
      nodes.set(s.id, { ...nodes.get(s.id), dot, label, inset: isInset, x, y, found: false, by: null, item: null });
    }

    zoomBehavior = d3.zoom()
      .scaleExtent([1, 14])
      // Some slack around the island so Taipei, at the top edge, can be dragged to the middle.
      .translateExtent([[-250, -250], [VIEW.width + 250, VIEW.height + 250]])
      .on('zoom', (event) => {
        zoomable.attr('transform', event.transform);
        state.zoomK = event.transform.k;
        // The Kinmen box only makes sense in the whole-island view; zoomed in it would hide schools.
        insetLayer.classed('away', state.zoomK > 1.15);
        // A drag or wheel by the player means no preset region is selected any more.
        if (event.sourceEvent) setRegionPressed(null);
        hideTip();
        updateScale();
      });
    svg.call(zoomBehavior).on('dblclick.zoom', null);
    $('zoomIn').onclick = () => svg.transition().duration(250).call(zoomBehavior.scaleBy, 1.6);
    $('zoomOut').onclick = () => svg.transition().duration(250).call(zoomBehavior.scaleBy, 1 / 1.6);
    renderRegions();
    updateScale();
  }

  function updateScale() {
    for (const [id, n] of nodes) {
      const scale = n.inset ? 1 : state.zoomK;
      const r = (n.found ? 5.6 : 4.2) / Math.pow(scale, 0.75);
      n.dot.attr('rx', r * 0.82).attr('ry', r * 1.1);
      n.r = r * 1.1;
      n.scale = scale;
      n.fontSize = 12 / Math.pow(scale, 0.85);
      // The zoom scales strokes too, so the halo is divided by the scale to stay 3px on screen.
      n.label.attr('font-size', n.fontSize).style('stroke-width', `${3 / scale}px`);
      placeLabel(n, LABEL_SPOTS[0]);
      updateLabel(id);
    }
    declutterLabels();
  }

  let declutterQueued = false;

  const LABEL_GAP = 2;
  const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  // Where a label may sit around its dot, in the order they are tried.
  const LABEL_SPOTS = ['right', 'left', 'above', 'below'];

  function placeLabel(n, spot) {
    const gap = 2 / n.scale;
    const pos = {
      right: ['start', n.r + gap, n.fontSize * 0.35],
      left: ['end', -(n.r + gap), n.fontSize * 0.35],
      above: ['middle', 0, -(n.r + gap)],
      below: ['middle', 0, n.r + gap + n.fontSize * 0.85],
    }[spot];
    n.label.attr('text-anchor', pos[0]).attr('dx', pos[1]).attr('dy', pos[2]);
  }

  /**
   * Give each shown label the first spot around its dot that does not overlap a
   * label already placed or another school's dot; newest finds go first and
   * labels with no free spot are hidden until the player zooms in.
   */
  function declutterLabels() {
    if (declutterQueued) return;
    declutterQueued = true;
    // A timer rather than requestAnimationFrame, which never fires while the tab is hidden.
    setTimeout(() => {
      declutterQueued = false;
      const dots = [...nodes].map(([id, n]) => [id, n.dot.node().getBoundingClientRect()]);
      const newestFirst = [...state.unlocked].reverse();
      const rest = state.schools.map((s) => s.id).filter((id) => !nodes.get(id).found);
      const placed = [];
      for (const id of [...newestFirst, ...rest]) {
        const n = nodes.get(id);
        const el = n.label.node();
        el.classList.remove('crowded');
        if (!el.classList.contains('show')) continue;
        let free = null;
        for (const spot of LABEL_SPOTS) {
          placeLabel(n, spot);
          const b = el.getBoundingClientRect();
          const r = { left: b.left - LABEL_GAP, right: b.right + LABEL_GAP, top: b.top - LABEL_GAP, bottom: b.bottom + LABEL_GAP };
          const hit = placed.some((p) => overlaps(r, p)) || dots.some(([other, d]) => other !== id && overlaps(r, d));
          if (!hit) {
            free = r;
            break;
          }
        }
        if (free) {
          placed.push(free);
        } else {
          placeLabel(n, LABEL_SPOTS[0]);
          el.classList.add('crowded');
        }
      }
    }, 0);
  }

  function updateLabel(id) {
    const n = nodes.get(id);
    const shown = n.found || state.revealed;
    const visible = shown && (n.inset || state.zoomK >= LABEL_ZOOM || id === state.latest);
    n.label.classed('show', visible).classed('revealed', state.revealed && !n.found);
  }

  function renderRegions() {
    const wrap = $('regions');
    for (const region of REGIONS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = region.label;
      button.dataset.region = region.key;
      button.setAttribute('aria-pressed', String(region.key === 'all'));
      button.onclick = () => zoomToRegion(region);
      wrap.append(button);
    }
  }

  function setRegionPressed(key) {
    for (const b of $('regions').children) b.setAttribute('aria-pressed', String(b.dataset.region === key));
  }

  function zoomToRegion(region) {
    let transform = d3.zoomIdentity;
    if (region.counties) {
      const pts = state.schools
        .filter((s) => region.counties.includes(s.county))
        .map((s) => mainProj([s.lon, s.lat]));
      const [x0, x1] = d3.extent(pts, (p) => p[0]);
      const [y0, y1] = d3.extent(pts, (p) => p[1]);
      const pad = 60;
      const k = Math.min(14, Math.max(1, Math.min(VIEW.width / (x1 - x0 + pad), VIEW.height / (y1 - y0 + pad))));
      transform = d3.zoomIdentity.translate(VIEW.width / 2, VIEW.height / 2).scale(k)
        .translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
    }
    svg.transition().duration(reducedMotion() ? 0 : 500).call(zoomBehavior.transform, transform);
    setRegionPressed(region.key);
  }

  function ripple(id) {
    if (reducedMotion()) return;
    const n = nodes.get(id);
    const scale = n.inset ? 1 : state.zoomK;
    (n.inset ? insetLayer : zoomable).append('circle')
      .attr('class', 'ripple').attr('cx', n.x).attr('cy', n.y)
      .attr('r', 4 / scale).attr('stroke-width', 2.5).style('opacity', 1)
      .transition().duration(900).ease(d3.easeCubicOut)
      .attr('r', 34 / scale).style('opacity', 0)
      .remove();
  }

  // ---------- tooltip ----------

  function showTip(event, id) {
    const n = nodes.get(id);
    // Only a found or revealed school has a name to show.
    if (!n.item) return;
    const who = n.found ? `${n.by} 找到` : '沒有人找到';
    $('tip').innerHTML = `${escapeHtml(n.item.name)}<small>${escapeHtml(n.item.county)}，${escapeHtml(who)}</small>`;
    $('tip').classList.add('show');
    moveTip(event);
  }

  function moveTip(event) {
    const rect = $('mapWrap').getBoundingClientRect();
    $('tip').style.left = `${event.clientX - rect.left}px`;
    $('tip').style.top = `${event.clientY - rect.top}px`;
  }

  function hideTip() {
    $('tip').classList.remove('show');
  }

  // ---------- answer card ----------

  function renderBlocks() {
    const wrap = $('blocks');
    for (const { key, label } of CATEGORIES) {
      // North to south, so the rows read like the map.
      const schools = state.schools.filter((s) => s.category === key).sort((a, b) => b.lat - a.lat);
      const block = document.createElement('div');
      block.className = 'block';
      block.innerHTML = `<div class="block-head"><span class="ink ${key}"></span><span>${label}</span>` +
        `<span class="num" id="num-${key}"></span></div><div class="bubbles"></div>`;
      const row = block.querySelector('.bubbles');
      for (const s of schools) {
        const bubble = document.createElement('span');
        bubble.className = `bubble ${key}`;
        row.append(bubble);
        nodes.set(s.id, { ...nodes.get(s.id), bubble });
      }
      wrap.append(block);
    }
  }

  function renderCounts() {
    const total = state.schools.length;
    const found = state.unlocked.length;
    const pct = total ? Math.round((found / total) * 1000) / 10 : 0;
    const digits = String(found).padStart(3, '0').split('');
    $('digits').innerHTML = digits.map((d) => `<span>${d}</span>`).join('');
    $('foundCount').textContent = String(found);
    $('totalCount').textContent = String(total);
    $('pctCount').textContent = `${pct}%`;
    for (const { key } of CATEGORIES) {
      const all = state.schools.filter((s) => s.category === key);
      const got = all.filter(isFound).length;
      $(`num-${key}`).textContent = `${got} / ${all.length}`;
    }

    const byCounty = new Map();
    for (const s of state.schools) {
      const c = byCounty.get(s.county) || { found: 0, total: 0 };
      c.total += 1;
      if (isFound(s)) c.found += 1;
      byCounty.set(s.county, c);
    }
    $('counties').innerHTML = [...byCounty]
      .sort((a, b) => b[1].total - a[1].total)
      .map(([name, c]) => `<span class="${c.found === c.total ? 'done' : ''}"><span>${name}</span><span>${c.found} / ${c.total}</span></span>`)
      .join('');
  }

  const FEED_MARKS = { correct: (e) => `✓ +${e.gained}`, already: () => '重複', wrong: () => '沒有' };

  // A correct line shows the school's short name; the others show what was typed.
  function feedLine(e) {
    const what = e.status === 'correct' ? e.item.short : e.text;
    return `<li class="${e.status}"><span class="who">${escapeHtml(e.who)}</span>` +
      `<span class="what">${escapeHtml(what)}</span><span class="mark">${FEED_MARKS[e.status](e)}</span></li>`;
  }

  // entries: newest first, as the room keeps them.
  function renderFeed(entries) {
    $('feed').innerHTML = entries.slice(0, FEED_SIZE).map(feedLine).join('');
    $('feedEmpty').hidden = entries.length > 0;
  }

  function addFeed(entry) {
    const feed = $('feed');
    feed.insertAdjacentHTML('afterbegin', feedLine(entry));
    while (feed.children.length > FEED_SIZE) feed.lastElementChild.remove();
    $('feedEmpty').hidden = true;
  }

  // The room lists players in first-score order; the ranking sorts them here.
  function renderRanking(scores) {
    const top = [...scores].sort((a, b) => b[1] - a[1]).slice(0, RANK_SIZE);
    const best = top.length ? top[0][1] : 1;
    $('ranking').innerHTML = top.map(([who, n], i) =>
      `<li><span class="pos">${i + 1}</span><span>${escapeHtml(who)}</span><span>${n} 所</span>` +
      `<span class="bar"><span style="width:${(n / best) * 100}%"></span></span></li>`).join('');
    $('rankingEmpty').hidden = top.length > 0;
  }

  let toastTimer = null;

  function showToast(school, who) {
    const toast = $('toast');
    $('toastName').textContent = school.name;
    $('toastWho').textContent = `${who} 答對`;
    toast.classList.remove('show');
    void toast.offsetWidth; // restart the check-mark animation
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), TOAST_MS);
  }

  function setFeedback(text, kind) {
    const el = $('feedback');
    el.textContent = text;
    el.className = `feedback ${kind}`;
  }

  // ---------- drawing the room's state ----------

  // Ripple, toast and the latest-mark animation are left to apply().
  function drawFound(item, by) {
    const n = nodes.get(item.id);
    Object.assign(n, { found: true, by, item });
    state.unlocked.push(item.id);
    // Found dots go on top so dense areas like Taipei still show them.
    n.dot.raise().classed('found', true);
    n.label.text(item.short).raise();
    n.bubble.classList.add('found');
    n.bubble.title = item.name;
  }

  function drawMissed(missed) {
    state.revealed = true;
    for (const item of missed) {
      const n = nodes.get(item.id);
      n.item = item;
      n.label.text(item.short);
      n.dot.classed('revealed', true);
      n.bubble.classList.add('revealed');
      n.bubble.title = item.name;
    }
    for (const id of nodes.keys()) updateLabel(id);
    declutterLabels();
    $('revealBtn').disabled = true;
    const order = CATEGORIES.map((c) => c.key);
    const sorted = [...missed].sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category) || b.lat - a.lat);
    $('missed').innerHTML = sorted.map((s) => `<span title="${escapeHtml(s.county)}">${escapeHtml(s.name)}</span>`).join('');
    $('missedCount').textContent = `${sorted.length} 所`;
    $('missedSection').hidden = sorted.length === 0;
  }

  function drawOver() {
    state.over = true;
    $('guessInput').disabled = true;
    $('guessButton').disabled = true;
    $('submitBtn').disabled = true;
  }

  function clearShown() {
    for (const n of nodes.values()) {
      Object.assign(n, { found: false, by: null, item: null });
      n.dot.classed('found', false).classed('revealed', false);
      n.label.text('');
      n.bubble.classList.remove('found', 'latest', 'revealed');
      n.bubble.removeAttribute('title');
    }
    Object.assign(state, { latest: null, unlocked: [], over: false, revealed: false });
    for (const id of ['guessInput', 'guessButton', 'revealBtn', 'submitBtn']) $(id).disabled = false;
    $('missed').innerHTML = '';
    $('missedSection').hidden = true;
    $('toast').classList.remove('show');
    hideTip();
    setFeedback('', '');
    closeReport();
  }

  // Discord answers put the player's name before the feedback; the host's own do not.
  const feedbackPrefix = (who) => (who === LOCAL_PLAYER ? '' : `${who}：`);

  function onFound({ entry, message, scores }) {
    const { item, who } = entry;
    const previous = state.latest;
    drawFound(item, who);
    state.latest = item.id;
    nodes.get(item.id).bubble.classList.add('latest');
    if (previous) {
      updateLabel(previous);
      nodes.get(previous).bubble.classList.remove('latest');
    }
    ripple(item.id);
    updateScale();
    renderCounts();
    renderRanking(scores);
    setFeedback(feedbackPrefix(who) + message, 'ok');
    addFeed(entry);
    showToast(item, who);
  }

  function onMiss({ entry, message }) {
    setFeedback(feedbackPrefix(entry.who) + message, 'no');
    addFeed(entry);
  }

  /** Clear the screen and draw the snapshot, without ripples, toasts or animations. */
  function load(snapshot, host) {
    state.host = host;
    // host is null for a viewer of a public room: the page then only shows the room.
    document.body.classList.toggle('viewer', host === null);
    clearShown();
    for (const { item, by } of snapshot.found) drawFound(item, by);
    state.latest = snapshot.latest;
    if (snapshot.revealed) drawMissed(snapshot.missed);
    if (snapshot.over) drawOver();
    state.clockOffset = snapshot.now - Date.now();
    setTimer(snapshot.timer);
    renderRanking(snapshot.scores);
    renderFeed(snapshot.feed);
    updateScale();
    renderCounts();
    // The loading cover stays until the first snapshot is drawn.
    $('mapStatus')?.remove();
    if (snapshot.over && !snapshot.revealed) showReport();
    const input = $('guessInput');
    if (state.host && state.active && !input.disabled) input.focus();
  }

  /** One event of this game from the room. Never sends a command: the room is still emitting it. */
  function apply(event) {
    switch (event.kind) {
      case 'found':
        onFound(event);
        break;
      case 'already':
      case 'wrong':
        onMiss(event);
        break;
      case 'timer':
        setTimer(event.timer);
        break;
      case 'over':
        drawOver();
        setTimer(event.timer);
        showReport();
        break;
      case 'reveal':
        drawMissed(event.missed);
        closeReport();
        break;
      case 'reset':
        // A restarted game starts over from a fresh page and the room's blank snapshot.
        location.reload();
        break;
      default:
        // switch: the shell calls setActive. hint: this game has no hints.
        break;
    }
  }

  // ---------- report ----------

  function reportSummary() {
    const total = state.schools.length;
    const found = state.unlocked.length;
    const pct = Math.round((found / total) * 1000) / 10;
    const level = Math.round((found / total) * 15);
    return { total, found, pct, level, time: formatTime(elapsed()) };
  }

  function showReport() {
    const r = reportSummary();
    const today = new Date().toLocaleDateString('zh-TW');
    $('rpMeta').textContent = `${today}，作答時間 ${r.time}，找到 ${r.found} 所（${r.pct}%）`;
    $('rpLevel').textContent = String(r.level);
    $('rpRows').innerHTML = CATEGORIES.map(({ key, label }) => {
      const all = state.schools.filter((s) => s.category === key);
      const got = all.filter(isFound).length;
      return `<tr><td>${label}</td><td class="n">${got}</td><td class="n">${all.length}</td></tr>`;
    }).join('') + `<tr><td>合計</td><td class="n">${r.found}</td><td class="n">${r.total}</td></tr>`;
    $('rpRank').textContent = RANKS.find(([min]) => r.pct >= min)[1];
    $('rpReveal').hidden = r.found === r.total || state.revealed;
    $('copyNote').textContent = '';
    $('reportOverlay').classList.add('show');
    $(state.host ? 'rpRestart' : 'rpCopy').focus();
  }

  async function copyReport() {
    const r = reportSummary();
    const text = `我在「全台大專校院大挑戰」找到 ${r.found} / ${r.total} 所（${r.pct}%），${r.level} 級分，作答時間 ${r.time}。`;
    try {
      await navigator.clipboard.writeText(text);
      $('copyNote').textContent = '已複製，可以直接貼到 Discord。';
    } catch (err) {
      console.error('[game] clipboard write failed', err);
      $('copyNote').textContent = `無法自動複製，請手動選取：${text}`;
    }
  }

  function closeReport() {
    $('reportOverlay').classList.remove('show');
  }

  // ---------- host commands ----------

  function showCommandError(cmd, err) {
    console.error(`[game] ${cmd.action} failed`, err);
    // Not instanceof Error: inside the shell the error comes from the shell's window.
    const reason = err && err.message ? err.message : String(err);
    const text = `操作失敗（${reason}），請重新整理頁面再試一次。`;
    setFeedback(text, 'no');
    // The report covers the answer card, so its note shows the failure too.
    if ($('reportOverlay').classList.contains('show')) $('copyNote').textContent = text;
  }

  /** Send a command to the room; resolves to its result, or to undefined once a failure is shown. */
  async function send(cmd) {
    // Every command comes through here. There is no room before load(): the controls are disabled until
    // then, so this only stops a path that missed that.
    if (!state.host) {
      showCommandError(cmd, new Error('the game has not loaded yet'));
      return undefined;
    }
    try {
      const result = await state.host.send(cmd);
      // A guess must come back with its result: the input is cleared or shaken by it.
      if (cmd.action === 'guess' && (!result || typeof result !== 'object')) throw new Error('no result for the guess');
      return result;
    } catch (err) {
      showCommandError(cmd, err);
      return undefined;
    }
  }

  function bindUi() {
    const input = $('guessInput');
    // The clock starts at the host's first keystroke.
    let startSent = false;
    input.addEventListener('input', () => {
      if (startSent || state.timer.started) return;
      startSent = true;
      send({ action: 'start' });
    });
    input.addEventListener('animationend', () => input.classList.remove('shake'));
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') input.value = '';
    });
    $('guessForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      const res = await send({ action: 'guess', text: input.value });
      if (res && res.status === 'correct') {
        input.value = '';
      } else if (input.value.trim()) {
        input.select();
        input.classList.add('shake');
      }
      input.focus();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === '/' && document.activeElement !== input && !input.disabled) {
        event.preventDefault();
        input.focus();
      }
      if (event.key === 'Escape') closeReport();
    });
    $('submitBtn').onclick = () => {
      if (confirm('確定交卷？交卷後就不能再作答了。')) send({ action: 'finish' });
    };
    // The room hands the paper in before it reveals; its reveal event closes the report.
    $('revealBtn').onclick = () => {
      if (state.over || confirm('公布所有還沒找到的學校？成績會以目前的進度結算。')) send({ action: 'reveal' });
    };
    $('rpReveal').onclick = () => send({ action: 'reveal' });
    $('rpCopy').onclick = copyReport;
    // The room's reset event reloads the page.
    $('rpRestart').onclick = () => send({ action: 'restart' });
    $('reportOverlay').addEventListener('click', (event) => {
      if (event.target === event.currentTarget) closeReport();
    });
  }

  // ---------- shell page interface ----------

  function setStatus(text, kind) {
    const el = $('discordStatus');
    el.textContent = text;
    el.className = `status ${kind || ''}`;
  }

  /** The shell shows this game (true) or another one (false); the room pauses and runs the clock. */
  function setActive(active) {
    state.active = Boolean(active);
    const input = $('guessInput');
    // Disabled until the snapshot arrives and after the paper is handed in; focusing it then does nothing.
    if (state.host && state.active && !input.disabled) input.focus();
  }

  let resolveReady;
  let rejectReady;
  // Settles once public.json is loaded and the map is drawn; the snapshot comes after that.
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  // The error is already logged and shown by init(); this keeps a page nobody awaits from also
  // reporting an unhandled rejection.
  ready.catch(() => {});

  // Set while the script runs, not after the data loads: the shell looks for it as soon as the frame loads.
  window.gameView = { key: GAME, ready, load, apply, setActive, setStatus };

  // ---------- start ----------

  async function loadJson(path) {
    const res = await fetch(path);
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res.json();
  }

  // Opened on its own, a failed page load reaches the page twice: from init() and from runStandalone().
  let shownFailure = null;

  function showLoadProblem(err, message, isError) {
    shownFailure = err;
    let status = $('mapStatus');
    if (!status) {
      // Removed once the snapshot is drawn; recreated for a failure that still comes after that.
      status = document.createElement('div');
      status.id = 'mapStatus';
      status.className = 'map-status';
      $('mapWrap').append(status);
    }
    status.classList.toggle('error', isError);
    status.textContent = message;
    // Inside the shell the header status belongs to the shell's connection, not to this page.
    if (!embedded) setStatus('未連線', 'off');
  }

  function showLoadError(err) {
    if (err === shownFailure) return;
    console.error('[game] failed to load', err);
    showLoadProblem(err, loadErrorText(err), true);
  }

  async function init() {
    bindUi();
    try {
      const [schools, topo] = await Promise.all([loadJson('public.json'), loadJson('counties-10t.json')]);
      if (!Array.isArray(schools) || !schools.length) {
        const err = new Error('public.json has no schools');
        console.error('[game] nothing to play', err);
        showLoadProblem(err, '名單是空的，目前沒有可以作答的學校。', false);
        rejectReady(err);
        return;
      }
      state.schools = schools;
      renderBlocks();
      drawMap(topo);
      resolveReady();
    } catch (err) {
      showLoadError(err);
      rejectReady(err);
    }
  }

  init();
  // Inside the shell page the shell's room and connection serve every game.
  if (!embedded) runStandalone(window.gameView, { key: GAME }).catch(showLoadError);
})();
