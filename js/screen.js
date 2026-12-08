/* Big screen: shared in Zoom between pitches. Shows only what everyone may see. */
'use strict';
(() => {
  const { RULES, topic, esc } = PG;
  const $ = s => document.querySelector(s);
  const code = (PG.params.get('g') || '').toUpperCase().replace(/[^A-Z]/g, '');
  const broker = PG.params.get('b') || 'hivemq';
  PG.decor();
  const fx = PG.snow();

  let S = null, lastPhase = null, lastView = '', showTable = false, lastHtml = '';
  let seen = new Set(), seenKey = '', podiumShown = false;

  if (!code) {
    $('#stage').innerHTML = '<div class="center"><h1 class="display">The Snowflake Fund</h1><p class="muted">Open this page from the host console.</p></div>';
    return;
  }

  const client = PG.connect(broker, s => PG.statusPill($('#status'), s));
  client.on('connect', () => client.subscribe(topic(code, 'state'), { qos: 1 }));
  client.on('message', (t, buf) => {
    try {
      const s = JSON.parse(buf.toString());
      if (s && s.code === code) { S = s; if (!PG.params.get('theme')) PG.applyTheme(s.theme); render(); }
    } catch (e) { /* ignore */ }
  });

  const proj = id => S.projects.find(p => p.id === id);
  const people = (names, check) => {
    if (!names.length) return '';
    let k = 0;
    const out = names.map(n => {
      const fresh = !seen.has(n);
      return `<span class="chip${check ? ' check' : ''}${fresh ? ' new' : ''}"${fresh ? ` style="animation-delay:${Math.min(k++, 12) * 40}ms"` : ''}>${PG.avatar(n)}${esc(n)}</span>`;
    }).join('');
    names.forEach(n => seen.add(n));
    return `<div class="chips">${out}</div>`;
  };
  const members = p => p && p.members.length
    ? `<p class="members">${p.members.map(m => `<span>${PG.avatar(m)}${esc(m)}</span>`).join('')}</p>` : '';
  const joinUrl = () => PG.joinUrl(code, broker);

  function bar() {
    if (['setup', 'lobby', 'finished'].includes(S.phase)) return '';
    const n = S.projects.length, done = S.done.length;
    const dots = S.projects.map(p => `<i class="${p.id === S.current && S.phase !== 'closed' ? 'current' : S.done.includes(p.id) ? 'done' : ''}"></i>`).join('');
    return `<div class="screen-bar"><div class="brand"><span class="coin"></span> The Snowflake Fund</div>
      <div class="dots" aria-label="${done} of ${n} pitches done">${dots}<span>${done} / ${n}</span></div></div>`;
  }

  function render() {
    const view = S.phase + ':' + (S.current || '');
    if (view !== seenKey) { seen = new Set(); seenKey = view; }
    const p = S.current ? proj(S.current) : null;
    const nextUp = S.projects.find(x => !S.done.includes(x.id) && x.id !== S.current);
    let h = '';
    switch (S.phase) {
      case 'setup':
        h = `<div class="center"><p class="eyebrow">Pitch day · investment game</p><h1 class="display">The Snowflake Fund</h1><p class="lead muted">Getting the game ready…</p></div>`;
        break;
      case 'lobby':
        h = `<div class="lobby">
          <div>
            <p class="eyebrow">Pitch day · investment game</p>
            <h1 class="display">The Snowflake Fund</h1>
            <ul class="rules">
              <li><span>You start with <b>${RULES.BUDGET} coins</b> <span class="coin"></span></span></li>
              <li><span>After each pitch, invest <b>${RULES.MIN}–${RULES.MAX} coins</b> or pass. Every investment is final.</span></li>
              <li><span>Not in your own project. Investors' names are shown.</span></li>
              <li><span>Unspent coins melt away. At the end, give <b>${RULES.BONUS} bonus coins</b> to your favourite.</span></li>
              <li><span>The top 3 projects reach the podium, and the <b>best investor</b> wins an award.</span></li>
            </ul>
          </div>
          <div class="join-box">
            <div class="qr">${PG.qrSvg(joinUrl(), 8)}</div>
            <div class="code">${esc(code)}</div>
            <p class="join-url">${esc(joinUrl().replace(/^https?:\/\//, '').replace(/\?.*$/, ''))}</p>
            <p class="muted">Scan, then join with your Zoom name</p>
          </div>
        </div>
        <div class="joined"><p class="count"><b>${S.players.length}</b> ${S.players.length === 1 ? 'investor has' : 'investors have'} joined</p>${people(S.players.map(x => x.name))}</div>`;
        break;
      case 'pitch':
        h = `<div class="center"><p class="eyebrow">Now pitching</p><h1 class="display">${esc(p && p.title)}</h1>${members(p)}
          ${PG.ring('pitch-ring')}
          <p class="muted">Investing opens on your phones after the pitch.</p></div>`;
        break;
      case 'invest':
        h = `<div class="center"><p class="eyebrow gold-text pulse">Investing is open</p><h1 class="display">${esc(p && p.title)}</h1>
          <p class="lead">Decide on your phone: <b>${RULES.MIN}–${RULES.MAX} coins</b>, or pass.</p>
          <div class="bar"><i data-bar="invest"></i></div><div class="timer small" data-until="investEndsAt" data-soft="1"></div>
          <p class="count"><b>${S.investedNames.length}</b> invested so far</p>${people(S.investedNames, true)}</div>`;
        break;
      case 'closed':
        h = `<div class="center"><p class="eyebrow">Round closed</p><h1 class="display">${esc(p && p.title)}</h1>
          <p class="lead">${S.investedNames.length ? `Backed by <b>${S.investedNames.length}</b> investor${S.investedNames.length === 1 ? '' : 's'}` : 'No investments this round'}</p>
          ${people(S.investedNames, true)}
          <p class="muted mt">Amounts stay secret until the podium.${nextUp ? ` Up next: <b>${esc(nextUp.title)}</b>` : ''}</p></div>`;
        break;
      case 'bonus':
        h = `<div class="center"><p class="eyebrow gold-text pulse">★ Favourite round</p><h1 class="display">${RULES.BONUS} coins for your favourite</h1>
          <p class="lead">One project, not your own. Pick it on your phone.</p>
          <div class="bar"><i data-bar="invest"></i></div><div class="timer small" data-until="investEndsAt" data-soft="1"></div>
          <p class="count"><b>${S.investedNames.length}</b> of ${S.players.length} have picked</p>${people(S.investedNames, true)}</div>`;
        break;
      case 'bonusClosed':
        h = `<div class="center"><p class="eyebrow">All coins are in</p><h1 class="display">And the podium is…</h1><div class="drum"><i></i><i></i><i></i></div></div>`;
        break;
      case 'finished':
        h = podium(S.results);
        break;
      default:
        h = '<div class="center"><p class="muted">Waiting for the host…</p></div>';
    }
    h = bar() + h;
    const st = $('#stage');
    st.classList.toggle('anim', view !== lastView); // entry animation only when the view changes
    lastView = view;
    if (h !== lastHtml) { st.innerHTML = h; lastHtml = h; }
    st.dataset.phase = S.phase;
    if (S.phase === 'finished' && lastPhase && lastPhase !== 'finished') fx.celebrate();
    lastPhase = S.phase;

    const corner = $('#corner');
    corner.hidden = ['lobby', 'finished', 'setup'].includes(S.phase);
    if (!corner.hidden && !corner.dataset.ready) {
      corner.innerHTML = `<div class="qr">${PG.qrSvg(joinUrl(), 3)}</div><span>Joining late?<br>Code <b>${esc(code)}</b></span>`;
      corner.dataset.ready = '1';
    }
    const tg = $('#toggle-table');
    if (tg) tg.onclick = () => { showTable = !showTable; lastHtml = ''; render(); };
    tick();
  }

  function podium(r) {
    if (!r) return '';
    const top = r.projects.slice(0, 3);
    const slot = (p, cls, delay) => p ? `<div class="pod ${cls}" style="--delay:${delay}s">
        <div class="pod-label">${PG.medal(p.rank)}
          <b>${esc(p.title)}</b>${p.members.length ? `<span class="small muted">${esc(p.members.join(', '))}</span>` : ''}
          <span class="coins"><span class="coin"></span>${p.total}</span></div>
        <div class="pod-block"><span>${PG.ordinal(p.rank)}</span></div></div>` : '<div class="pod empty"></div>';
    const best = r.best.length ? `<div class="best">${PG.avatar(r.best[0].name, 'lg')}<div><p class="eyebrow">Best investor</p>
        <p class="best-name">${esc(r.best.map(b => b.name).join(' & '))}</p>
        <p class="muted small">Backed the winners: ${r.best[0].invested} coins invested, now worth ${r.best[0].value}</p></div></div>` : '';
    const table = showTable ? `<div class="results-table"><table><thead><tr><th></th><th>Project</th><th>Pitch rounds</th><th>★ Bonus</th><th>Total</th><th>Backers</th></tr></thead>
        <tbody>${r.projects.map(p => `<tr><td>${PG.ordinal(p.rank)}</td><td>${esc(p.title)}</td><td>${p.main}</td><td>${p.bonus}</td><td><b>${p.total}</b></td><td>${p.backers}</td></tr>`).join('')}</tbody></table>
        <table><thead><tr><th>Investor</th><th>Invested</th><th>Portfolio</th></tr></thead>
        <tbody>${r.investors.map(i => `<tr><td>${esc(i.name)}</td><td>${i.invested}</td><td>${i.value}</td></tr>`).join('')}</tbody></table></div>` : '';
    const played = podiumShown; podiumShown = true;
    return `<div class="finale${played ? ' played' : ''}"><p class="eyebrow">The Snowflake Fund · results</p>
      <div class="podium">${slot(top[1], 'second', 1.2)}${slot(top[0], 'first', 2.4)}${slot(top[2], 'third', 0)}</div>
      ${best}
      <p><button class="btn ghost small" id="toggle-table">${showTable ? 'Hide' : 'Show'} full results</button></p>${table}</div>`;
  }

  function tick() {
    if (!S) return;
    const now = Date.now();
    PG.setRing(document.getElementById('pitch-ring'), (S.pitchEndsAt || 0) - now, (S.pitchEndsAt || 0) - (S.pitchFrom || now));
    document.querySelectorAll('[data-bar]').forEach(el => {
      const tot = (S.investEndsAt || 0) - (S.investFrom || now);
      el.style.width = tot > 0 ? Math.max(0, Math.min(100, ((S.investEndsAt - now) / tot) * 100)) + '%' : '0%';
    });
    document.querySelectorAll('[data-until]').forEach(el => {
      const until = S[el.dataset.until];
      if (!until) { el.textContent = ''; return; }
      const left = until - now;
      el.textContent = left > 0 ? PG.fmtTime(left) : (el.dataset.soft ? 'Closing soon' : "Time's up!");
      el.classList.toggle('over', left <= 0);
      el.classList.toggle('soon', left > 0 && left <= 30000);
    });
  }
  setInterval(tick, 250);
})();
