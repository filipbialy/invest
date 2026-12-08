/* Phone view for investors. Every request goes to the host, which checks it and replies. */
'use strict';
(() => {
  const { RULES, topic, store, esc, fmtTime } = PG;
  const $ = s => document.querySelector(s);
  PG.decor();
  PG.snow();

  const code = (PG.params.get('g') || '').toUpperCase().replace(/[^A-Z]/g, '');
  const broker = PG.params.get('b') || 'hivemq';

  if (!code) { // opened without a game link: ask for the code
    $('#app').innerHTML = `<div class="center"><h1 class="display sm">The Snowflake Fund</h1>
      <form id="code-form" class="stack"><label>Game code<input name="g" autocomplete="off" autocapitalize="characters" maxlength="5" required class="code-input"></label>
      <button class="btn primary big">Join</button></form></div>`;
    $('#code-form').onsubmit = e => {
      e.preventDefault();
      const u = new URL(location.href);
      u.searchParams.set('g', e.target.g.value.trim().toUpperCase());
      location.href = u.toString();
    };
    PG.statusPill($('#status'), 'offline');
    $('#status').textContent = 'Enter the code';
    return;
  }

  const KEY = 'sf-player-' + code;
  const me = store.get(KEY) || { pid: PG.rid(14), name: '', projectId: '' };
  store.set(KEY, me);

  let S = null;          // public game state
  let P = null;          // my private state from the host
  let pending = null;    // { aid, msg, tries }
  let amount = 10;
  let armed = null, armedT = null;
  let pick = null;       // selected favourite before confirming
  let lastKey = '';
  let lastAppHtml = '';
  let error = '';

  const client = PG.connect(broker, s => PG.statusPill($('#status'), s));
  client.on('connect', () => {
    client.subscribe([topic(code, 'state'), topic(code, 'p', me.pid)], { qos: 1 });
    send({ t: 'hello' }, true);
  });
  client.on('message', (t, buf) => {
    let d;
    try { d = JSON.parse(buf.toString()); } catch (e) { return; }
    if (t === topic(code, 'state')) {
      if (d.code === code) {
        if (S && S.phase !== d.phase && (d.phase === 'invest' || d.phase === 'bonus') && navigator.vibrate) { try { navigator.vibrate([80, 60, 80]); } catch (e) { /* ignore */ } }
        S = d;
        if (!PG.params.get('theme')) PG.applyTheme(S.theme);
      }
    }
    else if (t === topic(code, 'p', me.pid)) {
      P = d;
      if (pending && P.lastAid === pending.aid) {
        error = P.lastError || '';
        pending = null;
      }
    }
    render();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (!client.connected) client.reconnect();
      else send({ t: 'hello' }, true);
    }
  });

  function send(msg, fireAndForget) {
    const m = Object.assign({ pid: me.pid, aid: PG.rid(8) }, msg);
    if (!fireAndForget) { pending = { aid: m.aid, msg: m, tries: 0 }; error = ''; }
    if (client.connected) client.publish(topic(code, 'act'), JSON.stringify(m), { qos: 1 });
    render(true);
  }
  setInterval(() => { // resend if the host hasn't answered yet
    if (!pending) return;
    pending.tries++;
    if (pending.tries > 8) { error = "The host didn't answer. Check your connection and try again."; pending = null; render(true); return; }
    if (pending.tries % 2 === 0 && client.connected) client.publish(topic(code, 'act'), JSON.stringify(pending.msg), { qos: 1 });
  }, 1500);

  function arm(what) {
    armed = what; clearTimeout(armedT);
    armedT = setTimeout(() => { armed = null; render(true); }, 4000);
    render(true);
  }

  const joined = () => P && P.name && !P.removed && !P.unknown;
  const proj = id => S && S.projects.find(p => p.id === id);

  function header() {
    const top = $('#top');
    if (!joined()) { top.hidden = true; return; }
    const own = P.projectId ? proj(P.projectId) : null;
    top.hidden = false;
    top.innerHTML = `<div class="who">${PG.avatar(P.name, 'lg')}<span><b>${esc(P.name)}</b><span class="small muted">${own ? 'Team ' + esc(own.title) : 'Not presenting'}</span></span></div>
      <div class="balance" title="Coins left" aria-label="${P.remaining} coins left">${PG.coin()}${P.remaining}</div>`;
  }

  function myList() {
    if (!joined() || !S) return '';
    const items = S.projects.filter(p => P.decisions[p.id] !== undefined).map(p => {
      const a = P.decisions[p.id];
      return `<li><span>${esc(p.title)}</span><b>${a === 0 ? '<span class="muted">passed</span>' : a + ' coins'}</b></li>`;
    });
    if (P.bonus) items.push(`<li><span>★ ${esc((proj(P.bonus) || {}).title)}</span><b>${RULES.BONUS} bonus</b></li>`);
    return items.length ? `<details class="mine"><summary>My investments</summary><ul>${items.join('')}</ul></details>` : '';
  }

  function joinView() {
    if (S.phase === 'setup') return `<div class="center"><h1 class="display sm">The Snowflake Fund</h1><p class="lead">The game isn't open yet. Keep this page open.</p></div>`;
    return `<form id="join" class="stack card">
      <h1 class="display sm">Join the Snowflake Fund</h1>
      <label>Your Zoom name<input name="name" required maxlength="40" autocomplete="name" value="${esc(me.name)}"></label>
      <label>Your project
        <select name="project" required>
          <option value="" disabled${me.projectId ? '' : ' selected'}>Choose…</option>
          ${S.projects.map(p => `<option value="${p.id}"${me.projectId === p.id ? ' selected' : ''}>${esc(p.title)}${p.members.length ? ' (' + esc(p.members.join(', ')) + ')' : ''}</option>`).join('')}
          <option value="none"${me.projectId === 'none' ? ' selected' : ''}>I'm not presenting</option>
        </select></label>
      <p class="small muted">You can't invest in your own project.</p>
      <button class="btn primary big"${pending ? ' disabled' : ''}>${pending ? 'Joining…' : 'Join with 100 coins'}</button>
      ${error ? `<p class="err">${esc(error)}</p>` : ''}
    </form>`;
  }

  function investView(p) {
    const left = P.remaining;
    if (P.projectId === p.id) return `<div class="card center"><p class="lead">This is your project</p><p class="muted">Others are investing now. You can't invest in your own project.</p></div>`;
    const a = P.decisions[p.id];
    if (a !== undefined) return `<div class="card center done"><div class="big-check">${a === 0 ? '–' : '✓'}</div><p class="lead">${a === 0 ? 'You passed on this one.' : `You invested <b>${a} coins</b>`}</p><p class="muted small">Final. Waiting for the host to close the round.</p></div>`;
    const max = Math.min(RULES.MAX, left);
    if (max < RULES.MIN) {
      return `<div class="card center"><p class="lead">You're out of coins.</p>
        <button class="btn big" data-act="pass">${armed === 'pass' ? 'Tap again to confirm' : 'OK, pass'}</button></div>`;
    }
    amount = Math.max(RULES.MIN, Math.min(amount, max));
    const chipsHtml = [5, 10, 15, 20, 25].map(v => `<button class="chip-btn${v === amount ? ' on' : ''}" data-amt="${v}"${v > max ? ' disabled' : ''}>${v}</button>`).join('');
    return `<div class="card invest">
      <p class="muted small center-text">How much will you invest in <b>${esc(p.title)}</b>?</p>
      <div class="stepper">
        <button class="round" data-step="-1" aria-label="Less"${amount <= RULES.MIN ? ' disabled' : ''}>−</button>
        <div class="amount"><span>${amount}</span><small>coins</small></div>
        <button class="round" data-step="1" aria-label="More"${amount >= max ? ' disabled' : ''}>+</button>
      </div>
      <div class="chip-row">${chipsHtml}</div>
      <button class="btn primary big gold" data-act="invest"${pending ? ' disabled' : ''}>${pending ? 'Sending…' : armed === 'invest' ? `Tap again: invest ${amount} (final)` : `Invest ${amount} coins`}</button>
      <button class="btn ghost" data-act="pass"${pending ? ' disabled' : ''}>${armed === 'pass' ? 'Tap again to pass (final)' : 'Pass on this one'}</button>
      ${error ? `<p class="err">${esc(error)}</p>` : ''}
      <p class="small muted center-text">${RULES.MIN}–${RULES.MAX} coins per project · you have ${left} left</p>
    </div>`;
  }

  function bonusView() {
    if (P.bonus) return `<div class="card center done"><div class="big-check">★</div><p class="lead">You gave <b>${RULES.BONUS} coins</b> to <b>${esc((proj(P.bonus) || {}).title)}</b></p><p class="muted small">Waiting for the podium…</p></div>`;
    const opts = S.projects.filter(p => p.id !== P.projectId);
    return `<div class="card">
      <p class="lead center-text">★ Give ${RULES.BONUS} bonus coins to your favourite</p>
      ${P.remaining > 0 ? `<p class="small muted center-text">Your ${P.remaining} unspent coins are gone. This is a fresh ${RULES.BONUS}.</p>` : ''}
      <div class="picks">${opts.map(p => `<button class="pick${pick === p.id ? ' on' : ''}" data-pick="${p.id}"><b>${esc(p.title)}</b>${p.members.length ? `<span class="small muted">${esc(p.members.join(', '))}</span>` : ''}</button>`).join('')}</div>
      <button class="btn primary big gold" data-act="bonus"${!pick || pending ? ' disabled' : ''}>${pending ? 'Sending…' : armed === 'bonus' ? 'Tap again to confirm (final)' : pick ? `Give ${RULES.BONUS} coins to ${esc((proj(pick) || {}).title)}` : 'Choose a project'}</button>
      ${error ? `<p class="err">${esc(error)}</p>` : ''}
    </div>`;
  }

  function finishedView() {
    const r = S.results;
    if (!r) return '';
    const me2 = r.investors.find(i => i.name === P.name);
    const isBest = r.best.some(b => b.name === P.name);
    return `<div class="card">
      <p class="eyebrow center-text">Results</p>
      <ol class="mini-podium">${r.projects.slice(0, 3).map(p => `<li>${PG.medal(p.rank)}<b>${esc(p.title)}</b><span>${PG.coin()}${p.total}</span></li>`).join('')}</ol>
      <p class="center-text">Best investor: <b>${esc(r.best.map(b => b.name).join(' & ') || '—')}</b></p>
      ${isBest ? '<p class="lead center-text gold-text">🎉 That\'s you! Congratulations!</p>' : ''}
      ${me2 ? `<p class="small muted center-text">Your portfolio: ${me2.invested} coins invested, now worth ${me2.value}.</p>` : ''}
    </div>`;
  }

  function buildView() {
    const p = S.current ? proj(S.current) : null;
    let h = '';
    switch (S.phase) {
      case 'lobby':
        h = `<div class="card center"><div class="big-check" style="margin:0 auto .6rem">${PG.coin('lg')}</div><p class="lead">You're in!</p><p class="muted">You have ${RULES.BUDGET} coins. After each pitch you can invest ${RULES.MIN}–${RULES.MAX} coins or pass. Unspent coins are lost at the end.</p>
          <p class="small muted">Wrong project? <button class="linkish" data-act="rejoin">Change my details</button></p></div>`;
        break;
      case 'pitch':
        h = `<div class="card center"><p class="eyebrow">Now pitching</p><h2>${esc(p && p.title)}</h2>${PG.ring('pitch-ring').replace('class="ring"', 'class="ring sm"')}
          <p class="muted">${P.projectId === S.current ? 'Good luck with your pitch!' : 'Listen carefully: investing opens after the pitch.'}</p></div>`;
        break;
      case 'invest':
        h = `<p class="eyebrow center-text pulse">Investing is open</p><h2 class="center-text">${esc(p && p.title)}</h2>` + investView(p);
        break;
      case 'closed': {
        const a = p ? P.decisions[p.id] : undefined;
        h = `<div class="card center"><p class="eyebrow">Round closed</p><h2>${esc(p && p.title)}</h2>
          <p class="muted">${P.projectId === S.current ? 'Your pitch is done. Well done!' : a === undefined ? 'You did not invest this round.' : a === 0 ? 'You passed.' : `You invested ${a} coins.`}</p>
          <p class="small muted">Waiting for the next pitch…</p></div>`;
        break;
      }
      case 'bonus': h = bonusView(); break;
      case 'bonusClosed': h = `<div class="card center"><div class="drum"><i></i><i></i><i></i></div><p class="lead">All coins are in</p><p class="muted">Watch the big screen for the podium.</p></div>`; break;
      case 'finished': h = finishedView(); break;
      default: h = '<div class="center"><p class="muted">Waiting for the host…</p></div>';
    }
    return h + myList();
  }

  function render(force) {
    if (!S) return;
    header();
    const app = $('#app');
    if (!joined()) {
      const key = 'join:' + S.phase + ':' + S.projects.map(p => p.id).join(',') + ':' + !!pending + ':' + error + ':' + (P && P.removed ? 'r' : '');
      if (key === lastKey && !force) return;
      if (key === lastKey && force && app.querySelector('#join')) { // keep what's typed; just refresh the button
        const b = app.querySelector('#join button'); if (b) { b.disabled = !!pending; b.textContent = pending ? 'Joining…' : 'Join with 100 coins'; }
        return;
      }
      lastKey = key; lastAppHtml = '';
      app.innerHTML = (P && P.removed ? '<p class="err center-text">The host removed you from the game. You can join again.</p>' : '') + joinView();
      const f = $('#join');
      if (f) f.onsubmit = e => {
        e.preventDefault();
        me.name = f.name.value.trim(); me.projectId = f.project.value;
        if (!me.name || !me.projectId) return;
        store.set(KEY, me);
        lastKey = '';
        send({ t: 'join', name: me.name, projectId: me.projectId === 'none' ? null : me.projectId });
      };
      return;
    }
    lastKey = '';
    const html = buildView();
    if (html !== lastAppHtml) { app.innerHTML = html; lastAppHtml = html; } // unchanged view: keep the same buttons
    tick();
  }

  /* Change the amount in place: the buttons stay the same elements under the finger,
     so fast tapping on - and + is never broken up by a redraw. */
  function setAmount(v) {
    const max = Math.min(RULES.MAX, P ? P.remaining : RULES.MAX);
    amount = Math.max(RULES.MIN, Math.min(v, max));
    if (armed) { armed = null; clearTimeout(armedT); }
    const box = document.querySelector('.invest');
    if (!box) { render(true); return; }
    box.querySelector('.amount span').textContent = amount;
    box.querySelector('[data-step="-1"]').disabled = amount <= RULES.MIN;
    box.querySelector('[data-step="1"]').disabled = amount >= max;
    box.querySelectorAll('[data-amt]').forEach(b => b.classList.toggle('on', Number(b.dataset.amt) === amount));
    const inv = box.querySelector('[data-act=invest]');
    if (inv && !pending) inv.textContent = `Invest ${amount} coins`;
    const pass = box.querySelector('[data-act=pass]');
    if (pass && !pending) pass.textContent = 'Pass on this one';
    lastAppHtml = buildView(); // the screen now matches this amount, so a state update won't redraw it
  }

  document.addEventListener('click', e => {
    const step = e.target.closest('[data-step]');
    if (step) { if (!step.disabled) setAmount(amount + Number(step.dataset.step)); return; }
    const amt = e.target.closest('[data-amt]');
    if (amt) { if (!amt.disabled) setAmount(Number(amt.dataset.amt)); return; }
    const pk = e.target.closest('[data-pick]');
    if (pk) { pick = pk.dataset.pick; armed = null; render(true); return; }
    const act = e.target.closest('[data-act]');
    if (!act || act.disabled) return;
    const a = act.dataset.act;
    if (a === 'rejoin') { P = Object.assign({}, P, { name: '' }); lastKey = ''; render(true); return; }
    if (armed !== a) { arm(a); return; }
    armed = null;
    if (a === 'invest') send({ t: 'invest', projectId: S.current, amount });
    if (a === 'pass') send({ t: 'invest', projectId: S.current, amount: 0 });
    if (a === 'bonus' && pick) send({ t: 'bonus', projectId: pick });
  });

  function tick() {
    if (!S) return;
    const rg = document.getElementById('pitch-ring');
    if (rg) PG.setRing(rg, (S.pitchEndsAt || 0) - Date.now(), (S.pitchEndsAt || 0) - (S.pitchFrom || Date.now()));
    document.querySelectorAll('[data-until]').forEach(el => {
      const until = S[el.dataset.until];
      if (!until) { el.textContent = ''; return; }
      const left = until - Date.now();
      el.textContent = left > 0 ? fmtTime(left) : "Time's up!";
      el.classList.toggle('over', left <= 0);
    });
  }
  setInterval(tick, 500);
})();
