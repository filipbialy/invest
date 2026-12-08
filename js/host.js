/* Host console: owns the game state, checks every request against the rules,
   and publishes what the big screen and phones may see. */
'use strict';
(() => {
  const { RULES, topic, store, esc, fmtTime } = PG;
  const $ = s => document.querySelector(s);
  const KEY = 'sf-host-game';
  const CANDS = 'sf-host-candidates';

  function fresh(broker) {
    return {
      code: PG.gameCode(), broker: broker || 'hivemq', phase: 'setup', theme: 'frost',
      projects: [], current: null, pitchEndsAt: null, investEndsAt: null,
      players: {}, inv: {}, bonus: {}, done: [], seq: 0, results: null, created: Date.now(),
    };
  }

  let G = store.get(KEY);
  if (!G || !G.code) G = fresh();
  G.theme = 'frost'; // Midnight Frost chosen for the session; other looks stay in the CSS but are not offered
  PG.applyTheme(G.theme);
  let cands = store.get(CANDS, []);
  const paramBroker = PG.params.get('b');
  if (paramBroker && G.phase === 'setup') G.broker = paramBroker;

  let client = null, connected = false;

  /* ---------- messaging ---------- */
  function startClient() {
    if (client) { try { client.end(true); } catch (e) { /* ignore */ } }
    connected = false;
    const c = PG.connect(G.broker, s => { PG.statusPill($('#status'), s); });
    client = c;
    c.on('connect', () => {
      if (client !== c) return;
      connected = true;
      c.subscribe(topic(G.code, 'act'), { qos: 1 });
      publishAll();
    });
    c.on('message', (t, buf) => { if (client === c && t === topic(G.code, 'act')) handleAct(buf.toString()); });
  }

  function pub(t, obj) {
    if (client && connected) client.publish(t, JSON.stringify(obj), { qos: 1, retain: true });
  }

  function investedNames() {
    if (G.phase === 'bonus' || G.phase === 'bonusClosed' || G.phase === 'finished') {
      return Object.keys(G.bonus).filter(pid => G.players[pid]).map(pid => G.players[pid].name);
    }
    if (!G.current) return [];
    return Object.entries(G.inv)
      .filter(([pid, d]) => G.players[pid] && d[G.current] > 0)
      .map(([pid]) => G.players[pid].name);
  }

  function eligible(projectId) {
    return Object.entries(G.players).filter(([, p]) => p.projectId !== projectId).map(([pid]) => pid);
  }

  function publicState() {
    return {
      v: 1, code: G.code, phase: G.phase, seq: G.seq, theme: G.theme || 'frost', pitchFrom: G.pitchFrom || null, investFrom: G.investFrom || null,
      projects: G.projects.map(p => ({ id: p.id, title: p.title, members: p.members })),
      current: G.current, pitchEndsAt: G.pitchEndsAt, investEndsAt: G.investEndsAt, done: G.done,
      players: Object.values(G.players).map(p => ({ name: p.name, projectId: p.projectId })),
      investedNames: investedNames(),
      results: G.phase === 'finished' ? G.results : null,
      now: Date.now(),
    };
  }

  function spent(pid) { return Object.values(G.inv[pid] || {}).reduce((s, a) => s + a, 0); }

  function privateState(pid) {
    const p = G.players[pid];
    if (!p) return { removed: true };
    return {
      name: p.name, projectId: p.projectId, remaining: RULES.BUDGET - spent(pid),
      decisions: G.inv[pid] || {}, bonus: G.bonus[pid] || null,
      lastAid: p.lastAid || null, lastError: p.lastError || null,
    };
  }

  function publishPlayer(pid) { pub(topic(G.code, 'p', pid), privateState(pid)); }
  function publishAll() {
    pub(topic(G.code, 'state'), publicState());
    Object.keys(G.players).forEach(publishPlayer);
  }

  function commit(opts = {}) {
    G.seq++;
    store.set(KEY, G);
    pub(topic(G.code, 'state'), publicState());
    if (opts.pid) publishPlayer(opts.pid);
    render();
  }

  /* ---------- rules ---------- */
  function handleAct(raw) {
    let m;
    try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m.pid !== 'string' || m.pid.length < 6 || m.pid.length > 40) return;
    const pid = m.pid, pl = G.players[pid];
    const fail = msg => { if (pl) { pl.lastAid = m.aid; pl.lastError = msg; } commit({ pid }); };

    if (m.t === 'hello') { if (pl) publishPlayer(pid); else pub(topic(G.code, 'p', pid), { unknown: true }); return; }

    if (m.t === 'join') {
      if (G.phase === 'setup') return;
      const name = String(m.name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
      if (!name) return;
      const projectId = G.projects.some(p => p.id === m.projectId) ? m.projectId : null;
      if (pl) {
        pl.name = name;
        const decided = Object.keys(G.inv[pid] || {}).length || G.bonus[pid];
        if (!decided) pl.projectId = projectId;
        pl.lastAid = m.aid; pl.lastError = null;
      } else {
        G.players[pid] = { name, projectId, joinedAt: Date.now(), lastAid: m.aid, lastError: null };
      }
      commit({ pid });
      return;
    }

    if (!pl) { pub(topic(G.code, 'p', pid), { unknown: true }); return; }
    if (m.aid && pl.lastAid === m.aid) { publishPlayer(pid); return; } // a retry of something already handled

    if (m.t === 'invest') {
      if (G.phase !== 'invest' || m.projectId !== G.current) return fail('Investing for this pitch is closed.');
      if (pl.projectId === G.current) return fail("You can't invest in your own project.");
      const dec = G.inv[pid] || (G.inv[pid] = {});
      if (dec[G.current] !== undefined) return fail('You have already decided for this pitch.');
      const amt = Number(m.amount);
      if (!Number.isInteger(amt) || (amt !== 0 && (amt < RULES.MIN || amt > RULES.MAX))) return fail(`Invest between ${RULES.MIN} and ${RULES.MAX} coins, or pass.`);
      const left = RULES.BUDGET - spent(pid);
      if (amt > left) return fail(`You only have ${left} coins left.`);
      dec[G.current] = amt;
      pl.lastAid = m.aid; pl.lastError = null;
      commit({ pid });
      return;
    }

    if (m.t === 'bonus') {
      if (G.phase !== 'bonus') return fail('The favourite round is closed.');
      if (!G.projects.some(p => p.id === m.projectId)) return fail('Unknown project.');
      if (pl.projectId === m.projectId) return fail("You can't pick your own project.");
      if (G.bonus[pid]) return fail('You have already picked your favourite.');
      G.bonus[pid] = m.projectId;
      pl.lastAid = m.aid; pl.lastError = null;
      commit({ pid });
    }
  }

  /* ---------- host actions ---------- */
  const proj = id => G.projects.find(p => p.id === id);
  const anyDecisions = () => Object.values(G.inv).some(d => Object.keys(d).length) || Object.keys(G.bonus).length;
  const nextProject = () => (G.projects.find(p => !G.done.includes(p.id)) || {}).id || null;

  const actions = {
    'open-screen'() { window.open(PG.screenUrl(G.code, G.broker), 'sf-screen'); },
    'new-game'() {
      store.del(KEY);
      G = fresh(G.broker);
      store.set(KEY, G);
      startClient(); render();
    },
    'clear-cands'() { cands = []; saveCands(); },
    'open-lobby'() {
      const chosen = cands.filter(c => c.checked);
      if (chosen.length < 2) { flash('Tick at least two projects.'); return; }
      G.projects = chosen.map(c => ({ id: c.id, title: c.title, members: c.members }));
      G.phase = 'lobby';
      commit();
    },
    'back-setup'() { G.phase = 'setup'; G.current = null; commit(); },
    'start-pitch'() {
      const id = $('#next-proj') ? $('#next-proj').value : nextProject();
      if (!proj(id)) return;
      G.current = id; G.phase = 'pitch';
      G.pitchFrom = Date.now(); G.pitchEndsAt = G.pitchFrom + RULES.PITCH_SECONDS * 1000; G.investEndsAt = null;
      commit();
    },
    'add-30'() { G.pitchEndsAt = Math.max(G.pitchEndsAt || 0, Date.now()) + 30000; commit(); },
    'restart-timer'() { G.pitchFrom = Date.now(); G.pitchEndsAt = G.pitchFrom + RULES.PITCH_SECONDS * 1000; commit(); },
    'add-30-invest'() { G.investEndsAt = Math.max(G.investEndsAt || 0, Date.now()) + 30000; commit(); },
    'open-invest'() { G.phase = 'invest'; G.investFrom = Date.now(); G.investEndsAt = G.investFrom + RULES.INVEST_SECONDS * 1000; commit(); },
    'close-invest'() {
      G.phase = 'closed'; G.investEndsAt = null;
      if (G.current && !G.done.includes(G.current)) G.done.push(G.current);
      commit();
    },
    'reopen-invest'() { G.phase = 'invest'; G.investFrom = Date.now(); G.investEndsAt = G.investFrom + 30000; commit(); },
    'open-bonus'() { G.phase = 'bonus'; G.current = null; G.investFrom = Date.now(); G.investEndsAt = G.investFrom + RULES.INVEST_SECONDS * 1000; commit(); },
    'close-bonus'() { G.phase = 'bonusClosed'; G.investEndsAt = null; commit(); },
    'reopen-bonus'() { G.phase = 'bonus'; G.investFrom = Date.now(); G.investEndsAt = G.investFrom + 30000; commit(); },
    'theme'(el) { setTheme(el.dataset.theme); },
    'finish'() { G.results = PG.computeResults(G); G.phase = 'finished'; G.current = null; commit(); },
    'unfinish'() { G.phase = Object.keys(G.bonus).length ? 'bonusClosed' : 'closed'; G.results = null; commit(); },
    'remove-player'(el) {
      const pid = el.dataset.pid;
      delete G.players[pid]; delete G.inv[pid]; delete G.bonus[pid];
      commit(); publishPlayer(pid);
    },
    'csv'() { download(`snowflake-fund-${G.code}.csv`, toCsv(), 'text/csv'); },
    'json'() { download(`snowflake-fund-${G.code}.json`, JSON.stringify({ game: G, results: PG.computeResults(G) }, null, 2), 'application/json'); },
    'cand-up'(el) { moveCand(el.dataset.id, -1); },
    'cand-down'(el) { moveCand(el.dataset.id, 1); },
    'cand-del'(el) { cands = cands.filter(c => c.id !== el.dataset.id); saveCands(); },
  };

  document.addEventListener('click', e => {
    const el = e.target.closest('[data-act]');
    if (!el || el.disabled) return;
    if (el.dataset.confirm && el.dataset.armed !== '1') { // two clicks instead of a browser dialog
      el.dataset.armed = '1';
      const old = el.innerHTML;
      el.dataset.old = old;
      el.innerHTML = 'Click again to confirm';
      el.title = el.dataset.confirm;
      flash(el.dataset.confirm);
      setTimeout(() => { if (el.dataset.armed === '1') { el.dataset.armed = ''; el.innerHTML = old; } }, 3500);
      return;
    }
    el.dataset.armed = '';
    const fn = actions[el.dataset.act];
    if (fn) fn(el);
  });

  /* ---------- look ---------- */
  function setTheme(id) {
    if (!PG.THEMES.some(t => t.id === id)) return;
    G.theme = id; store.set('sf-host-theme', id);
    PG.applyTheme(id);
    commit();
  }
  function renderThemes() {
    $('#theme-picker').innerHTML = PG.THEMES.map(t => `<button class="theme-card${t.id === G.theme ? ' on' : ''}" data-act="theme" data-theme="${t.id}" aria-pressed="${t.id === G.theme}">
      <span class="sw sw-${t.id}" style="display:flex"><i style="background:${{ frost: '#f3c969', cabin: '#a3202f', aurora: '#3ef0c3' }[t.id]}"></i><i style="background:${{ frost: '#9fd3ff', cabin: '#1f6a4d', aurora: '#a07bff' }[t.id]}"></i></span>
      <span class="tx" style="display:block"><b>${esc(t.name)}</b><span>${esc(t.note)}</span></span></button>`).join('');
    $('#theme-top').innerHTML = PG.THEMES.map(t => `<option value="${t.id}"${t.id === G.theme ? ' selected' : ''}>${esc(t.name)}</option>`).join('');
  }
  $('#theme-top').addEventListener('change', e => setTheme(e.target.value));

  /* ---------- changes during the game ---------- */
  $('#add-live').addEventListener('submit', e => {
    e.preventDefault();
    const f = e.target;
    const title = f.title.value.trim().slice(0, 80);
    if (!title) return;
    if (G.projects.some(p => p.title.toLowerCase() === title.toLowerCase())) { flash('A project with that title is already in the game.'); return; }
    const members = splitNames(f.members.value).map(n => n.slice(0, 40));
    G.projects.push({ id: PG.rid(8), title, members });
    if (!cands.some(c => c.title.toLowerCase() === title.toLowerCase())) { cands.push({ id: G.projects[G.projects.length - 1].id, title, members, checked: false }); store.set(CANDS, cands); }
    f.reset();
    commit();
    flash(`${title} added at the end of the pitching order.`);
  });
  document.addEventListener('change', e => {
    if (!e.target.matches('.pl-proj')) return;
    const pid = e.target.dataset.pid, pl = G.players[pid], val = e.target.value || null;
    if (!pl) return;
    if (val && ((G.inv[pid] || {})[val] > 0 || G.bonus[pid] === val)) {
      flash(`${pl.name} has already invested in that project, so it can't be their own.`);
      render(); return;
    }
    pl.projectId = val;
    commit({ pid });
  });

  /* ---------- candidate projects (setup) ---------- */
  function saveCands() { store.set(CANDS, cands); renderCands(); }
  function splitNames(s) {
    if (Array.isArray(s)) return s.map(x => String(x).trim()).filter(Boolean);
    return String(s || '').split(/\s*[,;]\s*|\s+and\s+|\s*&\s*/).map(x => x.trim()).filter(Boolean);
  }
  function addCand(title, members) {
    title = String(title || '').trim().slice(0, 80);
    if (!title) return false;
    members = splitNames(members).map(n => n.slice(0, 40));
    const key = (title + '|' + members.join(',')).toLowerCase();
    if (cands.some(c => (c.title + '|' + c.members.join(',')).toLowerCase() === key)) return false;
    cands.push({ id: PG.rid(8), title, members, checked: false });
    return true;
  }
  function moveCand(id, d) {
    const i = cands.findIndex(c => c.id === id), j = i + d;
    if (i < 0 || j < 0 || j >= cands.length) return;
    [cands[i], cands[j]] = [cands[j], cands[i]];
    saveCands();
  }

  $('#file').addEventListener('change', e => {
    const f = e.target.files[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = () => {
      try {
        let data = JSON.parse(r.result);
        if (!Array.isArray(data)) data = data.projects || [];
        let n = 0;
        data.forEach(p => { if (addCand(p.title || p.project || p.name, p.members || p.team || p.students)) n++; });
        saveCands();
        flash(`${n} project${n === 1 ? '' : 's'} added.`);
      } catch (err) { flash("That file isn't valid JSON."); }
      e.target.value = '';
    };
    r.readAsText(f);
  });
  $('#add-one').addEventListener('submit', e => {
    e.preventDefault();
    const f = e.target;
    if (addCand(f.title.value, f.members.value)) { cands[cands.length - 1].checked = true; f.reset(); saveCands(); }
  });
  $('#add-many').addEventListener('submit', e => {
    e.preventDefault();
    let n = 0;
    e.target.lines.value.split('\n').forEach(line => {
      if (!line.trim()) return;
      const m = line.split(/\s*\|\s*|\s+[—–]\s+|\s+-\s+/);
      if (addCand(m[0], m.slice(1).join(', '))) { cands[cands.length - 1].checked = true; n++; }
    });
    e.target.reset(); saveCands();
    flash(`${n} project${n === 1 ? '' : 's'} added.`);
  });
  $('#cands').addEventListener('change', e => {
    if (e.target.matches('input[type=checkbox]')) {
      const c = cands.find(x => x.id === e.target.dataset.id);
      if (c) { c.checked = e.target.checked; saveCands(); }
    }
  });

  function renderBroker() {
    const sel = $('#broker');
    const opts = [['hivemq', 'HiveMQ public relay (default)'], ['emqx', 'EMQX public relay (backup)']];
    if (!PG.BROKERS[G.broker]) opts.push([G.broker, 'Custom: ' + G.broker]);
    sel.innerHTML = opts.map(([v, l]) => `<option value="${esc(v)}"${v === G.broker ? ' selected' : ''}>${esc(l)}</option>`).join('');
  }
  $('#broker').addEventListener('change', e => { G.broker = e.target.value; store.set(KEY, G); startClient(); });

  function renderCands() {
    const box = $('#cands');
    if (!cands.length) {
      box.innerHTML = '<p class="empty">No projects yet. Load your <b>projects.json</b>, or add them on the right.</p>';
    } else {
      let order = 0;
      box.innerHTML = cands.map((c, i) => `
        <div class="cand${c.checked ? ' on' : ''}">
          <label class="cand-main">
            <input type="checkbox" data-id="${c.id}"${c.checked ? ' checked' : ''}>
            <span class="cand-order">${c.checked ? ++order : ''}</span>
            <span><b>${esc(c.title)}</b>${c.members.length ? `<br><span class="muted small">${c.members.length > 1 ? 'Team: ' : ''}${esc(c.members.join(', '))}</span>` : ''}</span>
          </label>
          <span class="cand-tools">
            <button class="icon" title="Move up" data-act="cand-up" data-id="${c.id}"${i === 0 ? ' disabled' : ''}>▲</button>
            <button class="icon" title="Move down" data-act="cand-down" data-id="${c.id}"${i === cands.length - 1 ? ' disabled' : ''}>▼</button>
            <button class="icon" title="Remove" data-act="cand-del" data-id="${c.id}">✕</button>
          </span>
        </div>`).join('');
    }
    const n = cands.filter(c => c.checked).length;
    $('#sel-count').textContent = `${n} selected`;
  }

  /* ---------- game view ---------- */
  function render() {
    $('#code').textContent = G.code;
    const setup = G.phase === 'setup';
    $('#setup').hidden = !setup;
    $('#game').hidden = setup;
    renderThemes();
    if (setup) { renderBroker(); renderCands(); return; }
    renderControl(); renderJoin(); renderPlayers(); renderRounds(); renderAmounts();
  }

  const phaseLabel = {
    lobby: 'Lobby: students are joining', pitch: 'Pitch in progress', invest: 'Investing is open',
    closed: 'Round closed', bonus: 'Favourite round is open', bonusClosed: 'Favourite round closed', finished: 'Finished: podium on screen',
  };

  function nextSelect() {
    const nx = nextProject();
    return `<label class="inline">Next to pitch
      <select id="next-proj">${G.projects.map(p => `<option value="${p.id}"${p.id === nx ? ' selected' : ''}>${G.done.includes(p.id) ? '✓ ' : ''}${esc(p.title)}</option>`).join('')}</select></label>`;
  }

  function decidedLine(projectId) {
    const el = eligible(projectId);
    const decided = el.filter(pid => (G.inv[pid] || {})[projectId] !== undefined).length;
    return `<p class="big-count"><b>${decided}</b> of ${el.length} investors have decided</p>`;
  }

  function renderControl() {
    const c = G.current ? proj(G.current) : null;
    const allDone = G.projects.every(p => G.done.includes(p.id));
    let body = `<p class="phase-tag" data-phase="${G.phase}">${phaseLabel[G.phase] || G.phase}</p>`;
    if (c && ['pitch', 'invest', 'closed'].includes(G.phase)) {
      body += `<h2 class="now">${esc(c.title)}</h2>${c.members.length ? `<p class="muted">${esc(c.members.join(', '))}</p>` : ''}`;
    }
    switch (G.phase) {
      case 'lobby':
        body += `<p>Students join on their phones with the code or QR code. Start the first pitch when everyone is in.</p>
          <div class="row gap wrap">${nextSelect()}<button class="btn primary" data-act="start-pitch">Start pitch (3:00) ▶</button></div>
          ${anyDecisions() ? '' : '<p><button class="btn ghost small" data-act="back-setup">← Back to project setup</button></p>'}`;
        break;
      case 'pitch':
        body += `<div class="timer" data-until="pitchEndsAt"></div>
          <div class="row gap wrap"><button class="btn ghost" data-act="add-30">+30 s</button>
          <button class="btn ghost" data-act="restart-timer">Restart timer</button>
          <button class="btn primary" data-act="open-invest">Open investing →</button></div>`;
        break;
      case 'invest':
        body += decidedLine(G.current) + `<div class="timer small" data-until="investEndsAt" data-soft="1"></div>
          <div class="row gap wrap"><button class="btn primary big" data-act="close-invest">Close investing ■</button><button class="btn ghost small" data-act="add-30-invest">+30 s</button></div>`;
        break;
      case 'closed':
        body += `<p class="muted">Amounts stay hidden until the end.</p>`;
        if (!allDone) body += `<div class="row gap wrap">${nextSelect()}<button class="btn primary" data-act="start-pitch">Start next pitch ▶</button></div>`;
        else body += `<p><b>All projects have pitched.</b> Time for the favourite round.</p>`;
        body += `<div class="row gap wrap mt">
          <button class="btn ${allDone ? 'primary' : 'ghost'}" data-act="open-bonus"${allDone ? '' : ' data-confirm="Not every project has pitched yet. Open the favourite round anyway?"'}>Open favourite round (25 coins) ★</button>
          <button class="btn ghost small" data-act="reopen-invest">Reopen investing for this pitch</button></div>`;
        break;
      case 'bonus': {
        const n = Object.keys(G.players).length, d = Object.keys(G.bonus).filter(pid => G.players[pid]).length;
        body += `<p class="big-count"><b>${d}</b> of ${n} have picked a favourite</p><div class="timer small" data-until="investEndsAt" data-soft="1"></div>
          <button class="btn primary big" data-act="close-bonus">Close favourite round ■</button>`;
        break;
      }
      case 'bonusClosed':
        body += `<p>Everything is in. Ready for the podium?</p>
          <div class="row gap wrap"><button class="btn primary big gold" data-act="finish">Finish &amp; show podium 🏆</button>
          <button class="btn ghost small" data-act="reopen-bonus">Reopen favourite round</button></div>`;
        break;
      case 'finished': {
        const r = G.results;
        body += `<ol class="final">${r.projects.map(p => `<li>${PG.medal(p.rank)} <b>${esc(p.title)}</b> <span class="muted">· ${p.total} coins (${p.main} + ${p.bonus} bonus)</span></li>`).join('')}</ol>
          <p>Best investor: <b>${r.best.length ? esc(r.best.map(b => b.name).join(' & ')) : '—'}</b>${r.best.length ? ` <span class="muted">(portfolio value ${r.best[0].value})</span>` : ''}</p>
          <button class="btn ghost small" data-act="unfinish">Undo finish</button>`;
        break;
      }
    }
    if (['closed'].includes(G.phase)) {
      body += `<p class="mt"><button class="btn ghost small" data-act="finish" data-confirm="Skip the favourite round and show the podium now?">Finish now (skip favourite round)</button></p>`;
    }
    $('#control').innerHTML = body;
    tick();
  }

  function renderJoin() {
    const url = PG.joinUrl(G.code, G.broker);
    $('#join-card').innerHTML = `<h3>Join on a phone</h3>
      <div class="qr">${PG.qrSvg(url, 5)}</div>
      <p class="join-url"><a href="${esc(url)}" target="_blank" rel="noopener">${esc(url.replace(/^https?:\/\//, ''))}</a></p>
      <button class="btn ghost small" id="copy-link">Copy link for the Zoom chat</button>`;
    $('#copy-link').onclick = () => {
      navigator.clipboard && navigator.clipboard.writeText(url).then(() => flash('Link copied: paste it into the Zoom chat.'), () => flash(url));
    };
  }

  function renderPlayers() {
    const entries = Object.entries(G.players).sort((a, b) => a[1].name.localeCompare(b[1].name));
    const names = entries.map(([, p]) => p.name.toLowerCase());
    $('#players-card').innerHTML = `<h3>Investors (${entries.length})</h3>` + (entries.length ? `<ul class="plist">${entries.map(([pid, p]) => {
      const dup = names.filter(n => n === p.name.toLowerCase()).length > 1;
      return `<li><span class="who">${PG.avatar(p.name)}<span><b>${esc(p.name)}</b>${dup ? ' <span class="tag warn">same name twice</span>' : ''}<br>
        <span class="muted small"><select class="pl-proj" data-pid="${pid}" aria-label="Project of ${esc(p.name)}"><option value="">Not presenting</option>${G.projects.map(x => `<option value="${x.id}"${x.id === p.projectId ? ' selected' : ''}>Team: ${esc(x.title)}</option>`).join('')}</select>
        · ${RULES.BUDGET - spent(pid)} coins left${G.bonus[pid] ? ' · ★ picked' : ''}</span></span></span>
        <button class="icon" title="Remove this investor and their coins" data-act="remove-player" data-pid="${pid}" data-confirm="Remove ${esc(p.name)} and all their investments?">✕</button></li>`;
    }).join('')}</ul>` : '<p class="empty">Nobody has joined yet.</p>');
  }

  function renderRounds() {
    $('#rounds-card').innerHTML = `<h3>Pitching order</h3><ol class="rounds">${G.projects.map(p => {
      const st = G.done.includes(p.id) ? 'done' : p.id === G.current ? 'current' : '';
      return `<li class="${st}"><b>${esc(p.title)}</b>${st === 'done' ? ' ✓' : st === 'current' ? ' ◀ now' : ''}<br><span class="muted small">${esc(p.members.join(', '))}</span></li>`;
    }).join('')}</ol>`;
  }

  function renderAmounts() {
    const pls = Object.entries(G.players).sort((a, b) => a[1].name.localeCompare(b[1].name));
    if (!pls.length) { $('#amounts').innerHTML = '<p class="empty">No investors yet.</p>'; return; }
    const r = PG.computeResults(G);
    const totals = Object.fromEntries(r.projects.map(p => [p.id, p]));
    $('#amounts').innerHTML = `<div class="table-wrap"><table class="amounts">
      <thead><tr><th>Investor</th>${G.projects.map(p => `<th>${esc(p.title)}</th>`).join('')}<th>★ Favourite</th><th>Left</th></tr></thead>
      <tbody>${pls.map(([pid, pl]) => `<tr><td>${esc(pl.name)}</td>${G.projects.map(p => {
        if (pl.projectId === p.id) return '<td class="own">own</td>';
        const a = (G.inv[pid] || {})[p.id];
        return `<td>${a === undefined ? '' : a === 0 ? '<span class="muted">pass</span>' : a}</td>`;
      }).join('')}<td>${G.bonus[pid] ? esc((proj(G.bonus[pid]) || {}).title) : ''}</td><td>${RULES.BUDGET - spent(pid)}</td></tr>`).join('')}</tbody>
      <tfoot><tr><th>Total</th>${G.projects.map(p => `<th>${totals[p.id].main}${totals[p.id].bonus ? ` + ${totals[p.id].bonus}★` : ''}</th>`).join('')}<th></th><th></th></tr></tfoot>
    </table></div>`;
  }

  function tick() {
    document.querySelectorAll('[data-until]').forEach(el => {
      const until = G[el.dataset.until];
      if (!until) { el.textContent = ''; return; }
      const left = until - Date.now();
      el.textContent = left > 0 ? fmtTime(left) : (el.dataset.soft ? 'Time: close when ready' : "Time's up!");
      el.classList.toggle('over', left <= 0);
      el.classList.toggle('soon', left > 0 && left <= 30000);
    });
  }
  setInterval(tick, 250);

  /* ---------- exports ---------- */
  function csvCell(v) { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
  function toCsv() {
    const r = PG.computeResults(G);
    const rows = [['Section', 'Investor', 'Investor team', 'Project', 'Coins', 'Type']];
    for (const [pid, pl] of Object.entries(G.players)) {
      const own = pl.projectId ? (proj(pl.projectId) || {}).title : '';
      for (const [projId, amt] of Object.entries(G.inv[pid] || {})) rows.push(['Investment', pl.name, own, (proj(projId) || {}).title, amt, amt === 0 ? 'pass' : 'pitch round']);
      if (G.bonus[pid]) rows.push(['Investment', pl.name, own, (proj(G.bonus[pid]) || {}).title, RULES.BONUS, 'favourite bonus']);
    }
    rows.push([]);
    rows.push(['Project results', 'Rank', 'Project', 'Members', 'Pitch-round coins', 'Bonus coins', 'Total', 'Backers']);
    r.projects.forEach(p => rows.push(['Project results', p.rank, p.title, p.members.join('; '), p.main, p.bonus, p.total, p.backers]));
    rows.push([]);
    rows.push(['Investor results', 'Investor', 'Coins invested', 'Portfolio value']);
    r.investors.forEach(i => rows.push(['Investor results', i.name, i.invested, i.value]));
    return rows.map(row => row.map(csvCell).join(',')).join('\n');
  }
  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  let flashT;
  function flash(msg) {
    let el = $('#flash');
    if (!el) { el = document.createElement('div'); el.id = 'flash'; el.className = 'flash'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.textContent = msg; el.classList.add('show');
    clearTimeout(flashT); flashT = setTimeout(() => el.classList.remove('show'), 3200);
  }

  PG.decor();
  PG.snow();
  render();
  startClient();
})();
