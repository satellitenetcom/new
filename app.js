/* DSA Management Dashboard – frontend (static; talks to the Apps Script API) */
(function () {
  'use strict';

  const CFG = window.APP_CONFIG || {};
  const S = {
    token: localStorage.getItem('dsa_token') || '',
    mustChange: localStorage.getItem('dsa_must_change') === '1',
    data: null,
    view: (location.hash || '#overview').slice(1),
    f: { leads: { q: '', status: '', dsa: '', emp: '', inc: '', from: '', to: '' }, dsas: { q: '', status: '', emp: '' } },
    photoCache: {},
    photoLists: {},
    uid: localStorage.getItem('dsa_uid') || '',
    queue: [],
    sig: '',
    sync: { state: 'idle', at: 0, msg: '' },
  };

  /* ---------------- on-device store (IndexedDB) – the dashboard opens instantly from here ---------------- */
  const DB = {
    p: null,
    open() {
      if (!this.p) this.p = new Promise((res, rej) => {
        const r = indexedDB.open('dsa-dashboard', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('kv');
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
      });
      return this.p;
    },
    async get(k) {
      try { const db = await this.open(); return await new Promise((res) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(undefined); }); }
      catch (e) { return undefined; }
    },
    async set(k, v) { try { const db = await this.open(); db.transaction('kv', 'readwrite').objectStore('kv').put(v, k); } catch (e) { /* private mode etc. */ } },
    async clear() { try { const db = await this.open(); db.transaction('kv', 'readwrite').objectStore('kv').clear(); } catch (e) { /* ignore */ } },
  };
  const bootKey = () => 'boot:' + S.uid;
  const sigOf = (d) => JSON.stringify([d.leads, d.dsas, d.users, d.batches, d.settings, d.me, d.nc, d.lists]);
  let saveTimer = null;
  function saveLocal() { clearTimeout(saveTimer); saveTimer = setTimeout(() => { if (S.data && S.uid) DB.set(bootKey(), stripDerived(S.data)); }, 400); }
  function stripDerived(d) {
    return { me: d.me, settings: Object.assign({}, d.settings, { leadFormBase: undefined }), lists: d.lists, users: d.users, dsas: d.dsas, leads: d.leads, batches: d.batches, nc: d.nc, serverTime: d.serverTime };
  }

  /* ------------------------------------------------------------------ utils */
  const $ = (s, r = document) => r.querySelector(s);
  const APP_VERSION = '2026.12.24c';
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const inr = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
  const isBlank = (v) => v === '' || v === null || v === undefined;
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0) + '%';
  const opt = (v, cur, label) => `<option value="${esc(v)}"${String(v) === String(cur) ? ' selected' : ''}>${esc(label == null ? v : label)}</option>`;

  function parseD(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/.exec(String(s || ''));
    return m ? new Date(+m[1], m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)) : null;
  }
  function fmtDate(s, withTime) {
    const d = parseD(s);
    if (!d) return esc(s || '');
    const o = { day: '2-digit', month: 'short', year: 'numeric' };
    if (withTime && /\d{2}:\d{2}/.test(s)) Object.assign(o, { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleString('en-IN', o);
  }
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  function weekStart(d) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
  function nextMonday10() {
    const n = new Date(); const d = weekStart(n); d.setHours(10, 0, 0, 0);
    if (d <= n) d.setDate(d.getDate() + 7);
    return d;
  }

  function toast(msg, type) {
    const t = document.createElement('div');
    t.className = 'toast ' + (type || '');
    t.textContent = msg;
    $('#toasts').appendChild(t);
    setTimeout(() => t.remove(), type === 'err' ? 6000 : 3500);
  }

  async function api(action, payload) {
    if (!CFG.API_URL || /PASTE_YOUR/.test(CFG.API_URL)) throw new Error('API_URL is not set in config.js');
    let res;
    try {
      res = await fetch(CFG.API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action, payload: payload || {}, token: S.token }),
      });
    } catch (e) {
      throw new Error('Cannot reach the server. Check your internet connection.');
    }
    let j;
    try { j = await res.json(); } catch (e) { throw new Error('Unexpected server response.'); }
    if (!j.ok) {
      if (j.auth === false) { logout(true); }
      if (j.mustChange) { S.mustChange = true; localStorage.setItem('dsa_must_change', '1'); render(); }
      throw new Error(j.error || 'Request failed');
    }
    return j.data;
  }

  async function busy(btn, fn) {
    if (!btn) return fn();
    const html = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> ' + html;
    try { return await fn(); } finally { btn.disabled = false; btn.innerHTML = html; }
  }

  function formData(root) {
    const o = {};
    $$('[name]', root).forEach((el) => {
      if (el.disabled) return;   // read-only fields are never sent
      if (el.type === 'checkbox') o[el.name] = el.checked;
      else o[el.name] = el.value.trim();
    });
    return o;
  }

  function downloadCSV(name, head, rows) {
    const cell = (v) => { let s = v == null ? '' : String(v); if (/^[=+\-@]/.test(s)) s = "'" + s; return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const csv = '\ufeff' + [head].concat(rows).map((r) => r.map(cell).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  /* ------------------------------------------------------------- data model */
  const role = () => S.data.me.Role;
  const isAdmin = () => role() === 'Admin';
  const isBO = () => role() === 'BackOffice';
  const isEmp = () => role() === 'Employee';
  const empName = (id, fallback) => (S.data.userMap[id] && S.data.userMap[id].Name) || fallback || id || '';

  const normUid = (v) => String(v == null ? '' : v).replace(/\s+/g, '').toUpperCase();
  // Mirrors the server rule: User ID is the source of truth – one User ID is paid once.
  function eligibility(leads) {
    const sent = {}; const seen = {}; const eligible = []; const dups = [];
    leads.forEach((l) => { if (l.IncentiveStatus === 'Sent' && l.CustomerUserID) sent[normUid(l.CustomerUserID)] = true; });
    leads.forEach((l) => {
      if (l.IncentiveStatus || l.Status !== 'Connection Done' || isBlank(l.PendingPayment) || Number(l.PendingPayment) !== 0 || !l.DSACode) return;
      const uid = normUid(l.CustomerUserID); if (!uid) return;
      if (sent[uid] || seen[uid]) { dups.push(l); return; }
      seen[uid] = true; eligible.push(l);
    });
    return { eligible, dups };
  }

  function derive() {
    const d = S.data;
    d.userMap = Object.fromEntries(d.users.map((u) => [u.UserID, u]));
    d.dsaMap = Object.fromEntries(d.dsas.map((x) => [x.DSACode, x]));
    d.employees = d.users.filter((u) => u.Role === 'Employee');
    d.slabs = SLABS.map((sl) => {
      const total = Math.max(0, Number(d.settings[sl.totalKey]) || 0);
      return Object.assign({}, sl, { total, def: Math.min(Number(d.settings[sl.defKey]) || 0, total), from: Number(d.settings[sl.fromKey]) || 0 });
    });
    d.slab = Object.fromEntries(d.slabs.map((x) => [x.key, x]));
    const el = eligibility(d.leads);
    d.eligible = el.eligible; d.dups = el.dups;
    d.eligibleIds = new Set(el.eligible.map((l) => l.LeadID));
    d.dupIds = new Set(el.dups.map((l) => l.LeadID));
    d.byMobile = {};
    d.leads.forEach((l) => { (d.byMobile[l.Mobile] = d.byMobile[l.Mobile] || []).push(l); });
    d.dsaStats = {};
    d.dsas.forEach((x) => { d.dsaStats[x.DSACode] = { leads: 0, done: 0, sent: 0, earned: 0, due: 0, last: '' }; });
    d.leads.forEach((l) => {
      const s = d.dsaStats[l.DSACode] || (d.dsaStats[l.DSACode] = { leads: 0, done: 0, sent: 0, earned: 0, due: 0, last: '' });
      s.leads++;
      if (l.Status === 'Connection Done') s.done++;
      if (l.IncentiveStatus === 'Sent') { s.sent++; s.earned += Number(l.DSAIncentive) || 0; }
      if (d.eligibleIds.has(l.LeadID)) s.due += leadRates(l).dsa;
      if (l.CreatedAt > s.last) s.last = l.CreatedAt;
    });
    d.settings.leadFormBase = d.settings.LEAD_FORM_URL || new URL('lead.html', location.href).href;
  }

  /** Commission slabs by plan amount: higher (₹500), lower (₹300), below the lower slab nothing. */
  const SLABS = [
    { key: 'high', label: 'Higher slab', share: 'DSAShare', emp: 'EmpShare', totalKey: 'INCENTIVE_TOTAL', defKey: 'DSA_RATE', fromKey: 'SLAB_HIGH_FROM' },
    { key: 'mid', label: 'Lower slab', share: 'DSAShareMid', emp: 'EmpShareMid', totalKey: 'INCENTIVE_TOTAL_MID', defKey: 'DSA_RATE_MID', fromKey: 'SLAB_MID_FROM' },
  ];
  function slabOf(amount) {
    const a = Number(amount) || 0, sl = S.data.slab;
    return a >= sl.high.from ? 'high' : a >= sl.mid.from ? 'mid' : 'nil';
  }
  function slabRange(key) {
    const sl = S.data.slab;
    return key === 'high' ? `plan ₹${sl.high.from.toLocaleString('en-IN')} and above`
      : key === 'mid' ? `plan ₹${sl.mid.from.toLocaleString('en-IN')} – ₹${(sl.high.from - 1).toLocaleString('en-IN')}`
      : `plan is below ₹${sl.mid.from.toLocaleString('en-IN')}`;
  }
  /** A DSA's split in a slab; the employee always gets the slab total minus the DSA share. */
  function dsaRates(x, key = 'high') {
    if (key === 'nil') return { dsa: 0, emp: 0, total: 0, custom: false };
    const sl = S.data.slab[key];
    if (x && !isBlank(x[sl.share])) { const a = Number(x[sl.share]) || 0, b = Number(x[sl.emp]) || 0; return { dsa: a, emp: b, total: a + b, custom: true }; }
    return { dsa: sl.def, emp: sl.total - sl.def, total: sl.total, custom: false };
  }
  /** Rate fixed on the lead at Connection Done; otherwise the DSA's current split for the lead's plan slab. */
  function leadRates(l) {
    if (!isBlank(l.DSAIncentive)) { const a = Number(l.DSAIncentive) || 0, b = Number(l.EmpIncentive) || 0; return { dsa: a, emp: b, total: a + b }; }
    return dsaRates(S.data.dsaMap[l.DSACode], slabOf(l.PlanAmount));
  }
  const splitText = (x) => S.data.slabs.map((sl) => { const r = dsaRates(x, sl.key); return `${inr(r.dsa)} / ${inr(r.emp)}`; }).join(' · ');
  const sumRates = (leads, who) => leads.reduce((a, l) => { const r = leadRates(l); return a + (who === 'dsa' ? r.dsa : who === 'emp' ? r.emp : r.dsa + r.emp); }, 0);

  function setRecord(listName, key, rec) {
    const list = S.data[listName];
    const i = list.findIndex((x) => x[key] === rec[key]);
    if (i >= 0) list[i] = Object.assign({}, list[i], rec); else list.push(rec);
    derive();
  }

  /* --------------------------------------------------------------- pills */
  function statusPill(s) {
    const c = { 'Pending by Customer': 'amber', 'Work In Progress': 'blue', 'Wiring Done': 'violet', 'Connection Done': 'green',
      'Permission Issue': 'red', 'Operator Issue': 'red', 'Cancelled by Customer': 'red' }[s] || '';
    return s ? `<span class="pill ${c}">${esc(s)}</span>` : '<span class="pill amber">No status yet</span>';
  }
  function dsaPill(s) {
    const c = { Identified: 'blue', Onboarding: 'amber', Active: 'green', Inactive: 'red' }[s] || '';
    return `<span class="pill ${c}">${esc(s || '—')}</span>`;
  }
  function incPill(l) {
    if (l.IncentiveStatus === 'Sent') return `<span class="pill green" title="${esc(l.IncentiveBatchID)}">Sent</span>`;
    if (l.IncentiveStatus) return `<span class="pill red">${esc(l.IncentiveStatus)}</span>`;
    if (S.data.eligibleIds.has(l.LeadID)) return '<span class="pill amber">Due Monday</span>';
    if (S.data.dupIds.has(l.LeadID)) return '<span class="pill red">Duplicate User ID</span>';
    if (l.Status === 'Connection Done' && !l.CustomerUserID) return '<span class="pill red">User ID missing</span>';
    if (l.Status === 'Connection Done') return '<span class="pill">Payment pending</span>';
    return '<span class="muted">—</span>';
  }

  /* --------------------------------------------------------------- modal */
  function openOverlay(html, cls) {
    const ov = document.createElement('div');
    ov.className = 'overlay ' + (cls || '');
    ov.innerHTML = html;
    document.body.appendChild(ov);
    const h = { el: ov, onClose: null };
    const close = () => { if (!ov.isConnected) return; ov.remove(); document.removeEventListener('keydown', onKey); if (h.onClose) h.onClose(); };
    h.close = close;
    const onKey = (e) => { if (e.key === 'Escape' && document.body.lastElementChild === ov) close(); };
    document.addEventListener('keydown', onKey);
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) close(); });
    $$('[data-close]', ov).forEach((b) => b.addEventListener('click', close));
    return h;
  }
  function dialog(title, body, foot) {
    return openOverlay(`<div class="dialog" role="dialog" aria-label="${esc(title)}"><div class="dlg-h"><h3>${esc(title)}</h3><button class="btn ghost sm x" data-close aria-label="Close">✕</button></div>
      <div class="dlg-b">${body}</div>${foot ? `<div class="dlg-f">${foot}</div>` : ''}</div>`, 'center');
  }
  function confirmBox(title, msg, okLabel, danger) {
    return new Promise((resolve) => {
      let done = false;
      const fin = (v) => { if (!done) { done = true; resolve(v); } };
      const m = dialog(title, `<p style="margin:0">${msg}</p>`, `<button class="btn" data-close>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" id="cOk">${esc(okLabel || 'OK')}</button>`);
      m.onClose = () => fin(false);
      $('#cOk', m.el).onclick = () => { fin(true); m.close(); };
    });
  }

  /* --------------------------------------------------------------- render */
  function render() {
    const app = $('#app');
    if (!S.token) return renderLogin(app);
    if (S.mustChange) return renderChangePw(app, true);
    if (!S.data) {
      app.innerHTML = '<div class="loading"><span class="spinner"></span> Loading dashboard…</div>';
      if (!S.booting) {
        S.booting = true;
        DB.get(bootKey()).then((cached) => {
          if (cached && !S.data && S.token) { S.data = cached; S.sig = sigOf(cached); derive(); render(); }
          sync();
        });
      }
      return;
    }
    renderShell(app);
  }

  /* ---------------- background sync: never blocks the screen ---------------- */
  async function sync() {
    if (!S.token || S.mustChange || S.syncing) return;
    if (S.queue.length) { S.syncAfterQueue = true; return; }
    S.syncing = true; setSync('syncing');
    try {
      const d = await api('bootstrap');
      S.uid = d.me.UserID; localStorage.setItem('dsa_uid', S.uid);
      if (S.queue.length) { S.syncAfterQueue = true; }          // edits started meanwhile – keep them, sync again later
      else {
        const sig = sigOf(d);
        const first = !S.data;
        if (sig !== S.sig) { S.sig = sig; S.data = d; derive(); if (first) render(); else { rerenderSafe(); refreshOpenLead(); } }
        else S.data.serverTime = d.serverTime;
        DB.set(bootKey(), d);
      }
      setSync('ok');
    } catch (e) {
      setSync('err', e.message);
      if (!S.data && S.token && !S.mustChange) $('#app').innerHTML = `<div class="loading">${esc(e.message)} &nbsp;<button class="btn" id="retry">Retry</button></div>`, $('#retry').onclick = () => { S.booting = false; render(); };
    } finally { S.syncing = false; }
  }

  /** An open lead panel shows the latest data: reloaded if untouched, otherwise a notice to reload. */
  function refreshOpenLead() {
    const o = S.openLead;
    if (!o || !o.ov.el.isConnected) return;
    const l = S.data.leads.find((x) => x.LeadID === o.id);
    if (!l || JSON.stringify(l) === o.key) return;
    if (!o.dirty) {
      const b = $('.dlg-b', o.ov.el); const top = b ? b.scrollTop : 0;
      o.ov.close(); openLead(o.id);
      const nb = S.openLead && $('.dlg-b', S.openLead.ov.el); if (nb) nb.scrollTop = top;
      return;
    }
    if ($('.upd-note', o.ov.el)) return;
    const n = document.createElement('div');
    n.className = 'note warn upd-note'; n.style.marginBottom = '10px';
    n.innerHTML = 'This lead was just updated (for example from the New Connections sheet). <button class="btn sm" type="button">Reload</button>';
    $('button', n).onclick = () => { o.ov.close(); openLead(o.id); };
    const b = $('.dlg-b', o.ov.el); if (b) b.prepend(n);
  }

  function setSync(state, msg) {
    if (state) { S.sync.state = state; S.sync.msg = msg || ''; if (state === 'ok') S.sync.at = Date.now(); }
    const el = $('#syncState'); if (!el) return;
    const q = S.queue.length;
    const t = S.sync.at ? new Date(S.sync.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '';
    el.innerHTML = q ? `<span class="dot amber"></span>Saving ${q}…`
      : S.sync.state === 'syncing' ? `<span class="dot blue"></span>Syncing…`
      : S.sync.state === 'err' ? `<span class="dot red"></span><span title="${esc(S.sync.msg)}">Offline – showing saved data</span>`
      : `<span class="dot green"></span>Up to date${t ? ' · ' + t : ''}`;
  }

  setInterval(() => { if (document.visibilityState === 'visible' && S.data) sync(); }, 45000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.data && Date.now() - S.sync.at > 10000) sync(); });
  window.addEventListener('online', () => { if (S.data) { pump(); sync(); } });
  window.addEventListener('beforeunload', (e) => { if (S.queue.length) { e.preventDefault(); e.returnValue = ''; } });

  /* ---------------- instant saves: update the screen now, send to the server in the background ---------------- */
  function enqueue(job) { S.queue.push(job); setSync(); pump(); }
  async function pump() {
    if (S.pumping) return;
    S.pumping = true;
    while (S.queue.length) {
      const job = S.queue[0];
      try {
        const r = await api(job.action, job.payload);
        if (job.ok) job.ok(r);
      } catch (e) {
        if (/reach the server/.test(e.message)) { setSync('err', e.message); S.pumping = false; setTimeout(pump, 5000); return; } // retry when back online
        if (job.fail) job.fail(e);
        toast(`Not saved – ${job.label}: ${e.message}`, 'err');
        S.syncAfterQueue = true;
      }
      S.queue.shift(); setSync();
    }
    S.pumping = false;
    if (S.data) { S.sig = sigOf(S.data); saveLocal(); }
    if (S.syncAfterQueue) { S.syncAfterQueue = false; sync(); }
  }

  /** Re-draw the page, but never while the user is typing in it. */
  function rerenderSafe() {
    const a = document.activeElement; const v = $('#view');
    if (v && a && v.contains(a) && /INPUT|SELECT|TEXTAREA/.test(a.tagName) && !a.closest('form') && a.id) {
      const id = a.id; let s0 = null, s1 = null;
      try { s0 = a.selectionStart; s1 = a.selectionEnd; } catch (e) { /* select box */ }
      rerender();
      const b = document.getElementById(id);
      if (b) { b.focus(); try { if (s0 != null) b.setSelectionRange(s0, s1); } catch (e) { /* ignore */ } }
      return;
    }
    if (v && a && v.contains(a) && /INPUT|SELECT|TEXTAREA/.test(a.tagName)) {
      if (!S.deferred) { S.deferred = true; a.addEventListener('blur', () => { S.deferred = false; setTimeout(rerender, 0); }, { once: true }); }
      return;
    }
    rerender();
  }

  function renderLogin(app) {
    const company = CFG.COMPANY_NAME || 'DSA';
    app.innerHTML = `<div class="login-wrap"><form class="login-card" id="loginF" autocomplete="on">
      <div class="brandmark">${esc(company.slice(0, 2).toUpperCase())}</div>
      <h1>${esc(company)}</h1><p>DSA management dashboard</p>
      <div class="grid">
        <label class="f">Username<input class="in" name="username" autocomplete="username" required autofocus></label>
        <label class="f">Password<input class="in" type="password" name="password" autocomplete="current-password" required></label>
        <button class="btn primary block" type="submit">Log in</button>
      </div></form></div>`;
    $('#loginF').onsubmit = (e) => {
      e.preventDefault();
      const btn = $('button[type=submit]', e.target);
      busy(btn, async () => {
        try {
          const r = await api('login', formData(e.target));
          S.token = r.token; localStorage.setItem('dsa_token', r.token);
          S.mustChange = !!r.mustChange; localStorage.setItem('dsa_must_change', r.mustChange ? '1' : '');
          S.uid = r.user.UserID; localStorage.setItem('dsa_uid', S.uid);
          S.booting = false;
          render();
        } catch (err) { toast(err.message, 'err'); }
      });
    };
  }

  function renderChangePw(app, forced) {
    const html = `<form id="pwF" class="grid">
      ${forced ? '<div class="note warn">Please set a new password before continuing.</div>' : ''}
      <label class="f">Current password<input class="in" type="password" name="oldPassword" autocomplete="current-password" required></label>
      <label class="f">New password<input class="in" type="password" name="newPassword" autocomplete="new-password" required minlength="8"></label>
      <label class="f">Confirm new password<input class="in" type="password" name="confirm" autocomplete="new-password" required></label>
      <div class="muted small">At least 8 characters, with letters and numbers.</div>
      <button class="btn primary block" type="submit">Change password</button>
      ${forced ? '<button class="btn ghost block" type="button" id="pwOut">Log out</button>' : ''}</form>`;
    let m = null;
    if (forced) app.innerHTML = `<div class="login-wrap"><div class="login-card"><h1>Change password</h1><p>&nbsp;</p>${html}</div></div>`;
    else m = dialog('Change password', html);
    const f = $('#pwF');
    if ($('#pwOut')) $('#pwOut').onclick = () => logout();
    f.onsubmit = (e) => {
      e.preventDefault();
      const v = formData(f);
      if (v.newPassword !== v.confirm) return toast('New passwords do not match.', 'err');
      busy($('button[type=submit]', f), async () => {
        try {
          await api('changePassword', v);
          S.mustChange = false; localStorage.removeItem('dsa_must_change');
          toast('Password changed.', 'ok');
          if (m) m.close(); else { S.booting = false; render(); }
        } catch (err) { toast(err.message, 'err'); }
      });
    };
  }

  function logout(expired) {
    S.token = ''; S.data = null; S.mustChange = false; S.booting = false; S.sig = ''; S.queue = [];
    S.photoCache = {}; S.photoLists = {};
    localStorage.removeItem('dsa_token'); localStorage.removeItem('dsa_must_change'); localStorage.removeItem('dsa_uid');
    DB.clear();   // customer data never stays on a logged-out device
    if (expired) toast('Session expired. Please log in again.', 'err');
    render();
  }

  const NAV = [
    { id: 'overview', label: 'Overview', icon: '◧' },
    { id: 'leads', label: 'Leads', icon: '☰' },
    { id: 'dsas', label: 'DSAs', icon: '◎' },
    { id: 'incentives', label: 'Incentives', icon: '₹' },
    { id: 'users', label: 'Users', icon: '☺', roles: ['Admin'] },
    { id: 'settings', label: 'Settings', icon: '⚙', roles: ['Admin'] },
  ];

  function renderShell(app) {
    const d = S.data;
    const nav = NAV.filter((n) => !n.roles || n.roles.includes(role()));
    if (!nav.some((n) => n.id === S.view)) S.view = 'overview';
    const counts = { leads: d.leads.filter((l) => !l.Status).length, incentives: d.eligible.length };
    const company = d.settings.COMPANY_NAME || CFG.COMPANY_NAME || '';
    app.innerHTML = `<div class="shell">
      <aside class="side" id="side">
        <div class="brand"><div class="brandmark">${esc(company.slice(0, 2).toUpperCase())}</div><div>${esc(company)}<div class="small" style="color:#9fb3cc;font-weight:500">DSA Management</div></div></div>
        <nav>${nav.map((n) => `<a href="#${n.id}" class="${S.view === n.id ? 'on' : ''}"><span style="width:18px;text-align:center">${n.icon}</span>${esc(n.id === 'dsas' && isEmp() ? 'My DSAs' : n.label)}${counts[n.id] ? `<span class="count">${counts[n.id]}</span>` : ''}</a>`).join('')}</nav>
        <div class="me"><div style="display:flex;align-items:center;gap:6px"><div id="syncState" class="sync" style="flex:1"></div><button class="btn ghost sm" id="syncBtn" title="Check for updates now (also reads the New Connections sheet)" style="color:#cfe0f5;padding:2px 8px;margin-bottom:8px">↻</button></div><div class="small" style="color:#9fb0c6;margin:2px 0 6px">App version ${APP_VERSION}</div><b>${esc(d.me.Name)}</b>${esc(d.me.Role === 'BackOffice' ? 'Back office' : d.me.Role)} · ${esc(d.me.UserID)}
          <div style="display:flex;gap:6px"><button class="btn sm" id="chpw">Password</button><button class="btn sm" id="logout">Log out</button></div></div>
      </aside>
      <main class="main"><div class="topbar"><button class="btn sm menu-btn" id="menuBtn" aria-label="Menu">☰</button><div><h2 id="vTitle"></h2><div class="sub" id="vSub"></div></div><div class="actions" id="vActions"></div></div>
      <div class="content" id="view"></div></main></div>`;
    $('#logout').onclick = () => logout();
    $('#syncBtn').onclick = async () => {
      const b = $('#syncBtn'); b.disabled = true; setSync('syncing');
      try { if (!isEmp() && S.data.nc && S.data.nc.enabled) await api('syncNow'); } catch (e) { toast(e.message, 'err'); }
      await sync(); b.disabled = false;
    };
    $('#chpw').onclick = () => renderChangePw(null, false);
    $('#menuBtn').onclick = (e) => { e.stopPropagation(); $('#side').classList.toggle('open'); };
    $('.main').addEventListener('click', () => $('#side').classList.remove('open'));
    $$('#side nav a').forEach((a) => a.addEventListener('click', () => $('#side').classList.remove('open')));
    VIEWS[S.view]();
    setSync();
  }

  function setHead(title, sub, actions) {
    $('#vTitle').textContent = title;
    $('#vSub').innerHTML = sub || '';
    $('#vActions').innerHTML = actions || '';
  }

  function rerender() {
    if (!S.data) return;
    const y = window.scrollY; const ts = $('.tbl-wrap') ? $('.tbl-wrap').scrollLeft : 0;
    renderShell($('#app'));
    window.scrollTo(0, y); if ($('.tbl-wrap')) $('.tbl-wrap').scrollLeft = ts;
  }

  window.addEventListener('hashchange', () => { S.view = (location.hash || '#overview').slice(1); rerender(); });

  async function refresh(btn) {
    if (btn) { btn.disabled = true; setTimeout(() => { btn.disabled = false; }, 1500); }
    await sync();
  }

  /* ============================================================ OVERVIEW */
  const VIEWS = {};
  VIEWS.overview = function () {
    const d = S.data;
    setHead(isEmp() ? 'My performance' : 'Overview', `Updated ${fmtDate(d.serverTime, true)}`, '<button class="btn" id="refresh">↻ Refresh</button>');
    $('#refresh').onclick = (e) => refresh(e.currentTarget);

    const monthKey = ymd(new Date()).slice(0, 7);
    const leadsMonth = d.leads.filter((l) => String(l.CreatedAt).slice(0, 7) === monthKey).length;
    const done = d.leads.filter((l) => l.Status === 'Connection Done');
    const open = d.leads.filter((l) => l.Status !== 'Connection Done' && !d.lists.closedLost.includes(l.Status));
    const activeDsas = d.dsas.filter((x) => x.Status === 'Active').length;
    const productive = d.dsas.filter((x) => (d.dsaStats[x.DSACode] || {}).done > 0).length;
    const sent = d.leads.filter((l) => l.IncentiveStatus === 'Sent');
    const paid = sent.reduce((a, l) => a + (isEmp() ? Number(l.EmpIncentive) || 0 : (Number(l.DSAIncentive) || 0) + (Number(l.EmpIncentive) || 0)), 0);

    const kpis = `<div class="kpis">
      <div class="kpi"><div class="l">${isEmp() ? 'My DSAs' : 'DSAs'}</div><div class="v">${d.dsas.length}</div><div class="s">${activeDsas} active · ${productive} with connections</div></div>
      <div class="kpi"><div class="l">Leads</div><div class="v">${d.leads.length}</div><div class="s">${leadsMonth} this month · ${open.length} open</div></div>
      <div class="kpi"><div class="l">Connections done</div><div class="v">${done.length}</div><div class="s">${pct(done.length, d.leads.length)} of leads converted</div></div>
      <div class="kpi accent"><div class="l">${isEmp() ? 'My incentive due Monday' : 'Incentive due Monday'}</div><div class="v">${inr(sumRates(d.eligible, isEmp() ? 'emp' : 'all'))}</div><div class="s">${d.eligible.length} connection(s) · fully paid</div></div>
      <div class="kpi"><div class="l">${isEmp() ? 'My incentive sent to date' : 'Incentive sent to date'}</div><div class="v">${inr(paid)}</div><div class="s">${sent.length} connection(s)</div></div>
    </div>`;

    // weekly trend (last 8 weeks)
    const weeks = [];
    const ws0 = weekStart(new Date());
    for (let i = 7; i >= 0; i--) { const w = new Date(ws0); w.setDate(w.getDate() - 7 * i); weeks.push({ start: w, key: ymd(w), leads: 0, done: 0 }); }
    const wIdx = Object.fromEntries(weeks.map((w, i) => [w.key, i]));
    d.leads.forEach((l) => {
      const c = parseD(l.CreatedAt); if (c) { const k = ymd(weekStart(c)); if (k in wIdx) weeks[wIdx[k]].leads++; }
      const cd = l.Status === 'Connection Done' && parseD(l.ConnectionDate); if (cd) { const k = ymd(weekStart(cd)); if (k in wIdx) weeks[wIdx[k]].done++; }
    });
    const maxW = Math.max(1, ...weeks.map((w) => Math.max(w.leads, w.done)));
    const trend = `<div class="card"><div class="card-h"><h3>Weekly trend</h3><div class="legend" style="margin-left:auto"><span><i style="background:#9cc0ee"></i>New leads</span><span><i style="background:var(--green)"></i>Connections done</span></div></div>
      <div class="card-b"><div class="cols">${weeks.map((w) => `<div class="col" title="Week of ${fmtDate(w.key)}: ${w.leads} leads, ${w.done} connections">
        <div class="val">${w.leads}/${w.done}</div>
        <div style="display:flex;gap:3px;align-items:flex-end;height:120px;width:100%;justify-content:center">
          <div style="width:40%;max-width:18px;height:${(w.leads / maxW) * 100}%;background:#9cc0ee;border-radius:3px 3px 0 0;min-height:${w.leads ? 2 : 0}px"></div>
          <div style="width:40%;max-width:18px;height:${(w.done / maxW) * 100}%;background:var(--green);border-radius:3px 3px 0 0;min-height:${w.done ? 2 : 0}px"></div>
        </div><div class="lab">${w.start.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}</div></div>`).join('')}</div></div></div>`;

    const byStatus = [['', d.leads.filter((l) => !l.Status).length]].concat(d.lists.leadStatuses.map((s) => [s, d.leads.filter((l) => l.Status === s).length]));
    const maxS = Math.max(1, ...byStatus.map((x) => x[1]));
    const statusCard = `<div class="card"><div class="card-h"><h3>Leads by status</h3></div><div class="card-b"><div class="bars">
      ${byStatus.map(([s, n]) => `<a class="bar-row" href="#leads" data-status="${esc(s || '__none')}" style="text-decoration:none;color:inherit"><span>${s ? esc(s) : '<i>No status yet</i>'}</span><div class="bar-track"><div class="bar-fill" style="width:${(n / maxS) * 100}%;background:${s === 'Connection Done' ? 'var(--green)' : d.lists.closedLost.includes(s) ? '#e8a39c' : 'var(--blue)'}"></div></div><span class="num" style="text-align:right">${n}</span></a>`).join('')}
    </div></div></div>`;

    // employee performance
    let empCard = '';
    if (!isEmp()) {
      const rows = d.employees.map((e) => {
        const ds = d.dsas.filter((x) => x.EmployeeID === e.UserID);
        const ls = d.leads.filter((l) => l.EmployeeID === e.UserID);
        return { e, dsas: ds.length, onb: ds.filter((x) => x.Status === 'Onboarding').length, act: ds.filter((x) => x.Status === 'Active').length,
          prod: ds.filter((x) => (d.dsaStats[x.DSACode] || {}).done > 0).length, leads: ls.length, done: ls.filter((l) => l.Status === 'Connection Done').length,
          earned: ls.filter((l) => l.IncentiveStatus === 'Sent').reduce((a, l) => a + (Number(l.EmpIncentive) || 0), 0),
          due: sumRates(ls.filter((l) => d.eligibleIds.has(l.LeadID)), 'emp') };
      }).sort((a, b) => b.done - a.done || b.dsas - a.dsas);
      empCard = `<div class="card mt"><div class="card-h"><h3>Employee performance</h3><span class="muted">DSAs identified, onboarded and activated</span></div>
        <div style="overflow:auto"><table class="t"><thead><tr><th>Employee</th><th class="num">DSAs</th><th class="num">Onboarding</th><th class="num">Active</th><th class="num">With connections</th><th class="num">Leads</th><th class="num">Connections</th><th class="num">Incentive sent</th><th class="num">Due Monday</th></tr></thead>
        <tbody>${rows.length ? rows.map((r) => `<tr><td><b>${esc(r.e.Name)}</b> <span class="muted small">${esc(r.e.UserID)}</span>${r.e.Active ? '' : ' <span class="pill red">inactive</span>'}</td><td class="num">${r.dsas}</td><td class="num">${r.onb}</td><td class="num">${r.act}</td><td class="num">${r.prod}</td><td class="num">${r.leads}</td><td class="num">${r.done}</td><td class="num">${inr(r.earned)}</td><td class="num">${inr(r.due)}</td></tr>`).join('') : '<tr><td colspan="9" class="empty">No employees yet. Add them under Users.</td></tr>'}</tbody></table></div></div>`;
    }

    const top = d.dsas.map((x) => ({ x, s: d.dsaStats[x.DSACode] || {} })).sort((a, b) => b.s.done - a.s.done || b.s.leads - a.s.leads).slice(0, 10);
    const topCard = `<div class="card mt"><div class="card-h"><h3>Top DSAs</h3><a href="#dsas" class="small" style="margin-left:auto">All DSAs →</a></div>
      <div style="overflow:auto"><table class="t"><thead><tr><th>DSA</th>${isEmp() ? '' : '<th>Employee</th>'}<th>Status</th><th class="num">Leads</th><th class="num">Connections</th><th class="num">DSA incentive sent</th></tr></thead>
      <tbody>${top.length ? top.map(({ x, s }) => `<tr class="click" data-dsa="${esc(x.DSACode)}"><td><b>${esc(x.ShopName)}</b><div class="muted small">${esc(x.DSACode)} · ${esc(x.Name)}</div></td>${isEmp() ? '' : `<td>${esc(empName(x.EmployeeID, x.EmployeeName))}</td>`}<td>${dsaPill(x.Status)}</td><td class="num">${s.leads || 0}</td><td class="num">${s.done || 0}</td><td class="num">${inr(s.earned)}</td></tr>`).join('') : `<tr><td colspan="6" class="empty">No DSAs yet.</td></tr>`}</tbody></table></div></div>`;

    const idle = d.dsas.filter((x) => x.Status !== 'Inactive' && !(d.dsaStats[x.DSACode] || {}).leads);
    const idleNote = idle.length ? `<div class="note warn mt">${idle.length} DSA(s) have not generated any lead yet: ${idle.slice(0, 6).map((x) => esc(x.ShopName)).join(', ')}${idle.length > 6 ? '…' : ''}. Visit them to check the QR poster is displayed.</div>` : '';

    $('#view').innerHTML = kpis + `<div class="two">${trend}${statusCard}</div>` + idleNote + empCard + topCard;
    $$('[data-dsa]').forEach((r) => r.addEventListener('click', () => openDsa(r.dataset.dsa)));
    $$('[data-status]').forEach((a) => a.addEventListener('click', () => { S.f.leads = Object.assign({}, S.f.leads, { status: a.dataset.status }); }));
  };

  /* =============================================================== LEADS */
  function filteredLeads() {
    const f = S.f.leads; const d = S.data;
    const q = f.q.toLowerCase();
    return d.leads.filter((l) => {
      if (f.status && (f.status === '__none' ? !!l.Status : l.Status !== f.status)) return false;
      if (f.dsa && l.DSACode !== f.dsa) return false;
      if (f.emp && l.EmployeeID !== f.emp) return false;
      if (f.from && String(l.CreatedAt).slice(0, 10) < f.from) return false;
      if (f.to && String(l.CreatedAt).slice(0, 10) > f.to) return false;
      if (f.inc === 'due' && !d.eligibleIds.has(l.LeadID)) return false;
      if (f.inc === 'sent' && l.IncentiveStatus !== 'Sent') return false;
      if (f.inc === 'pending' && !(l.Status === 'Connection Done' && Number(l.PendingPayment) > 0)) return false;
      if (f.inc === 'repeat' && !((d.byMobile[l.Mobile] || []).length > 1)) return false;
      if (q && ![l.LeadID, l.CustomerUserID, l.CustomerName, l.Mobile, l.Area, l.City, l.Pincode, l.DSAShop, l.DSACode, l.PlanName].join(' ').toLowerCase().includes(q)) return false;
      return true;
    }).sort((a, b) => String(b.CreatedAt).localeCompare(String(a.CreatedAt)));
  }

  VIEWS.leads = function () {
    const d = S.data; const f = S.f.leads;
    setHead('Leads', `${d.leads.length} total`, `<button class="btn" id="exp">⇩ Export CSV</button>${isEmp() ? '' : '<button class="btn primary" id="addLead">+ Add lead</button>'}`);
    const dsaOpts = d.dsas.slice().sort((a, b) => a.ShopName.localeCompare(b.ShopName));
    $('#view').innerHTML = `<div class="toolbar">
        <input class="in search" id="fq" placeholder="Search name, mobile, User ID, lead ID, area, DSA…" value="${esc(f.q)}">
        <select class="in" id="fstatus"><option value="">All statuses</option>${opt('__none', f.status, 'No status yet')}${d.lists.leadStatuses.map((s) => opt(s, f.status)).join('')}</select>
        <select class="in" id="fdsa"><option value="">All DSAs</option>${dsaOpts.map((x) => opt(x.DSACode, f.dsa, `${x.ShopName} (${x.DSACode})`)).join('')}</select>
        ${isEmp() ? '' : `<select class="in" id="femp"><option value="">All employees</option>${d.employees.map((e) => opt(e.UserID, f.emp, e.Name)).join('')}</select>`}
        <select class="in" id="finc"><option value="">Any incentive state</option>${opt('due', f.inc, 'Due next Monday')}${opt('sent', f.inc, 'Incentive sent')}${opt('pending', f.inc, 'Connected – payment pending')}${opt('repeat', f.inc, 'Repeat requests (same mobile)')}</select>
        <input class="in" type="date" id="ffrom" value="${esc(f.from)}" title="Created from"><input class="in" type="date" id="fto" value="${esc(f.to)}" title="Created to">
        <button class="btn ghost sm" id="fclear">Clear</button>
      </div><div id="leadTbl"></div>`;
    const bind = (id, key, ev) => { const el = $('#' + id); if (el) el.addEventListener(ev || 'change', () => { f[key] = el.value; drawLeads(); }); };
    bind('fq', 'q', 'input'); bind('fstatus', 'status'); bind('fdsa', 'dsa'); bind('femp', 'emp'); bind('finc', 'inc'); bind('ffrom', 'from'); bind('fto', 'to');
    $('#fclear').onclick = () => { S.f.leads = { q: '', status: '', dsa: '', emp: '', inc: '', from: '', to: '' }; VIEWS.leads(); };
    $('#exp').onclick = () => {
      const rows = filteredLeads();
      const head = ['LeadID', 'CreatedAt', 'Source', 'CustomerName', 'Mobile', 'AltMobile', 'Email', 'Address', 'Area', 'City', 'Pincode', 'ConnectionType', 'DSACode', 'DSAShop', 'EmployeeID', 'EmployeeName', 'Status', 'CustomerUserID', 'PlanName', 'PlanAmount', 'TotalPaid', 'PaymentMode', 'PendingPayment', 'ConnectionDate', 'Remarks', 'IncentiveStatus', 'IncentiveBatchID'];
      downloadCSV(`leads-${ymd(new Date())}.csv`, head, rows.map((l) => head.map((h) => l[h])));
    };
    if ($('#addLead')) $('#addLead').onclick = addLead;
    drawLeads();
  };

  function drawLeads() {
    const rows = filteredLeads();
    const box = $('#leadTbl'); if (!box) return;
    const showEmp = !isEmp();
    box.innerHTML = `<div class="muted small" style="margin-bottom:6px">${rows.length} lead(s)</div><div class="tbl-wrap"><table class="t"><thead><tr>
      <th>Lead</th><th>Customer</th><th>Area</th><th>DSA</th>${showEmp ? '<th>Employee</th>' : ''}<th>Status</th><th>User ID</th><th>Plan</th><th class="num">Amount</th><th class="num">Paid</th><th class="num">Pending</th><th>Incentive</th></tr></thead>
      <tbody>${rows.length ? rows.slice(0, 500).map((l) => `<tr class="click" data-lead="${esc(l.LeadID)}">
        <td class="nowrap"><b class="mono">${esc(l.LeadID)}</b><div class="muted small">${fmtDate(l.CreatedAt)}${l.Source === 'Manual' ? ' · manual' : l.Source === 'New Connections' ? ' · from sheet' : ''}${l.NCLeadID ? ' <span title="Linked to New Connections">🔗</span>' : ''}</div></td>
        <td><b>${esc(l.CustomerName)}</b><div class="muted small">${esc(l.Mobile)}${repeatBadge(l)}</div></td>
        <td>${esc(l.Area)}<div class="muted small">${esc(l.Pincode)}</div></td>
        <td>${esc(l.DSAShop)}<div class="muted small">${esc(l.DSACode)}</div></td>
        ${showEmp ? `<td>${esc(empName(l.EmployeeID, l.EmployeeName))}</td>` : ''}
        <td>${statusPill(l.Status)}</td><td class="mono">${esc(l.CustomerUserID)}</td><td>${esc(l.PlanName)}</td>
        <td class="num">${isBlank(l.PlanAmount) ? '' : inr(l.PlanAmount)}</td><td class="num">${isBlank(l.TotalPaid) ? '' : inr(l.TotalPaid)}</td>
        <td class="num">${isBlank(l.PendingPayment) ? '' : `<span style="color:${Number(l.PendingPayment) > 0 ? 'var(--red)' : 'inherit'}">${inr(l.PendingPayment)}</span>`}</td>
        <td>${incPill(l)}</td></tr>`).join('') : `<tr><td colspan="12" class="empty">No leads match. Leads appear here when a customer scans a DSA's QR code.</td></tr>`}</tbody></table></div>
      ${rows.length > 500 ? '<div class="muted small mt">Showing the latest 500. Use filters or export to see all.</div>' : ''}`;
    $$('[data-lead]', box).forEach((r) => r.addEventListener('click', () => openLead(r.dataset.lead)));
  }

  function repeatBadge(l) {
    const n = (S.data.byMobile[l.Mobile] || []).length;
    return n > 1 ? ` <span class="pill amber" title="${n} requests from this mobile">${n} requests</span>` : '';
  }

  /** Validates and applies a lead edit locally – same rules as the server. Returns an error string or null. */
  function applyLeadEdit(l, v) {
    const d = S.data; const n = Object.assign({}, l);
    ['CustomerName', 'Mobile', 'AltMobile', 'Email', 'Address', 'Area', 'City', 'Pincode', 'ConnectionType', 'Status', 'CustomerUserID', 'PlanName', 'PaymentMode', 'ConnectionDate', 'Remarks']
      .forEach((k) => { if (v[k] !== undefined) n[k] = String(v[k]).trim(); });
    n.Mobile = n.Mobile.replace(/\D/g, ''); n.AltMobile = String(n.AltMobile || '').replace(/\D/g, '');
    n.CustomerUserID = normUid(n.CustomerUserID);
    for (const k of ['PlanAmount', 'TotalPaid', 'PendingPayment']) {
      if (v[k] === undefined) continue;
      if (v[k] === '') { n[k] = ''; continue; }
      const x = Number(v[k]); if (!isFinite(x) || x < 0) return k.replace(/([A-Z])/g, ' $1').trim() + ' must be 0 or more.';
      n[k] = x;
    }
    if (!/^[6-9]\d{9}$/.test(n.Mobile)) return 'Customer mobile is not valid.';
    if (l.IncentiveStatus === 'Sent' && n.CustomerUserID !== normUid(l.CustomerUserID)) return 'User ID cannot be changed after the incentive was sent.';
    if (n.CustomerUserID) {
      const clash = d.leads.find((x) => x.LeadID !== l.LeadID && normUid(x.CustomerUserID) === n.CustomerUserID);
      if (clash) return `User ID ${n.CustomerUserID} is already on lead ${clash.LeadID} (${clash.CustomerName}). Each connection needs its own User ID.`;
    }
    if (n.Status === 'Connection Done' && !l.NCLeadID) {
      const miss = [['CustomerUserID', 'User ID'], ['PlanName', 'Plan name'], ['PlanAmount', 'Plan amount'], ['TotalPaid', 'Total paid'], ['PaymentMode', 'Payment mode'], ['PendingPayment', 'Pending payment']].filter(([k]) => isBlank(n[k])).map((x) => x[1]);
      if (miss.length) return 'For Connection Done, fill in: ' + miss.join(', ');
      if (!(Number(n.PlanAmount) > 0)) return 'Plan amount is required for Connection Done.';
      if (!n.ConnectionDate) n.ConnectionDate = ymd(new Date());
    }
    if (v.DSACode && v.DSACode !== l.DSACode) {
      const x = d.dsaMap[v.DSACode]; if (!x) return 'DSA not found.';
      Object.assign(n, { DSACode: x.DSACode, DSAName: x.Name, DSAShop: x.ShopName, EmployeeID: x.EmployeeID, EmployeeName: x.EmployeeName });
    }
    if (l.IncentiveStatus && l.IncentiveStatus !== 'Sent') n.IncentiveStatus = '';
    if (l.IncentiveStatus !== 'Sent') {
      if (n.Status === 'Connection Done' && (l.Status !== 'Connection Done' || n.DSACode !== l.DSACode || Number(n.PlanAmount) !== Number(l.PlanAmount) || isBlank(l.DSAIncentive))) {
        const r = dsaRates(d.dsaMap[n.DSACode], slabOf(n.PlanAmount)); n.DSAIncentive = r.dsa; n.EmpIncentive = r.emp; n.IncentiveSlab = r.total;
      } else if (n.Status !== 'Connection Done') { n.DSAIncentive = ''; n.EmpIncentive = ''; n.IncentiveSlab = ''; }
    }
    const now = new Date();
    n.UpdatedAt = ymd(now) + ' ' + now.toTimeString().slice(0, 8); n.UpdatedBy = d.me.Name;
    return n;
  }

  function openLead(id) {
    const d = S.data;
    const l = d.leads.find((x) => x.LeadID === id); if (!l) return;
    const canEdit = !isEmp();
    const locked = l.IncentiveStatus === 'Sent' && !isAdmin();
    const dis = !canEdit || locked ? ' disabled' : '';
    const plans = String(d.settings.PLANS || '').split(',').map((s) => s.trim()).filter(Boolean);
    const modes = String(d.settings.PAYMENT_MODES || '').split(',').map((s) => s.trim()).filter(Boolean);
    const nc = !!l.NCLeadID;
    // Linked leads: these fields come from the New Connections sheet (the master copy), so they are shown read-only here.
    const NC_FIELDS = ['CustomerName', 'Mobile', 'Email', 'Address', 'Area', 'Status', 'CustomerUserID', 'PlanName', 'PlanAmount', 'TotalPaid', 'PaymentMode', 'PendingPayment', 'ConnectionDate'];
    const disf = (name) => (nc && NC_FIELDS.includes(name) ? ' disabled' : dis);
    const inp = (name, label, type, extra) => `<label class="f${extra && extra.req ? ' req' : ''}"><span>${label}</span><input class="in" name="${name}" type="${type || 'text'}" value="${esc(l[name])}"${disf(name)}${extra && extra.attrs ? ' ' + extra.attrs : ''}></label>`;
    const ncNote = nc ? `<div class="note mt" style="margin-bottom:6px">🔗 <b>Linked to the New Connections sheet.</b> Status, User ID, plan, amounts, payment and customer details come from there and update here automatically (usually within a minute). Change them in the sheet. You can still edit remarks and the other fields here.</div>` : '';
    const incNote = l.IncentiveStatus === 'Sent'
      ? `<div class="note ok">Incentive sent in <b>${esc(l.IncentiveBatchID)}</b> on ${fmtDate(l.IncentiveSentAt, true)} · DSA ${inr(l.DSAIncentive)} · Employee ${inr(l.EmpIncentive)}.${isAdmin() ? ' You are an Admin, so you can still edit this lead, but it will not be emailed again.' : ' This lead is locked.'}</div>`
      : d.eligibleIds.has(l.LeadID) ? `<div class="note warn">Eligible. This lead goes in the incentive email on <b>${nextMonday10().toLocaleDateString('en-IN', { weekday: 'long', day: '2-digit', month: 'short' })}, 10 AM</b> (DSA ${inr(leadRates(l).dsa)} + Employee ${inr(leadRates(l).emp)}).</div>`
      : d.dupIds.has(l.LeadID) || l.IncentiveStatus ? '<div class="note warn">Not eligible: this User ID has already been incentivised on another lead.</div>'
      : `<div class="note">Incentive becomes due when Status is <b>Connection Done</b>, the <b>User ID</b> is entered and Pending Payment is <b>0</b>.${isEmp() ? '' : ` This DSA's split: ${d.slabs.map((sl) => { const r = dsaRates(d.dsaMap[l.DSACode], sl.key); return `${esc(sl.label.toLowerCase())} (${esc(slabRange(sl.key))}) DSA ${inr(r.dsa)} + Employee ${inr(r.emp)}`; }).join('; ')}; no commission when the ${esc(slabRange('nil'))}. The amount is fixed when the lead is marked Connection Done.`}</div>`;
    const siblings = (d.byMobile[l.Mobile] || []).filter((x) => x.LeadID !== l.LeadID);
    const sibNote = siblings.length ? `<div class="note warn mt"><b>This mobile has ${siblings.length} other request(s):</b>
      <ul style="margin:6px 0 6px 18px;padding:0">${siblings.map((x) => `<li><a href="#" data-sib="${esc(x.LeadID)}">${esc(x.LeadID)}</a> · ${fmtDate(x.CreatedAt)} · ${esc(x.Status)}${x.CustomerUserID ? ' · User ID <b>' + esc(x.CustomerUserID) + '</b>' : ''} · ${esc(x.Address).slice(0, 40)}</li>`).join('')}</ul>
      Call the customer. If this is an <b>additional connection</b>, process it normally; it gets its own User ID and earns its own incentive. If it is the <b>same request again</b>, close it with Status <b>Cancelled by Customer</b>.</div>` : '';

    const body = `<form id="leadF">
      ${incNote}${sibNote}
      <div class="section-t" style="margin-top:16px">Customer</div>
      <div class="grid g2">
        ${inp('CustomerName', 'Name', 'text', { req: 1 })}${inp('Mobile', 'Mobile', 'tel', { req: 1, attrs: 'inputmode="numeric" maxlength="10"' })}
        ${inp('AltMobile', 'Alternate mobile', 'tel')}${inp('Email', 'Email', 'email')}
        <label class="f span2"><span>Address</span><textarea class="in" name="Address"${disf('Address')}>${esc(l.Address)}</textarea></label>
        ${inp('Area', 'Area / locality')}${inp('City', 'City')}${inp('Pincode', 'Pincode', 'text', { attrs: 'inputmode="numeric" maxlength="6"' })}
        <label class="f"><span>Connection type</span><select class="in" name="ConnectionType"${dis}>${['', 'Home', 'Business'].map((v) => opt(v, l.ConnectionType, v || '—')).join('')}</select></label>
      </div>
      ${l.PreferredTime || l.CustomerNote ? `<dl class="kv mt">${l.PreferredTime ? `<dt>Preferred call time</dt><dd>${esc(l.PreferredTime)}</dd>` : ''}${l.CustomerNote ? `<dt>Customer note</dt><dd>${esc(l.CustomerNote)}</dd>` : ''}</dl>` : ''}
      <div class="section-t">Source</div>
      <dl class="kv"><dt>DSA</dt><dd>${isAdmin() && l.IncentiveStatus !== 'Sent'
        ? `<select class="in" name="DSACode">${d.dsas.map((x) => opt(x.DSACode, l.DSACode, `${x.ShopName} (${x.DSACode}) – ${empName(x.EmployeeID, x.EmployeeName)}`)).join('')}</select>`
        : `${esc(l.DSAShop)} · ${esc(l.DSAName)} <span class="muted">(${esc(l.DSACode)})</span>`}</dd>
        <dt>Employee</dt><dd>${esc(empName(l.EmployeeID, l.EmployeeName))} <span class="muted">(${esc(l.EmployeeID)})</span></dd>
        <dt>Received</dt><dd>${fmtDate(l.CreatedAt, true)} via ${esc(l.Source === 'QR' ? 'QR scan' : l.Source === 'New Connections' ? 'New Connections sheet' : 'manual entry')}</dd>
        ${nc ? `<dt>New Connections</dt><dd><span class="mono small">${esc(l.NCLeadID)}</span> · ${l.NCSync === 'Pending' ? '<span class="pill amber">Waiting to be added</span>' : '<span class="pill green">Linked</span>'}</dd>` : ''}
        ${l.UpdatedAt ? `<dt>Last updated</dt><dd>${fmtDate(l.UpdatedAt, true)} by ${esc(l.UpdatedBy)}</dd>` : ''}</dl>
      <div class="section-t">Back-office update</div>${ncNote}
      <div class="grid g2">
        <label class="f"><span>Status</span><select class="in" name="Status"${disf('Status')}>${opt('', l.Status, '— Select status —')}${d.lists.leadStatuses.map((s) => opt(s, l.Status)).join('')}</select></label>
        <label class="f"><span>User ID <span class="muted" style="font-weight:400">(after installation)</span></span><input class="in mono" name="CustomerUserID" value="${esc(l.CustomerUserID)}" autocomplete="off" style="text-transform:uppercase"${disf('CustomerUserID')}><span class="muted small" style="font-weight:400">Required for Connection Done. One User ID per connection; it is never paid twice.</span></label>
        <label class="f"><span>Plan name</span><input class="in" name="PlanName" list="planList" value="${esc(l.PlanName)}"${disf('PlanName')}><datalist id="planList">${plans.map((p) => `<option value="${esc(p)}">`).join('')}</datalist></label>
        ${inp('PlanAmount', 'Plan amount (₹)', 'number', { attrs: 'min="0" step="1"' })}
        ${nc ? `<label class="f"><span>Total amount (₹) <span class="muted" style="font-weight:400">(plan + devices)</span></span><input class="in" value="${esc(l.TotalAmount)}" disabled></label>` : ''}
        ${inp('TotalPaid', nc ? 'Total paid (₹) <span class="muted" style="font-weight:400">(Payment Received)</span>' : 'Total paid (₹)', 'number', { attrs: 'min="0" step="1"' })}
        <label class="f"><span>Payment mode</span><select class="in" name="PaymentMode"${disf('PaymentMode')}><option value="">—</option>${modes.concat(l.PaymentMode && !modes.includes(l.PaymentMode) ? [l.PaymentMode] : []).map((m) => opt(m, l.PaymentMode)).join('')}</select></label>
        <label class="f"><span>Pending payment (₹)</span><input class="in" name="PendingPayment" type="number" min="0" step="1" value="${esc(l.PendingPayment)}"${disf('PendingPayment')}>${nc ? '' : '<span class="muted small" style="font-weight:400">Fills in as Amount − Paid; edit if needed.</span>'}</label>
        ${inp('ConnectionDate', 'Connection date', 'date')}
        <label class="f span2"><span>Remarks</span><textarea class="in" name="Remarks"${dis}>${esc(l.Remarks)}</textarea></label>
      </div></form>`;
    const ov = openOverlay(`<div class="drawer"><div class="dlg-h"><div><h3>${esc(l.CustomerName)}</h3><div class="muted small mono">${esc(l.LeadID)}</div></div><div style="margin-left:8px">${statusPill(l.Status)}</div><button class="btn ghost sm x" data-close>✕</button></div>
      <div class="dlg-b">${body}</div>${canEdit && !locked ? '<div class="dlg-f"><button class="btn" data-close>Cancel</button><button class="btn primary" id="saveLead">Save lead</button></div>' : ''}</div>`);
    const f = $('#leadF', ov.el);
    const track = { id: l.LeadID, ov, key: JSON.stringify(l), dirty: false };
    S.openLead = track;
    f.addEventListener('input', () => { track.dirty = true; });
    f.addEventListener('change', () => { track.dirty = true; });
    ov.onClose = () => { if (S.openLead === track) S.openLead = null; };
    const amt = $('[name=PlanAmount]', f), paid = $('[name=TotalPaid]', f), pend = $('[name=PendingPayment]', f);
    let pendTouched = !isBlank(l.PendingPayment);
    if (pend) pend.addEventListener('input', () => { pendTouched = true; });
    const autoPend = () => { if (!pendTouched && amt.value !== '' && paid.value !== '') pend.value = Math.max(0, Number(amt.value) - Number(paid.value)); };
    if (amt) { amt.addEventListener('input', autoPend); paid.addEventListener('input', autoPend); }
    const st = $('[name=Status]', f);
    if (st) st.addEventListener('change', () => { const cd = $('[name=ConnectionDate]', f); if (st.value === 'Connection Done' && !cd.value) cd.value = ymd(new Date()); });
    const save = $('#saveLead', ov.el);
    $$('[data-sib]', ov.el).forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); ov.close(); openLead(a.dataset.sib); }));
    if (save) save.onclick = () => {
      const v = formData(f); v.LeadID = l.LeadID;
      const prev = Object.assign({}, l);
      const n = applyLeadEdit(l, v);
      if (typeof n === 'string') return toast(n, 'err');
      // Instant: update the screen now, save in the background.
      const dx = d.dsaMap[n.DSACode]; const prevDsaStatus = dx && dx.Status;
      if (n.Status === 'Connection Done' && dx && (dx.Status === 'Identified' || dx.Status === 'Onboarding')) dx.Status = 'Active';
      setRecord('leads', 'LeadID', n);
      ov.close(); rerender();
      toast(S.data.eligibleIds.has(n.LeadID) ? 'Saved. Eligible for Monday\'s incentive email.' : 'Lead saved.', 'ok');
      enqueue({
        label: l.LeadID, action: 'updateLead', payload: v,
        ok: (r) => { setRecord('leads', 'LeadID', r); },
        fail: () => { setRecord('leads', 'LeadID', prev); if (dx) dx.Status = prevDsaStatus; derive(); rerenderSafe(); },
      });
    };
  }

  function addLead() {
    const d = S.data;
    const m = dialog('Add lead manually', `<form id="alF" class="grid">
      <div class="note">Use this for customers who called or walked in. The lead is tagged to the DSA you choose, the same as a QR scan.</div>
      <label class="f req"><span>DSA</span><select class="in" name="DSACode" required><option value="">Select DSA…</option>${d.dsas.filter((x) => x.Status !== 'Inactive').sort((a, b) => a.ShopName.localeCompare(b.ShopName)).map((x) => opt(x.DSACode, '', `${x.ShopName} (${x.DSACode})`)).join('')}</select></label>
      <label class="f req"><span>Customer name</span><input class="in" name="CustomerName" required></label>
      <label class="f req"><span>Mobile</span><input class="in" name="Mobile" inputmode="numeric" maxlength="10" required></label>
      <label class="f"><span>Address</span><textarea class="in" name="Address"></textarea></label>
      <div class="grid g2"><label class="f"><span>Area</span><input class="in" name="Area"></label><label class="f"><span>Pincode</span><input class="in" name="Pincode" inputmode="numeric" maxlength="6"></label></div>
      <label class="f"><span>Remarks</span><input class="in" name="Remarks"></label></form>`,
      '<button class="btn" data-close>Cancel</button><button class="btn primary" id="alSave">Add lead</button>');
    const mob = $('[name=Mobile]', m.el);
    mob.insertAdjacentHTML('afterend', '<span class="muted small" id="alHint" style="font-weight:400"></span>');
    mob.addEventListener('input', () => {
      const ex = d.byMobile[mob.value.replace(/\D/g, '')] || [];
      $('#alHint', m.el).innerHTML = ex.length ? `<span style="color:var(--amber)">This mobile already has ${ex.length} request(s): ${ex.map((x) => esc(x.LeadID) + ' (' + esc(x.Status) + ')').join(', ')}. Add only if it is an additional connection.</span>` : '';
    });
    $('#alSave', m.el).onclick = (e) => busy(e.currentTarget, async () => {
      try {
        const r = await api('createLead', formData($('#alF', m.el)));
        setRecord('leads', 'LeadID', r); m.close(); rerender(); toast('Lead ' + r.LeadID + ' added.', 'ok');
      } catch (err) { toast(err.message, 'err'); }
    });
  }

  /* ================================================================ DSAs */
  function filteredDsas() {
    const f = S.f.dsas; const q = f.q.toLowerCase();
    return S.data.dsas.filter((x) => {
      if (f.status && x.Status !== f.status) return false;
      if (f.emp && x.EmployeeID !== f.emp) return false;
      if (q && ![x.DSACode, x.Name, x.ShopName, x.Mobile, x.Area, x.City, x.Pincode].join(' ').toLowerCase().includes(q)) return false;
      return true;
    }).sort((a, b) => String(b.CreatedAt).localeCompare(String(a.CreatedAt)));
  }

  VIEWS.dsas = function () {
    const d = S.data; const f = S.f.dsas;
    const canAdd = isAdmin() || isEmp();
    setHead(isEmp() ? 'My DSAs' : 'DSAs', `${d.dsas.length} total · ${d.dsas.filter((x) => x.Status === 'Active').length} active`,
      `<button class="btn" id="expD">⇩ Export CSV</button>${canAdd ? '<button class="btn primary" id="addDsa">+ Add DSA</button>' : ''}`);
    $('#view').innerHTML = `<div class="toolbar">
      <input class="in search" id="dq" placeholder="Search shop, name, mobile, area, code…" value="${esc(f.q)}">
      <select class="in" id="dstatus"><option value="">All statuses</option>${d.lists.dsaStatuses.map((s) => opt(s, f.status)).join('')}</select>
      ${isEmp() ? '' : `<select class="in" id="demp"><option value="">All employees</option>${d.employees.map((e) => opt(e.UserID, f.emp, e.Name)).join('')}</select>`}
      </div><div id="dsaTbl"></div>`;
    $('#dq').addEventListener('input', (e) => { f.q = e.target.value; drawDsas(); });
    $('#dstatus').addEventListener('change', (e) => { f.status = e.target.value; drawDsas(); });
    if ($('#demp')) $('#demp').addEventListener('change', (e) => { f.emp = e.target.value; drawDsas(); });
    if ($('#addDsa')) $('#addDsa').onclick = () => openDsa(null);
    $('#expD').onclick = () => {
      const head = ['DSACode', 'Name', 'ShopName', 'Mobile', 'AltMobile', 'Email', 'Address', 'Area', 'City', 'Pincode', 'Latitude', 'Longitude']
        .concat(isBO() ? [] : ['PAN', 'BankName', 'AccountHolder', 'AccountNumber', 'IFSC', 'UPI'])
        .concat(['EmployeeID', 'EmployeeName', 'Status', 'DSAShare', 'EmpShare', 'DSAShareMid', 'EmpShareMid', 'IdentifiedOn', 'OnboardedOn', 'Leads', 'Connections', 'QRLink']);
      downloadCSV(`dsas-${ymd(new Date())}.csv`, head, filteredDsas().map((x) => head.map((h) => h === 'Leads' ? (d.dsaStats[x.DSACode] || {}).leads || 0 : h === 'Connections' ? (d.dsaStats[x.DSACode] || {}).done || 0 : h === 'QRLink' ? qrUrl(x) : h === 'DSAShare' ? dsaRates(x).dsa : h === 'EmpShare' ? dsaRates(x).emp : h === 'DSAShareMid' ? dsaRates(x, 'mid').dsa : h === 'EmpShareMid' ? dsaRates(x, 'mid').emp : h === 'EmployeeName' ? empName(x.EmployeeID, x.EmployeeName) : x[h])));
    };
    drawDsas();
  };

  function drawDsas() {
    const d = S.data; const rows = filteredDsas(); const box = $('#dsaTbl'); if (!box) return;
    box.innerHTML = `<div class="muted small" style="margin-bottom:6px">${rows.length} DSA(s)</div><div class="tbl-wrap"><table class="t"><thead><tr>
      <th>DSA</th><th>Mobile</th><th>Area</th>${isEmp() ? '' : '<th>Employee</th>'}<th>Status</th><th class="num" title="DSA / Employee share: higher slab · lower slab">Split ₹${S.data.slab.high.total} · ₹${S.data.slab.mid.total}</th><th class="num">Leads</th><th class="num">Connections</th><th class="num">Photos</th><th>Last lead</th></tr></thead>
      <tbody>${rows.length ? rows.map((x) => { const s = d.dsaStats[x.DSACode] || {}; return `<tr class="click" data-dsa="${esc(x.DSACode)}">
        <td><b>${esc(x.ShopName)}</b><div class="muted small">${esc(x.DSACode)} · ${esc(x.Name)}</div></td><td class="nowrap">${esc(x.Mobile)}</td>
        <td>${esc(x.Area)}<div class="muted small">${esc([x.City, x.Pincode].filter(Boolean).join(' '))}</div></td>
        ${isEmp() ? '' : `<td>${esc(empName(x.EmployeeID, x.EmployeeName))}</td>`}<td>${dsaPill(x.Status)}</td>
        <td class="num nowrap">${splitText(x)}${dsaRates(x).custom ? '' : ' <span class="muted small">default</span>'}</td>
        <td class="num">${s.leads || 0}</td><td class="num">${s.done || 0}</td><td class="num">${x.PhotoCount || 0}</td><td class="nowrap">${s.last ? fmtDate(s.last) : '<span class="muted">—</span>'}</td></tr>`; }).join('')
        : `<tr><td colspan="10" class="empty">No DSAs yet.${isAdmin() || isEmp() ? ' Click “+ Add DSA” to register one and print the QR poster.' : ''}</td></tr>`}</tbody></table></div>`;
    $$('[data-dsa]', box).forEach((r) => r.addEventListener('click', () => openDsa(r.dataset.dsa)));
  }

  function qrUrl(x) {
    const base = S.data.settings.leadFormBase;
    return base + (base.includes('?') ? '&' : '?') + 'r=' + encodeURIComponent(x.RefToken);
  }

  function openDsa(code, tab) {
    const d = S.data;
    const x = code ? d.dsaMap[code] : null;
    const canEdit = !x ? (isAdmin() || isEmp()) : (isAdmin() || (isEmp() && x.EmployeeID === d.me.UserID));
    const tabs = x ? [['details', 'Details'], ['qr', 'QR code'], ['photos', `Photos (${x.PhotoCount || 0})`], ['leads', `Leads (${(d.dsaStats[code] || {}).leads || 0})`]] : [['details', 'Details']];
    tab = tab || 'details';
    const ov = openOverlay(`<div class="drawer"><div class="dlg-h"><div><h3>${x ? esc(x.ShopName) : 'Add new DSA'}</h3>${x ? `<div class="muted small">${esc(x.DSACode)} · ${esc(x.Name)} · ${dsaPill(x.Status)}</div>` : '<div class="muted small">A unique QR code is created when you save</div>'}</div><button class="btn ghost sm x" data-close>✕</button></div>
      <div class="tabs">${tabs.map(([k, v]) => `<button data-tab="${k}" class="${k === tab ? 'on' : ''}">${v}</button>`).join('')}</div>
      <div class="dlg-b" id="dsaBody"></div><div class="dlg-f hidden" id="dsaFoot"></div></div>`);
    const body = $('#dsaBody', ov.el); const foot = $('#dsaFoot', ov.el);
    const show = (t) => {
      $$('[data-tab]', ov.el).forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
      foot.classList.add('hidden'); foot.innerHTML = '';
      ({ details: dsaDetails, qr: dsaQr, photos: dsaPhotos, leads: dsaLeads })[t](x, body, foot, canEdit, ov);
    };
    $$('[data-tab]', ov.el).forEach((b) => b.addEventListener('click', () => show(b.dataset.tab)));
    show(tab);
  }

  function dsaDetails(x, body, foot, canEdit, ov) {
    const d = S.data; const v = x || {};
    const dis = canEdit ? '' : ' disabled';
    const inp = (name, label, o) => `<label class="f${o && o.req ? ' req' : ''}${o && o.span ? ' span2' : ''}"><span>${label}</span><input class="in" name="${name}" type="${(o && o.type) || 'text'}" value="${esc(v[name])}"${dis}${o && o.attrs ? ' ' + o.attrs : ''}></label>`;
    const showBank = !isBO();
    body.innerHTML = `<form id="dsaF">
      <div class="section-t">DSA & establishment</div>
      <div class="grid g2">
        ${inp('ShopName', 'Shop / establishment name', { req: 1 })}${inp('Name', 'DSA (owner) name', { req: 1 })}
        ${inp('Mobile', 'Mobile', { req: 1, type: 'tel', attrs: 'inputmode="numeric" maxlength="10"' })}${inp('AltMobile', 'Alternate mobile', { type: 'tel', attrs: 'inputmode="numeric" maxlength="10"' })}
        ${inp('Email', 'Email', { type: 'email' })}
        <label class="f"><span>Status</span><select class="in" name="Status"${dis}>${d.lists.dsaStatuses.map((s) => opt(s, v.Status || 'Identified')).join('')}</select></label>
      </div>
      <div class="section-t">Commission per activated subscriber</div>
      ${d.slabs.map((sl) => {
        const r = dsaRates(x, sl.key);
        const head = `<div class="small" style="margin:4px 0 6px"><b>${esc(sl.label)} · ₹${sl.total} total</b> <span class="muted">(${esc(slabRange(sl.key))})</span></div>`;
        if (isAdmin()) return `${head}<div class="grid g2">
          <label class="f req"><span>DSA share (₹)</span><input class="in" name="${sl.share}" type="number" min="0" max="${sl.total}" step="1" value="${esc(r.dsa)}" inputmode="numeric" data-total="${sl.total}" data-emp="emp_${sl.key}"></label>
          <label class="f"><span>Employee share (₹)</span><input class="in" id="emp_${sl.key}" value="${esc(sl.total - r.dsa)}" disabled></label></div>`;
        return `${head}<dl class="kv"><dt>DSA gets</dt><dd><b>${inr(r.dsa)}</b></dd><dt>Employee gets</dt><dd><b>${inr(r.emp)}</b></dd></dl>`;
      }).join('')}
      <div class="muted small" style="margin-top:6px">No commission when the ${esc(slabRange('nil'))}. ${isAdmin()
        ? (x ? 'The employee share is the slab total minus the DSA share. A change applies to connections marked Connection Done from now on; connections already done keep their rate.' : 'The employee share is the slab total minus the DSA share.')
        : (x ? 'Only an Admin can change the commission.' : 'New DSAs start at the default split. An Admin can change it later.')}</div>
      <div class="section-t">Location</div>
      <div class="grid g2">
        <label class="f span2"><span>Address</span><textarea class="in" name="Address"${dis}>${esc(v.Address)}</textarea></label>
        ${inp('Area', 'Area / locality')}${inp('City', 'City')}${inp('Pincode', 'Pincode', { attrs: 'inputmode="numeric" maxlength="6"' })}
        <div class="f"><span class="small" style="font-weight:600;color:var(--muted)">GPS location</span>
          <div style="display:flex;gap:6px"><input class="in" name="Latitude" placeholder="Lat" value="${esc(v.Latitude)}"${dis}><input class="in" name="Longitude" placeholder="Long" value="${esc(v.Longitude)}"${dis}></div>
          <div style="display:flex;gap:10px;margin-top:2px">${canEdit ? '<a href="#" id="gps" class="small">📍 Use my current location</a>' : ''}${v.Latitude ? `<a class="small" target="_blank" rel="noopener" href="https://www.google.com/maps?q=${encodeURIComponent(v.Latitude + ',' + v.Longitude)}">Open in Maps ↗</a>` : ''}</div></div>
      </div>
      ${showBank ? `<div class="section-t">KYC & bank details (for incentive payout)</div>
      <div class="grid g2">
        ${inp('PAN', 'PAN', { attrs: 'maxlength="10" style="text-transform:uppercase"' })}${inp('UPI', 'UPI ID')}
        ${inp('AccountHolder', 'Account holder name')}${inp('BankName', 'Bank name')}
        ${inp('AccountNumber', 'Account number', { attrs: 'inputmode="numeric"' })}${inp('IFSC', 'IFSC', { attrs: 'maxlength="11" style="text-transform:uppercase"' })}
      </div>` : ''}
      <div class="section-t">Mapping & dates</div>
      <div class="grid g2">
        <label class="f req"><span>Mapped employee</span>${isAdmin()
          ? `<select class="in" name="EmployeeID"><option value="">Select employee…</option>${d.employees.filter((e) => e.Active || e.UserID === v.EmployeeID).map((e) => opt(e.UserID, v.EmployeeID, `${e.Name} (${e.UserID})`)).join('')}</select>`
          : `<input class="in" value="${esc(x ? empName(v.EmployeeID, v.EmployeeName) : d.me.Name)}" disabled>`}</label>
        ${inp('IdentifiedOn', 'Identified on', { type: 'date' })}${inp('OnboardedOn', 'Onboarded on', { type: 'date' })}
        <label class="f span2"><span>Notes</span><textarea class="in" name="Notes"${dis}>${esc(v.Notes)}</textarea></label>
      </div>
      ${x ? `<div class="muted small mt">Created ${fmtDate(x.CreatedAt, true)} by ${esc(x.CreatedBy)}${x.UpdatedAt ? ` · updated ${fmtDate(x.UpdatedAt, true)} by ${esc(x.UpdatedBy)}` : ''}</div>` : ''}
    </form>`;
    if (!canEdit) return;
    const f = $('#dsaF', body);
    $$('[data-emp]', f).forEach((inp) => inp.addEventListener('input', () => {
      const v = Number(inp.value), t = Number(inp.dataset.total);
      $('#' + inp.dataset.emp, f).value = inp.value === '' || !Number.isInteger(v) || v < 0 || v > t ? '—' : t - v;
    }));
    const gps = $('#gps', body);
    if (gps) gps.onclick = (e) => {
      e.preventDefault();
      if (!navigator.geolocation) return toast('Location is not available on this device.', 'err');
      gps.textContent = 'Getting location…';
      navigator.geolocation.getCurrentPosition((p) => {
        $('[name=Latitude]', f).value = p.coords.latitude.toFixed(6); $('[name=Longitude]', f).value = p.coords.longitude.toFixed(6);
        gps.textContent = '📍 Location captured (±' + Math.round(p.coords.accuracy) + ' m)';
      }, (err) => { gps.textContent = '📍 Use my current location'; toast('Could not get location: ' + err.message, 'err'); }, { enableHighAccuracy: true, timeout: 15000 });
    };
    foot.classList.remove('hidden');
    foot.innerHTML = `<button class="btn" data-close>Cancel</button><button class="btn primary" id="saveDsa">${x ? 'Save changes' : 'Create DSA & QR'}</button>`;
    $('[data-close]', foot).onclick = ov.close;
    $('#saveDsa', foot).onclick = (e) => busy(e.currentTarget, async () => {
      const val = formData(f);
      if (x) val.DSACode = x.DSACode;
      const err = dsaCheck(val, x);
      if (err) return toast(err, 'err');
      if (x) {
        // Existing DSA: instant save, synced in the background.
        const prev = Object.assign({}, x);
        const n = Object.assign({}, x, val);
        ['PAN', 'IFSC'].forEach((k) => { if (n[k]) n[k] = n[k].toUpperCase(); });
        if (isAdmin() && val.EmployeeID) { n.EmployeeID = val.EmployeeID; n.EmployeeName = empName(val.EmployeeID); }
        if (isAdmin()) S.data.slabs.forEach((sl) => { n[sl.share] = Number(val[sl.share]); n[sl.emp] = sl.total - n[sl.share]; });
        if ((n.Status === 'Onboarding' || n.Status === 'Active') && !n.OnboardedOn) n.OnboardedOn = ymd(new Date());
        n.UpdatedBy = S.data.me.Name;
        setRecord('dsas', 'DSACode', n);
        ov.close(); rerender(); toast('DSA saved.', 'ok');
        enqueue({ label: x.DSACode, action: 'saveDsa', payload: val,
          ok: (r) => { r.PhotoCount = n.PhotoCount; setRecord('dsas', 'DSACode', r); },
          fail: () => { setRecord('dsas', 'DSACode', prev); rerenderSafe(); } });
        return;
      }
      try {
        const r = await api('saveDsa', val);
        r.PhotoCount = x ? x.PhotoCount : 0;
        setRecord('dsas', 'DSACode', r);
        ov.close(); rerender();
        if (!x) { toast('DSA ' + r.DSACode + ' created. Print the QR poster now.', 'ok'); openDsa(r.DSACode, 'qr'); }
        else toast('DSA saved.', 'ok');
      } catch (err) { toast(err.message, 'err'); }
    });
  }

  function dsaCheck(v, x) {
    if (!v.ShopName) return 'Shop / establishment name is required.';
    if (!v.Name) return 'DSA name is required.';
    if (!/^[6-9]\d{9}$/.test(v.Mobile || '')) return 'Enter a valid 10-digit mobile number for the DSA.';
    if (v.Pincode && !/^\d{6}$/.test(v.Pincode)) return 'Pincode must be 6 digits.';
    if (v.IFSC && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(v.IFSC.toUpperCase())) return 'IFSC code looks wrong (e.g. SBIN0001234).';
    if (v.PAN && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(v.PAN.toUpperCase())) return 'PAN looks wrong (e.g. ABCDE1234F).';
    if (isAdmin() && !v.EmployeeID) return 'Select the employee this DSA is mapped to.';
    if (isAdmin()) {
      for (const sl of S.data.slabs) {
        const n = Number(v[sl.share]);
        if (v[sl.share] === '' || v[sl.share] === undefined || !Number.isInteger(n) || n < 0 || n > sl.total) return `${sl.label}: DSA share must be a whole number of rupees between 0 and ${sl.total}.`;
      }
    }
    const dup = S.data.dsas.find((d) => d.Mobile === v.Mobile && (!x || d.DSACode !== x.DSACode));
    if (dup) return `A DSA with this mobile already exists: ${dup.DSACode} (${dup.ShopName}).`;
    return null;
  }

  /* --- QR poster ---------------------------------------------------- */
  function drawPoster(canvas, x) {
    const s = S.data.settings;
    const W = 1200, H = 1700;
    canvas.width = W; canvas.height = H;
    const c = canvas.getContext('2d');
    const font = (w, px) => `${w} ${px}px Inter, "Segoe UI", Roboto, Arial, sans-serif`;
    const fit = (text, weight, px, maxW) => { c.font = font(weight, px); while (c.measureText(text).width > maxW && px > 18) { px -= 2; c.font = font(weight, px); } };
    c.fillStyle = '#fff'; c.fillRect(0, 0, W, H);
    c.fillStyle = '#0f2a47'; c.fillRect(0, 0, W, 260);
    c.textAlign = 'center'; c.fillStyle = '#fff';
    fit(s.COMPANY_NAME || '', '800', 78, W - 120); c.fillText(s.COMPANY_NAME || '', W / 2, 135);
    c.font = font('500', 38); c.fillStyle = '#b9cde6'; c.fillText('High-speed Broadband · New Connection', W / 2, 205);
    c.fillStyle = '#0f2a47'; c.font = font('800', 60); c.fillText('Scan to get a new connection', W / 2, 360);
    c.fillStyle = '#5b6675'; c.font = font('500', 34); c.fillText('Fill your details – our team will call you', W / 2, 415);

    const qr = qrcode(0, 'M'); qr.addData(qrUrl(x)); qr.make();
    const n = qr.getModuleCount(); const size = 760; const cell = Math.floor(size / (n + 8)); const q = cell * (n + 8);
    const ox = Math.round((W - q) / 2), oy = 460;
    c.fillStyle = '#fff'; c.fillRect(ox, oy, q, q);
    c.strokeStyle = '#d6dde7'; c.lineWidth = 4; c.strokeRect(ox - 2, oy - 2, q + 4, q + 4);
    c.fillStyle = '#000';
    for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (qr.isDark(r, k)) c.fillRect(ox + (k + 4) * cell, oy + (r + 4) * cell, cell, cell);

    let y = oy + q + 90;
    c.fillStyle = '#5b6675'; c.font = font('600', 32); c.fillText('AUTHORISED PARTNER', W / 2, y);
    y += 74; c.fillStyle = '#1d2733'; fit(x.ShopName, '800', 62, W - 120); c.fillText(x.ShopName, W / 2, y);
    y += 56; c.fillStyle = '#5b6675'; const sub = [x.Area, x.City].filter(Boolean).join(', '); fit(sub, '500', 36, W - 120); c.fillText(sub, W / 2, y);
    c.fillStyle = '#0f2a47'; c.fillRect(0, H - 130, W, 130);
    c.fillStyle = '#fff'; c.font = font('700', 40);
    c.fillText(s.HELPLINE ? 'Helpline: ' + s.HELPLINE : 'Point your phone camera at the code', W / 2, H - 58);
    c.textAlign = 'right'; c.fillStyle = '#9aa6b5'; c.font = font('500', 24); c.fillText(x.DSACode, W - 40, H - 150);
  }

  function dsaQr(x, body, foot) {
    const url = qrUrl(x);
    const usingDefault = !S.data.settings.LEAD_FORM_URL;
    body.innerHTML = `<div class="qr-wrap"><canvas id="poster" aria-label="QR poster"></canvas><div>
      <p style="margin-top:0">Print this poster and put it up at <b>${esc(x.ShopName)}</b>. Every customer who scans it and submits the form is tagged to <b>${esc(x.DSACode)}</b> and employee <b>${esc(empName(x.EmployeeID, x.EmployeeName))}</b>.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin:14px 0">
        <button class="btn primary" id="dlPng">⇩ Download poster</button><button class="btn" id="dlQr">⇩ QR only</button><button class="btn" id="prt">🖨 Print</button>
      </div>
      <label class="f">Form link in this QR<div style="display:flex;gap:6px"><input class="in mono" value="${esc(url)}" readonly id="qrLink"><button class="btn sm" id="cp">Copy</button></div></label>
      <div style="margin-top:8px;display:flex;gap:12px"><a href="${esc(url)}" target="_blank" rel="noopener" class="small">Open the form ↗</a>
        <a class="small" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent('Apply for a new broadband connection: ' + url)}">Share on WhatsApp ↗</a></div>
      ${usingDefault && isAdmin() ? '<div class="note warn mt small">This QR uses the current site address. Once your GitHub Pages URL is final, set it under Settings → LEAD_FORM_URL <b>before</b> printing posters.</div>' : ''}
      ${isAdmin() ? `<div class="section-t" style="margin-top:22px">Lost or misused poster?</div><button class="btn danger sm" id="regen">Regenerate QR</button><div class="muted small" style="margin-top:6px">Creates a new code. The old poster stops working.</div>` : ''}
    </div></div>`;
    const cv = $('#poster', body); drawPoster(cv, x);
    const fname = `${x.DSACode}-${x.ShopName.replace(/[^a-z0-9]+/gi, '-')}`;
    $('#dlPng', body).onclick = () => { const a = document.createElement('a'); a.href = cv.toDataURL('image/png'); a.download = fname + '-poster.png'; a.click(); };
    $('#dlQr', body).onclick = () => {
      const qr = qrcode(0, 'M'); qr.addData(url); qr.make();
      const a = document.createElement('a'); a.href = qr.createDataURL(16, 4); a.download = fname + '-qr.gif'; a.click();
    };
    $('#prt', body).onclick = () => {
      const w = window.open('', '_blank'); if (!w) return toast('Allow pop-ups to print.', 'err');
      w.document.write(`<title>${esc(fname)}</title><style>@page{size:A5;margin:0}body{margin:0}img{width:100%;display:block}</style><img src="${cv.toDataURL('image/png')}" onload="setTimeout(()=>print(),200)">`);
      w.document.close();
    };
    $('#cp', body).onclick = () => { navigator.clipboard.writeText(url).then(() => toast('Link copied.', 'ok')); };
    const rg = $('#regen', body);
    if (rg) rg.onclick = async () => {
      if (!(await confirmBox('Regenerate QR?', `The current poster at <b>${esc(x.ShopName)}</b> will stop working. You will need to print and put up a new one.`, 'Regenerate', true))) return;
      busy(rg, async () => {
        try { const r = await api('regenerateQr', { DSACode: x.DSACode }); x.RefToken = r.RefToken; setRecord('dsas', 'DSACode', x); dsaQr(S.data.dsaMap[x.DSACode], body, foot); toast('New QR created.', 'ok'); }
        catch (e) { toast(e.message, 'err'); }
      });
    };
  }

  /* --- photos ------------------------------------------------------- */
  function shrink(dataUrlOrFile, max, q) {
    return new Promise((resolve, reject) => {
      const isFile = typeof dataUrlOrFile !== 'string';
      const url = isFile ? URL.createObjectURL(dataUrlOrFile) : dataUrlOrFile; const img = new Image();
      img.onload = () => {
        const sc = Math.min(1, max / Math.max(img.width, img.height));
        const cv = document.createElement('canvas'); cv.width = Math.round(img.width * sc); cv.height = Math.round(img.height * sc);
        const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height); cx.drawImage(img, 0, 0, cv.width, cv.height);
        if (isFile) URL.revokeObjectURL(url);
        resolve(cv.toDataURL('image/jpeg', q));
      };
      img.onerror = () => { if (isFile) URL.revokeObjectURL(url); reject(new Error('That file is not an image.')); };
      img.src = url;
    });
  }

  async function thumbFor(id) {
    if (S.photoCache['t:' + id]) return S.photoCache['t:' + id];
    const t = await DB.get('thumb:' + id);
    if (t) S.photoCache['t:' + id] = t;
    return t;
  }

  function dsaPhotos(x, body) {
    const d = S.data;
    const pending = [];   // uploads in progress, shown immediately
    body.innerHTML = `<div class="drop"><div class="grid g3">
        <label class="f"><span>Photo type</span><select class="in" id="phType">${d.lists.photoTypes.map((t) => opt(t, 'Shop Front')).join('')}</select></label>
        <label class="f span2"><span>Caption (optional)</span><input class="in" id="phCap" placeholder="e.g. Cheque no. 004512, HDFC"></label></div>
        <div style="display:flex;gap:8px;align-items:center;margin-top:12px;flex-wrap:wrap">
          <input type="file" id="phFile" accept="image/*" multiple class="hidden">
          <button class="btn primary" id="phPick">📷 Take / choose photos</button><span class="muted small">Photos are resized and stored privately in Google Drive.</span></div></div>
      <div class="section-t mt">Uploaded</div><div id="phGrid"></div>`;
    const grid = $('#phGrid', body);

    function setCount(n) { x.PhotoCount = n; const b = document.querySelector('[data-tab="photos"]'); if (b) b.textContent = `Photos (${n})`; }

    async function draw(list) {
      if (!document.body.contains(grid)) return;
      const all = pending.concat((list || []).slice().reverse());
      if (!all.length) { grid.innerHTML = '<div class="empty">No photos yet. Add the shop front, the location and a cancelled cheque for payouts.</div>'; return; }
      grid.innerHTML = `<div class="photos">${all.map((p) => `<div class="ph"><div class="img" data-ph="${esc(p.PhotoID || '')}" ${p.local ? `style="background-image:url('${p.local}');opacity:.6"` : ''}>${p.local ? '' : '…'}</div>
        <div class="cap"><b>${esc(p.Type)}</b>${p.Caption ? esc(p.Caption) + '<br>' : ''}${p.local ? '<span class="muted"><span class="spinner" style="width:10px;height:10px"></span> Uploading…</span>' : `<span class="muted">${fmtDate(p.UploadedAt)} · ${esc(p.UploadedByName)}</span>`}
        ${!p.local && (isAdmin() || p.UploadedBy === d.me.UserID) ? `<div><a href="#" class="small" data-del="${esc(p.PhotoID)}" style="color:var(--red)">Delete</a></div>` : ''}</div></div>`).join('')}</div>`;
      $$('[data-del]', grid).forEach((a) => a.addEventListener('click', async (e) => {
        e.preventDefault();
        if (!(await confirmBox('Delete photo?', 'The photo will be moved to the Drive trash.', 'Delete', true))) return;
        const id = a.dataset.del;
        S.photoLists[x.DSACode] = (S.photoLists[x.DSACode] || []).filter((p) => p.PhotoID !== id);
        setCount(S.photoLists[x.DSACode].length); draw(S.photoLists[x.DSACode]); saveLocal();
        enqueue({ label: 'delete photo', action: 'deletePhoto', payload: { PhotoID: id }, fail: () => load() });
      }));
      // previews: on-device cache first, then ONE server call for any missing
      const tiles = $$('[data-ph]', grid).filter((el) => el.dataset.ph);
      const missing = [];
      for (const el of tiles) {
        const t = await thumbFor(el.dataset.ph);
        if (t) { el.textContent = ''; el.style.backgroundImage = `url("${t}")`; } else missing.push(el.dataset.ph);
        el.onclick = () => openFull(el.dataset.ph);
      }
      if (missing.length) {
        let got = {};
        try { got = await api('getThumbs', { PhotoIDs: missing }); } catch (e) { /* show placeholders */ }
        for (const id of missing) {
          let t = got[id];
          if (!t) { try { t = await shrink((await api('getPhoto', { PhotoID: id })).dataUrl, 320, 0.7); } catch (e) { t = ''; } } // older photos without a preview
          if (!t) continue;
          S.photoCache['t:' + id] = t; DB.set('thumb:' + id, t);
          const el = grid.querySelector(`[data-ph="${id}"]`); if (el) { el.textContent = ''; el.style.backgroundImage = `url("${t}")`; }
        }
      }
    }

    async function openFull(id) {
      const lb = document.createElement('div'); lb.className = 'lightbox';
      const t = S.photoCache['t:' + id];
      lb.innerHTML = `<img src="${S.photoCache[id] || t || ''}" alt="">`; lb.onclick = () => lb.remove(); document.body.appendChild(lb);
      if (!S.photoCache[id]) {
        try { S.photoCache[id] = (await api('getPhoto', { PhotoID: id })).dataUrl; const im = $('img', lb); if (im) im.src = S.photoCache[id]; } catch (e) { toast(e.message, 'err'); }
      }
    }

    async function load() {
      try {
        const list = await api('listPhotos', { DSACode: x.DSACode });
        S.photoLists[x.DSACode] = list; setCount(list.length); draw(list); drawDsas();
      } catch (e) { if (!S.photoLists[x.DSACode]) grid.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
    }

    $('#phPick', body).onclick = () => $('#phFile', body).click();
    $('#phFile', body).onchange = async (e) => {
      const files = Array.from(e.target.files || []); if (!files.length) return;
      const type = $('#phType', body).value; const cap = $('#phCap', body).value;
      e.target.value = ''; $('#phCap', body).value = '';
      for (const file of files) {
        let full, thumb;
        try { full = await shrink(file, 1600, 0.82); thumb = await shrink(full, 320, 0.7); } catch (err) { toast(err.message, 'err'); continue; }
        const tile = { local: thumb, Type: type, Caption: cap };
        pending.unshift(tile); draw(S.photoLists[x.DSACode]);
        enqueue({ label: 'photo upload', action: 'uploadPhoto', payload: { DSACode: x.DSACode, Type: type, Caption: cap, dataUrl: full, thumb },
          ok: (r) => {
            S.photoCache['t:' + r.PhotoID] = thumb; S.photoCache[r.PhotoID] = full; DB.set('thumb:' + r.PhotoID, thumb);
            pending.splice(pending.indexOf(tile), 1);
            delete r.thumb;
            S.photoLists[x.DSACode] = (S.photoLists[x.DSACode] || []).concat([r]);
            setCount(S.photoLists[x.DSACode].length); draw(S.photoLists[x.DSACode]); drawDsas();
          },
          fail: () => { pending.splice(pending.indexOf(tile), 1); draw(S.photoLists[x.DSACode]); } });
      }
    };

    if (S.photoLists[x.DSACode]) draw(S.photoLists[x.DSACode]); else grid.innerHTML = '<div class="loading"><span class="spinner"></span></div>';
    load();
  }

  function dsaLeads(x, body) {
    const ls = S.data.leads.filter((l) => l.DSACode === x.DSACode).sort((a, b) => String(b.CreatedAt).localeCompare(String(a.CreatedAt)));
    const s = S.data.dsaStats[x.DSACode] || {};
    body.innerHTML = `<div class="kpis"><div class="kpi"><div class="l">Leads</div><div class="v">${s.leads || 0}</div></div><div class="kpi"><div class="l">Connections</div><div class="v">${s.done || 0}</div></div>
      ${isEmp() ? '' : `<div class="kpi"><div class="l">DSA incentive sent</div><div class="v">${inr(s.earned)}</div></div><div class="kpi"><div class="l">Due Monday</div><div class="v">${inr(s.due)}</div></div>`}</div>
      <div class="tbl-wrap"><table class="t"><thead><tr><th>Lead</th><th>Customer</th><th>Status</th><th>Plan</th><th>Incentive</th></tr></thead><tbody>
      ${ls.length ? ls.map((l) => `<tr class="click" data-lead="${esc(l.LeadID)}"><td class="mono">${esc(l.LeadID)}<div class="muted small">${fmtDate(l.CreatedAt)}</div></td><td>${esc(l.CustomerName)}<div class="muted small">${esc(l.Mobile)}</div></td><td>${statusPill(l.Status)}</td><td>${esc(l.PlanName)}</td><td>${incPill(l)}</td></tr>`).join('') : '<tr><td colspan="5" class="empty">No leads from this DSA yet.</td></tr>'}
      </tbody></table></div>`;
    $$('[data-lead]', body).forEach((r) => r.addEventListener('click', () => openLead(r.dataset.lead)));
  }

  /* ========================================================== INCENTIVES */
  function groupSum(leads, key, nameFn, amtFn) {
    const m = {};
    leads.forEach((l) => { const k = l[key]; (m[k] = m[k] || { k, name: nameFn(l), n: 0, amt: 0 }); m[k].n++; m[k].amt += amtFn(l); });
    return Object.values(m).sort((a, b) => b.amt - a.amt);
  }

  VIEWS.incentives = function () {
    const d = S.data;
    const nm = nextMonday10();
    const when = nm.toLocaleDateString('en-IN', { weekday: 'long', day: '2-digit', month: 'short', year: 'numeric' }) + ', 10 AM IST';
    setHead('Incentives', `By plan amount: ${d.slabs.map((sl) => `${inr(sl.total)} for ${slabRange(sl.key)}`).join(', ')}, nothing below. Split per DSA.`, '<button class="btn" id="refresh">↻ Refresh</button>');
    $('#refresh').onclick = (e) => refresh(e.currentTarget);
    const el = d.eligible;

    if (isEmp()) {
      const sent = d.leads.filter((l) => l.IncentiveStatus === 'Sent');
      const earned = sent.reduce((a, l) => a + (Number(l.EmpIncentive) || 0), 0);
      const pend = d.leads.filter((l) => l.Status === 'Connection Done' && Number(l.PendingPayment) > 0);
      $('#view').innerHTML = `<div class="kpis"><div class="kpi accent"><div class="l">Due on ${nm.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}</div><div class="v">${inr(sumRates(el, 'emp'))}</div><div class="s">${el.length} connection(s)</div></div>
        <div class="kpi"><div class="l">Sent to date</div><div class="v">${inr(earned)}</div><div class="s">${sent.length} connection(s)</div></div>
        <div class="kpi"><div class="l">Waiting for customer payment</div><div class="v">${pend.length}</div><div class="s">Connected, payment still pending</div></div></div>
        ${leadMiniTable('Due in the next email', el, (l) => inr(leadRates(l).emp))}
        ${leadMiniTable('Connected – payment pending', pend, (l) => '<span style="color:var(--red)">' + inr(l.PendingPayment) + ' pending</span>')}
        ${leadMiniTable('Incentive sent', sent.sort((a, b) => String(b.IncentiveSentAt).localeCompare(String(a.IncentiveSentAt))), (l) => inr(l.EmpIncentive) + ` <span class="muted small">${esc(l.IncentiveBatchID)}</span>`)}`;
      bindLeadRows();
      return;
    }

    const byDsa = groupSum(el, 'DSACode', (l) => `${l.DSAShop} (${l.DSACode})`, (l) => leadRates(l).dsa);
    const byEmp = groupSum(el, 'EmployeeID', (l) => empName(l.EmployeeID, l.EmployeeName), (l) => leadRates(l).emp);
    let html = `<div class="note">The next incentive email goes to <b>${esc(d.settings.INCENTIVE_EMAIL)}</b> on <b>${esc(when)}</b>. It includes every lead with Status <b>Connection Done</b>, a <b>User ID</b> and Pending Payment <b>0</b> that has not been emailed before. After it is sent, those leads are locked as <b>Sent</b> and never emailed again.</div>
      <div class="kpis mt"><div class="kpi accent"><div class="l">Total due Monday</div><div class="v">${inr(sumRates(el, 'all'))}</div><div class="s">${el.length} connection(s)</div></div>
      <div class="kpi"><div class="l">To DSAs</div><div class="v">${inr(sumRates(el, 'dsa'))}</div><div class="s">${byDsa.length} DSA(s)</div></div>
      <div class="kpi"><div class="l">To employees</div><div class="v">${inr(sumRates(el, 'emp'))}</div><div class="s">${byEmp.length} employee(s)</div></div>
      <div class="kpi"><div class="l">Duplicates skipped</div><div class="v">${d.dups.length}</div><div class="s">User ID already paid</div></div></div>
      <div class="two"><div class="card"><div class="card-h"><h3>Due to DSAs</h3></div><div style="overflow:auto"><table class="t"><thead><tr><th>DSA</th><th class="num">Connections</th><th class="num">Amount</th></tr></thead><tbody>
        ${byDsa.length ? byDsa.map((r) => `<tr><td>${esc(r.name)}</td><td class="num">${r.n}</td><td class="num">${inr(r.amt)}</td></tr>`).join('') : '<tr><td colspan="3" class="empty">Nothing due yet.</td></tr>'}</tbody></table></div></div>
      <div class="card"><div class="card-h"><h3>Due to employees</h3></div><div style="overflow:auto"><table class="t"><thead><tr><th>Employee</th><th class="num">Connections</th><th class="num">Amount</th></tr></thead><tbody>
        ${byEmp.length ? byEmp.map((r) => `<tr><td>${esc(r.name)}</td><td class="num">${r.n}</td><td class="num">${inr(r.amt)}</td></tr>`).join('') : '<tr><td colspan="3" class="empty">Nothing due yet.</td></tr>'}</tbody></table></div></div></div>
      ${leadMiniTable('Leads in the next email', el, (l) => { const r = leadRates(l); return `${inr(r.dsa + r.emp)} <span class="muted small">(${inr(r.dsa)} + ${inr(r.emp)})</span>`; })}
      ${d.dups.length ? leadMiniTable('Skipped: User ID already incentivised', d.dups, () => '<span class="pill red">Duplicate</span>') : ''}`;

    if (isAdmin()) {
      const b = d.batches.slice().sort((a, c) => String(c.CreatedAt).localeCompare(String(a.CreatedAt)));
      html += `<div class="card mt"><div class="card-h"><h3>Emails sent</h3><span class="muted">Each batch is a weekly email; its leads can never appear in another batch.</span></div><div style="overflow:auto"><table class="t"><thead><tr>
        <th>Batch</th><th>Created</th><th class="num">Connections</th><th class="num">DSA</th><th class="num">Employee</th><th class="num">Total</th><th>Email</th><th></th></tr></thead><tbody>
        ${b.length ? b.map((x) => `<tr><td class="mono"><a href="#" data-batch="${esc(x.BatchID)}">${esc(x.BatchID)}</a></td><td>${fmtDate(x.CreatedAt, true)}</td><td class="num">${x.LeadCount}</td><td class="num">${inr(x.DSAIncentiveTotal)}</td><td class="num">${inr(x.EmpIncentiveTotal)}</td><td class="num"><b>${inr(x.GrandTotal)}</b></td>
          <td>${x.EmailStatus === 'Sent' ? `<span class="pill green">Sent</span> <span class="muted small">${esc(x.EmailTo)}</span>` : `<span class="pill red" title="${esc(x.EmailStatus)}">${esc(String(x.EmailStatus).slice(0, 30))}</span>`}</td>
          <td><button class="btn sm" data-resend="${esc(x.BatchID)}">Resend email</button></td></tr>`).join('') : '<tr><td colspan="8" class="empty">No incentive emails yet. The first one goes out next Monday.</td></tr>'}</tbody></table></div></div>`;
    }
    $('#view').innerHTML = html;
    bindLeadRows();
    $$('[data-batch]').forEach((a) => a.addEventListener('click', (e) => {
      e.preventDefault();
      const ls = d.leads.filter((l) => l.IncentiveBatchID === a.dataset.batch);
      const m = dialog('Batch ' + a.dataset.batch, `<div class="tbl-wrap"><table class="t"><thead><tr><th>Lead</th><th>Customer</th><th>DSA</th><th>Employee</th></tr></thead><tbody>${ls.map((l) => `<tr><td class="mono">${esc(l.LeadID)}</td><td>${esc(l.CustomerName)}</td><td>${esc(l.DSAShop)}</td><td>${esc(empName(l.EmployeeID, l.EmployeeName))}</td></tr>`).join('')}</tbody></table></div>`,
        '<button class="btn" id="bExp">⇩ CSV</button><button class="btn primary" data-close>Close</button>');
      $('#bExp', m.el).onclick = () => downloadCSV(a.dataset.batch + '.csv', ['LeadID', 'ConnectionDate', 'CustomerName', 'Mobile', 'PlanName', 'PlanAmount', 'DSACode', 'DSAShop', 'EmployeeID', 'EmployeeName', 'DSAIncentive', 'EmpIncentive'],
        ls.map((l) => [l.LeadID, l.ConnectionDate, l.CustomerName, l.Mobile, l.PlanName, l.PlanAmount, l.DSACode, l.DSAShop, l.EmployeeID, empName(l.EmployeeID, l.EmployeeName), l.DSAIncentive, l.EmpIncentive]));
    }));
    $$('[data-resend]').forEach((btn) => btn.addEventListener('click', async () => {
      if (!(await confirmBox('Resend email?', `This re-sends the same batch <b>${esc(btn.dataset.resend)}</b> to ${esc(d.settings.INCENTIVE_EMAIL)}. No new leads are added and nothing is paid twice in the system. Use it only if the original email was lost or failed.`, 'Resend'))) return;
      busy(btn, async () => {
        try { const r = await api('resendBatchEmail', { BatchID: btn.dataset.resend }); toast(r.emailStatus === 'Sent' ? 'Email re-sent.' : 'Email failed: ' + r.error, r.emailStatus === 'Sent' ? 'ok' : 'err'); refresh(); }
        catch (e) { toast(e.message, 'err'); }
      });
    }));
  };

  function leadMiniTable(title, leads, amtFn) {
    return `<div class="card mt"><div class="card-h"><h3>${esc(title)}</h3><span class="muted">${leads.length}</span></div><div style="overflow:auto"><table class="t"><thead><tr><th>Lead</th><th>Customer</th><th>DSA</th>${isEmp() ? '' : '<th>Employee</th>'}<th>Plan</th><th>Connected</th><th class="num">Incentive</th></tr></thead><tbody>
      ${leads.length ? leads.map((l) => `<tr class="click" data-lead="${esc(l.LeadID)}"><td class="mono">${esc(l.LeadID)}</td><td>${esc(l.CustomerName)}<div class="muted small">${esc(l.Mobile)}${l.CustomerUserID ? ' · User ID <span class="mono">' + esc(l.CustomerUserID) + '</span>' : ''}</div></td><td>${esc(l.DSAShop)}<div class="muted small">${esc(l.DSACode)}</div></td>${isEmp() ? '' : `<td>${esc(empName(l.EmployeeID, l.EmployeeName))}</td>`}<td>${esc(l.PlanName)}${isBlank(l.PlanAmount) ? '' : ' · ' + inr(l.PlanAmount)}</td><td>${fmtDate(l.ConnectionDate)}</td><td class="num">${amtFn(l)}</td></tr>`).join('') : `<tr><td colspan="7" class="empty">None.</td></tr>`}
      </tbody></table></div></div>`;
  }
  function bindLeadRows() { $$('#view [data-lead]').forEach((r) => r.addEventListener('click', () => openLead(r.dataset.lead))); }

  /* =============================================================== USERS */
  VIEWS.users = function () {
    const d = S.data;
    setHead('Users', 'Admins, back-office staff and employees who log in to this dashboard', '<button class="btn primary" id="addUser">+ Add user</button>');
    const roleName = (r) => (r === 'BackOffice' ? 'Back office' : r);
    $('#view').innerHTML = `<div class="tbl-wrap"><table class="t"><thead><tr><th>User</th><th>Username</th><th>Role</th><th>Mobile</th><th>Email</th><th class="num">DSAs</th><th>Last login</th><th>Status</th><th></th></tr></thead><tbody>
      ${d.users.map((u) => `<tr><td><b>${esc(u.Name)}</b><div class="muted small">${esc(u.UserID)}</div></td><td class="mono">${esc(u.Username)}</td><td>${esc(roleName(u.Role))}</td><td>${esc(u.Mobile)}</td><td>${esc(u.Email)}</td>
        <td class="num">${u.Role === 'Employee' ? d.dsas.filter((x) => x.EmployeeID === u.UserID).length : ''}</td><td>${u.LastLogin ? fmtDate(u.LastLogin, true) : '<span class="muted">never</span>'}</td>
        <td>${u.Active ? '<span class="pill green">Active</span>' : '<span class="pill red">Inactive</span>'}</td>
        <td class="nowrap"><button class="btn sm" data-edit="${esc(u.UserID)}">Edit</button> <button class="btn sm" data-reset="${esc(u.UserID)}">Reset password</button></td></tr>`).join('')}
      </tbody></table></div>
      <div class="note mt small"><b>Admin</b>: everything. <b>Back office</b>: all leads, updates status, plan &amp; payment; sees DSAs without bank details. <b>Employee</b>: adds and manages only their own DSAs, uploads photos, sees their own leads and incentive.</div>`;
    $('#addUser').onclick = () => editUser(null);
    $$('[data-edit]').forEach((b) => b.addEventListener('click', () => editUser(d.userMap[b.dataset.edit])));
    $$('[data-reset]').forEach((b) => b.addEventListener('click', () => {
      const u = d.userMap[b.dataset.reset];
      const m = dialog('Reset password – ' + u.Name, `<form id="rpF" class="grid"><label class="f">Temporary password<input class="in" name="Password" value="${esc(tempPw())}" required></label><div class="muted small">Share this with ${esc(u.Name)}. They must change it at their next login.</div></form>`,
        '<button class="btn" data-close>Cancel</button><button class="btn primary" id="rpSave">Reset</button>');
      $('#rpSave', m.el).onclick = (e) => busy(e.currentTarget, async () => {
        try { await api('resetPassword', { UserID: u.UserID, Password: $('[name=Password]', m.el).value }); m.close(); toast('Password reset.', 'ok'); } catch (err) { toast(err.message, 'err'); }
      });
    }));
  };
  function tempPw() { const a = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ'; let s = ''; const r = crypto.getRandomValues(new Uint8Array(6)); r.forEach((n) => { s += a[n % a.length]; }); return s + (1000 + (crypto.getRandomValues(new Uint16Array(1))[0] % 9000)); }

  function editUser(u) {
    const d = S.data; const v = u || { Role: 'Employee', Active: true };
    const m = dialog(u ? 'Edit user' : 'Add user', `<form id="uF" class="grid">
      <label class="f req"><span>Full name</span><input class="in" name="Name" value="${esc(v.Name)}" required></label>
      <div class="grid g2"><label class="f req"><span>Username</span><input class="in" name="Username" value="${esc(v.Username)}" autocapitalize="off" required></label>
      <label class="f req"><span>Role</span><select class="in" name="Role">${d.lists.roles.map((r) => opt(r, v.Role, r === 'BackOffice' ? 'Back office' : r)).join('')}</select></label>
      <label class="f"><span>Mobile</span><input class="in" name="Mobile" value="${esc(v.Mobile)}" inputmode="numeric" maxlength="10"></label>
      <label class="f"><span>Email</span><input class="in" name="Email" type="email" value="${esc(v.Email)}"></label></div>
      ${u ? '' : `<label class="f req"><span>Temporary password</span><input class="in" name="Password" value="${esc(tempPw())}"><span class="muted small" style="font-weight:400">They must change it at first login.</span></label>`}
      <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="Active"${v.Active ? ' checked' : ''}> Active (can log in)</label></form>`,
      `<button class="btn" data-close>Cancel</button><button class="btn primary" id="uSave">${u ? 'Save' : 'Create user'}</button>`);
    $('#uSave', m.el).onclick = (e) => busy(e.currentTarget, async () => {
      const val = formData($('#uF', m.el)); if (u) val.UserID = u.UserID;
      try {
        const r = await api('saveUser', val);
        setRecord('users', 'UserID', r); m.close(); rerender();
        toast(u ? 'User saved.' : `User ${r.UserID} created. Share the username and temporary password with them.`, 'ok');
      } catch (err) { toast(err.message, 'err'); }
    });
  }

  /* ============================================================ NEW CONNECTIONS LINK */
  function ncCard() {
    const nc = S.data.nc;
    if (!nc || isEmp()) return '';
    if (!nc.enabled) return '<div class="note" style="max-width:760px;margin-bottom:14px">The link with the New Connections sheet is off. Enter its sheet ID below to switch it on.</div>';
    const um = nc.unmatched || [];
    return `<div class="card" style="max-width:760px;margin-bottom:14px"><div class="card-b">
      <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap"><div style="flex:1;min-width:220px"><b>🔗 New Connections sheet</b>
        <div class="muted small">Last synced: ${nc.lastSync ? fmtDate(nc.lastSync, true) : 'not yet'} · syncs every 5 minutes and when the sheet is edited${nc.pending ? ` · <span style="color:var(--amber)">${nc.pending} lead(s) waiting to be added</span>` : ''}</div></div>
        <button class="btn" id="ncSync">↻ Sync now</button></div>
      ${nc.error ? `<div class="note warn mt">${esc(nc.error)}</div>` : ''}
      ${um.length ? `<div class="note warn mt"><b>DSA names in New Connections that match no DSA here</b> (rows with Channel = DSA). Fix the name in the sheet, or add the DSA here with the same shop name:
        <ul style="margin:6px 0 0 18px;padding:0">${um.map((x) => `<li>${esc(x.name)} – ${x.rows} row(s)</li>`).join('')}</ul></div>` : ''}
    </div></div>`;
  }
  function wireNcCard() {
    const b = $('#ncSync'); if (!b) return;
    b.onclick = (e) => busy(e.currentTarget, async () => {
      try {
        const r = await api('syncNow', {});
        S.data.nc = r.nc;
        const x = r.result || {};
        toast(x.skipped ? 'A sync is already running. Try again in a minute.' : `Synced: ${x.updated || 0} updated, ${x.imported || 0} imported${x.unmatched ? `, ${x.unmatched} unknown DSA name(s)` : ''}.`, 'ok');
        await sync();
        rerender();
      } catch (ex) { toast(ex.message, 'err'); }
    });
  }

  /* ============================================================ SETTINGS */
  VIEWS.settings = function () {
    const s = S.data.settings;
    const F = [
      ['COMPANY_NAME', 'Company name', 'Shown on the dashboard, QR posters and the customer form.'],
      ['INCENTIVE_EMAIL', 'Weekly incentive email to', 'The Monday email goes here. Separate several addresses with commas.'],
      ['INCENTIVE_CC', 'CC (optional)', ''],
      ['SLAB_HIGH_FROM', 'Higher slab starts at plan amount (₹)', 'Plans of this amount and above get the higher-slab commission.'],
      ['INCENTIVE_TOTAL', 'Higher slab: total commission (₹)', 'DSA share + employee share.'],
      ['DSA_RATE', 'Higher slab: default DSA share for new DSAs (₹)', 'The employee gets the total minus this.'],
      ['SLAB_MID_FROM', 'Lower slab starts at plan amount (₹)', 'Plans from this amount up to the higher slab get the lower-slab commission. Below this amount: no commission.'],
      ['INCENTIVE_TOTAL_MID', 'Lower slab: total commission (₹)', 'DSA share + employee share.'],
      ['DSA_RATE_MID', 'Lower slab: default DSA share for new DSAs (₹)', 'The employee gets the total minus this. Set a different split on any DSA under DSAs → Details. A changed total applies to DSAs created or edited afterwards.'],
      ['NC_SHEET_ID', 'New Connections sheet ID', 'Leads are saved in this Google Sheet too, and Status / User ID / amounts are read back from it. Leave blank to switch the link off.'],
      ['NC_TAB', 'New Connections tab name', ''],
      ['HELPLINE', 'Customer helpline', 'Printed on QR posters and shown on the form.'],
      ['LEAD_FORM_URL', 'Lead form URL (for QR codes)', 'Full link to lead.html on GitHub Pages, e.g. https://yourname.github.io/dsa/lead.html. Set this before printing posters.'],
      ['PLANS', 'Plan names', 'Comma-separated, e.g. 40 Mbps - 499, 100 Mbps - 799. Back office picks from these.'],
      ['PAYMENT_MODES', 'Payment modes', 'Comma-separated.'],
    ];
    setHead('Settings', 'Stored in the Settings tab of the Google Sheet', '');
    $('#view').innerHTML = `${ncCard()}<div class="card" style="max-width:760px"><div class="card-b"><form id="sF" class="grid">
      ${F.map(([k, l, h]) => `<label class="f"><span>${esc(l)}</span><input class="in" name="${k}" value="${esc(s[k])}">${h ? `<span class="muted small" style="font-weight:400">${esc(h)}</span>` : ''}</label>`).join('')}
      <div class="note small">QR codes currently point to: <span class="mono">${esc(s.leadFormBase)}?r=…</span></div>
      <div><button class="btn primary" id="sSave" type="submit">Save settings</button></div></form></div></div>`;
    wireNcCard();
    $('#sF').onsubmit = (e) => {
      e.preventDefault();
      busy($('#sSave'), async () => {
        try { const r = await api('saveSettings', formData(e.target)); S.data.settings = r; derive(); rerender(); toast('Settings saved.', 'ok'); }
        catch (err) { toast(err.message, 'err'); }
      });
    };
  };

  render();
})();
