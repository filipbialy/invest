/* The Snowflake Fund — shared helpers for host, big screen and phone views.
   Real-time messages go through a public MQTT broker over secure WebSockets.
   The host page is the single source of truth: phones send requests,
   the host checks them against the rules and publishes the result. */
'use strict';

const PG = (() => {
  const BROKERS = {
    hivemq: 'wss://broker.hivemq.com:8884/mqtt',
    emqx: 'wss://broker.emqx.io:8084/mqtt',
  };
  const RULES = { BUDGET: 100, MIN: 1, MAX: 25, BONUS: 25, PITCH_SECONDS: 180, INVEST_SECONDS: 60 };
  const ROOT = 'snowflakefund/v1';
  const params = new URLSearchParams(location.search);

  function brokerUrl(key) {
    if (!key) key = 'hivemq';
    if (BROKERS[key]) return BROKERS[key];
    if (/^wss?:\/\//.test(key)) return key; // custom broker, e.g. for testing
    return BROKERS.hivemq;
  }

  const topic = (code, ...parts) => [ROOT, code, ...parts].join('/');

  function rid(n = 10) {
    const abc = 'abcdefghijkmnpqrstuvwxyz23456789';
    const a = new Uint8Array(n);
    crypto.getRandomValues(a);
    return Array.from(a, x => abc[x % abc.length]).join('');
  }

  function gameCode() {
    const abc = 'ABCDEFGHJKMNPQRSTUVWXYZ';
    const a = new Uint8Array(5);
    crypto.getRandomValues(a);
    return Array.from(a, x => abc[x % abc.length]).join('');
  }

  function connect(brokerKey, onStatus) {
    const client = mqtt.connect(brokerUrl(brokerKey), {
      keepalive: 120, reconnectPeriod: 2000, connectTimeout: 12000, clean: true,
      clientId: 'sf_' + rid(12),
    });
    client.on('connect', () => onStatus && onStatus('online'));
    client.on('reconnect', () => onStatus && onStatus('connecting'));
    client.on('offline', () => onStatus && onStatus('offline'));
    client.on('close', () => onStatus && onStatus('offline'));
    client.on('error', () => onStatus && onStatus('offline'));
    return client;
  }

  const store = {
    get(k, fallback = null) {
      try { const v = localStorage.getItem(k); return v === null ? fallback : JSON.parse(v); }
      catch (e) { return fallback; }
    },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } },
  };

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function fmtTime(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  function joinUrl(code, broker) {
    const u = new URL('index.html', location.href);
    u.search = '';
    u.hash = '';
    u.searchParams.set('g', code);
    if (broker && broker !== 'hivemq') u.searchParams.set('b', broker);
    return u.toString();
  }

  function screenUrl(code, broker) {
    const u = new URL('screen.html', location.href);
    u.search = '';
    u.searchParams.set('g', code);
    if (broker && broker !== 'hivemq') u.searchParams.set('b', broker);
    return u.toString();
  }

  function qrSvg(text, cell = 6) {
    const q = qrcode(0, 'M');
    q.addData(text);
    q.make();
    return q.createSvgTag({ cellSize: cell, margin: 2, scalable: true });
  }

  /* Results: a project's score is all coins it received (pitch rounds + favourite bonus).
     Best investor: each project gets a multiplier = its score / the average score,
     and an investor's portfolio value = sum of (coins invested x multiplier).
     So backing the projects that ended up on top, with more coins, wins. */
  function computeResults(G) {
    const projects = G.projects.map(p => ({ id: p.id, title: p.title, members: p.members, main: 0, bonus: 0, total: 0, backers: 0 }));
    const byId = Object.fromEntries(projects.map(p => [p.id, p]));
    for (const [pid, dec] of Object.entries(G.inv || {})) {
      if (!G.players[pid]) continue;
      for (const [projId, amt] of Object.entries(dec)) {
        if (byId[projId] && amt > 0) { byId[projId].main += amt; byId[projId].backers += 1; }
      }
    }
    for (const [pid, projId] of Object.entries(G.bonus || {})) {
      if (G.players[pid] && byId[projId]) byId[projId].bonus += RULES.BONUS;
    }
    projects.forEach(p => { p.total = p.main + p.bonus; });
    projects.sort((a, b) => b.total - a.total || a.title.localeCompare(b.title));
    projects.forEach((p, i) => { p.rank = (i > 0 && p.total === projects[i - 1].total) ? projects[i - 1].rank : i + 1; });

    const avg = projects.length ? projects.reduce((s, p) => s + p.total, 0) / projects.length : 0;
    const mult = Object.fromEntries(projects.map(p => [p.id, avg > 0 ? p.total / avg : 0]));
    const investors = Object.entries(G.players).map(([pid, pl]) => {
      const dec = (G.inv || {})[pid] || {};
      let invested = 0, value = 0;
      for (const [projId, amt] of Object.entries(dec)) {
        if (amt > 0 && byId[projId]) { invested += amt; value += amt * mult[projId]; }
      }
      return { pid, name: pl.name, projectId: pl.projectId, invested, value: Math.round(value * 10) / 10 };
    }).sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
    const top = investors.length && investors[0].value > 0 ? investors[0].value : null;
    const best = top === null ? [] : investors.filter(i => i.value === top).map(i => ({ name: i.name, value: i.value, invested: i.invested }));
    return {
      projects,
      investors: investors.map(({ pid, ...rest }) => rest),
      best,
      multipliers: Object.fromEntries(projects.map(p => [p.id, Math.round(mult[p.id] * 100) / 100])),
    };
  }

  function ordinal(n) { return n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : n + 'th'; }

  /* ---------- themes ---------- */
  const THEMES = [
    { id: 'frost', name: 'Midnight Frost', note: 'Deep navy, ice and gold. Calm and elegant.' },
    { id: 'cabin', name: 'Nordic Cabin', note: 'Warm cream, knitted red and pine. Light and cosy.' },
    { id: 'aurora', name: 'Northern Lights', note: 'Dark sky with a moving aurora. Bold and modern.' },
  ];
  function applyTheme(id) {
    if (!THEMES.some(t => t.id === id)) id = 'frost';
    if (document.documentElement.dataset.theme === id) return;
    document.documentElement.dataset.theme = id;
    const meta = document.querySelector('meta[name=theme-color]');
    if (meta) meta.content = getComputedStyle(document.documentElement).getPropertyValue('--chrome').trim() || '#0a1a2f';
    dispatchEvent(new Event('sf-theme'));
  }
  applyTheme(params.get('theme') || 'frost');

  /* Falling snow on a full-page canvas, coloured by the theme. celebrate() adds golden sparkles. */
  function snow() {
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const c = document.createElement('canvas');
    c.className = 'snow';
    c.setAttribute('aria-hidden', 'true');
    document.body.prepend(c);
    const ctx = c.getContext('2d');
    let W = 0, H = 0, flakes = [], gold = 0, color = '#fff', density = 1, goldColor = '#f5c451';
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    function readTheme() {
      const cs = getComputedStyle(document.documentElement);
      color = cs.getPropertyValue('--snow').trim() || '#fff';
      goldColor = cs.getPropertyValue('--gold').trim() || '#f5c451';
      density = parseFloat(cs.getPropertyValue('--snow-density')) || 1;
      size();
    }
    function size() {
      W = c.width = innerWidth * dpr; H = c.height = innerHeight * dpr;
      c.style.width = innerWidth + 'px'; c.style.height = innerHeight + 'px';
      const n = Math.round(Math.min(150, (innerWidth * innerHeight) / 11000) * density);
      const normal = flakes.filter(f => !f.gold);
      while (normal.length < n) normal.push(make(true));
      normal.length = n;
      flakes = normal.concat(flakes.filter(f => f.gold));
      if (reduce) still();
    }
    function make(anywhere, isGold) {
      const depth = Math.random();
      return {
        x: Math.random() * W, y: anywhere ? Math.random() * H : -10 * dpr,
        r: (depth * 2.2 + 0.7) * dpr * (isGold ? 1.5 : 1),
        vy: (depth * 0.5 + 0.22) * dpr * (isGold ? 2 : 1),
        ph: Math.random() * Math.PI * 2, sw: Math.random() * 0.6 + 0.2,
        a: depth * 0.5 + 0.35, gold: !!isGold,
      };
    }
    function still() {
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = color; ctx.globalAlpha = .6;
      flakes.forEach(f => { ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, 7); ctx.fill(); });
      ctx.globalAlpha = 1;
    }
    readTheme();
    addEventListener('resize', size);
    addEventListener('sf-theme', readTheme);
    if (reduce) return { celebrate() {} };
    let t = 0;
    (function frame() {
      t += 0.01;
      ctx.clearRect(0, 0, W, H);
      for (let i = flakes.length - 1; i >= 0; i--) {
        const f = flakes[i];
        f.y += f.vy;
        f.x += Math.sin(t * 2 + f.ph) * f.sw * dpr * 0.5;
        if (f.y > H + 10) {
          if (f.gold) { flakes.splice(i, 1); continue; }
          Object.assign(f, make(false));
        }
        ctx.globalAlpha = f.a;
        ctx.fillStyle = f.gold ? goldColor : color;
        ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
      if (gold > 0) { gold--; if (gold % 3 === 0) flakes.push(make(false, true)); }
      requestAnimationFrame(frame);
    })();
    return { celebrate(frames = 480) { gold = frames; } };
  }

  /* Theme decorations: fairy lights (Frost), knitted band (Cabin), aurora (Northern Lights).
     All are present; the theme's CSS shows the right one. */
  function decor() {
    const d = document.createElement('div');
    d.className = 'decor';
    d.setAttribute('aria-hidden', 'true');
    const n = Math.ceil(innerWidth / 52) + 1;
    d.innerHTML = `<div class="aurora"><i></i><i></i><i></i></div><div class="knit"></div>
      <div class="lights">${Array.from({ length: n }, (_, i) => `<i style="--d:${((i * 0.37) % 2).toFixed(2)}s"></i>`).join('')}</div>`;
    document.body.prepend(d);
  }

  function initials(name) {
    const parts = String(name || '?').trim().split(/\s+/);
    return ((parts[0] || '?')[0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
  }
  function hue(name) { let h = 0; for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) % 360; return h; }
  function avatar(name, cls = '') {
    return `<span class="avatar ${cls}" style="--h:${hue(name)}" aria-hidden="true">${esc(initials(name))}</span>`;
  }
  function medal(rank) { return `<span class="medal m${Math.min(rank, 4)}" aria-label="${ordinal(rank)} place">${rank}</span>`; }
  function coin(cls = '') { return `<span class="coin ${cls}" aria-hidden="true"></span>`; }

  /* Countdown ring: fraction of time left, drawn with an SVG circle. */
  function ring(id) {
    return `<div class="ring" id="${id}"><svg viewBox="0 0 120 120" aria-hidden="true"><circle class="ring-track" cx="60" cy="60" r="54"/><circle class="ring-bar" cx="60" cy="60" r="54" pathLength="100"/></svg><span class="ring-time"></span></div>`;
  }
  function setRing(el, left, total) {
    if (!el) return;
    const frac = total > 0 ? Math.max(0, Math.min(1, left / total)) : 0;
    el.querySelector('.ring-bar').style.strokeDashoffset = String(100 - frac * 100);
    el.querySelector('.ring-time').textContent = left > 0 ? fmtTime(left) : "Time's up";
    el.classList.toggle('soon', left > 0 && left <= 30000);
    el.classList.toggle('over', left <= 0);
  }

  function statusPill(el, s) {
    if (!el) return;
    el.dataset.s = s;
    el.textContent = s === 'online' ? 'Connected' : s === 'connecting' ? 'Reconnecting…' : 'Offline';
  }

  return { RULES, BROKERS, THEMES, params, brokerUrl, topic, rid, gameCode, connect, store, esc, fmtTime,
    joinUrl, screenUrl, qrSvg, computeResults, ordinal, snow, decor, applyTheme, avatar, initials, medal, coin,
    ring, setRing, statusPill };
})();
