/* Counter Culture kitchen tracker: UI, voice, timers, alarm, logging. Logic and maths live in calc.js (tested in Node). */
(function () {
  'use strict';
  const K = window.KC;
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const KEY = 'kt-state-v1';

  /* ---------- state (saved in localStorage so a reload or a crash loses nothing) ---------- */
  function sgNow() { return new Date(Date.now() + 8 * 3600e3); }   // Singapore is UTC+8, no daylight saving
  function todayLot() { const d = sgNow().toISOString().slice(2, 10).replace(/-/g, ''); return 'CC-' + d; }
  function uid() { const a = new Uint8Array(9); crypto.getRandomValues(a); return Array.from(a, b => b.toString(36).padStart(2, '0')).join('').slice(0, 14); }
  const DEF = { lot: todayLot(), step: 0, pulp: null, starch: 2.0, xanthan: 0.15, timers: [], logs: [], cfg: { url: '', token: '' }, rate: 0.95, lang: 'en-SG', voice: true, speak: true };
  let S;
  try { S = Object.assign({}, DEF, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) { S = Object.assign({}, DEF); }
  S.cfg = Object.assign({ url: '', token: '' }, S.cfg);
  if (!S.recipe) { S.recipe = K.cloneRecipe(K.DEFAULT_RECIPE); if (isFinite(S.starch)) S.recipe.starch.pct = S.starch; if (isFinite(S.xanthan)) S.recipe.xanthan.pct = S.xanthan; }   // keep a starch / xanthan % typed earlier
  if (S.recipeVer !== K.RECIPE_VERSION) { S.recipe = K.cloneRecipe(K.DEFAULT_RECIPE); S.recipeVer = K.RECIPE_VERSION; try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} }   // new default formula replaces the older saved percentages once
  S.recipe = K.cloneRecipe(S.recipe);
  if (!(S.step >= 0 && S.step < K.STEPS.length)) S.step = 0;   // steps were removed in an update: never point past the end
  function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} }
  let cfgNote = '';
  let tab = 'steps', started = false, online = navigator.onLine;

  function toast(msg, ms) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, ms || 2500); }
  function setBadge(id, cls, txt) { const b = $(id); b.className = 'badge ' + cls; b.textContent = txt; }

  /* ---------- speech out ---------- */
  let voiceObj = null, speaking = false;
  function pickVoice() {
    const vs = speechSynthesis.getVoices(); if (!vs.length) return;
    const want = [S.lang, 'en-SG', 'en-GB', 'en-IN', 'en-AU', 'en-US'];
    for (const w of want) { const v = vs.find(v => v.lang.replace('_', '-').toLowerCase() === w.toLowerCase()); if (v) { voiceObj = v; return; } }
    voiceObj = vs.find(v => /^en/i.test(v.lang)) || null;
  }
  if ('speechSynthesis' in window) { speechSynthesis.onvoiceschanged = pickVoice; pickVoice(); }
  function speak(text, opts) {
    if (!S.speak || !('speechSynthesis' in window) || !text) return;
    opts = opts || {};
    try {
      if (!opts.queue) speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(String(text).replace(/\bpH\b/g, 'p H').replace(/°C/g, ' degrees'));
      u.lang = (voiceObj && voiceObj.lang) || S.lang; if (voiceObj) u.voice = voiceObj; u.rate = S.rate; u.volume = 1;
      u.onstart = () => { speaking = true; pauseRec(); };
      u.onend = u.onerror = () => { speaking = false; if (!speechSynthesis.speaking) resumeRec(); };
      speechSynthesis.speak(u);
    } catch (e) {}
  }

  /* ---------- speech in (Chrome's recogniser; needs internet; may fail with Vitamix or hood noise, so every command has a button) ---------- */
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null, recWanted = false, recPaused = false, recErrCount = 0;
  function buildRec() {
    rec = new SR(); rec.lang = S.lang; rec.continuous = true; rec.interimResults = false; rec.maxAlternatives = 3;
    rec.onstart = () => { recErrCount = 0; setBadge('#b-mic', 'ok', 'mic on'); };
    rec.onresult = ev => {
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        if (!ev.results[i].isFinal) continue;
        const alts = Array.from(ev.results[i]).map(a => a.transcript);
        handleHeard(alts);
      }
    };
    rec.onerror = ev => {
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') { recWanted = false; setBadge('#b-mic', 'bad', 'mic blocked'); toast('Microphone blocked. Allow it in the browser site settings. Buttons still work.', 5000); }
      else if (ev.error === 'network') { recErrCount++; setBadge('#b-mic', 'warn', 'mic offline'); }
      else if (ev.error !== 'no-speech' && ev.error !== 'aborted') recErrCount++;
    };
    rec.onend = () => {
      if (recWanted && !recPaused) setTimeout(startRec, recErrCount > 3 ? 4000 : 250);
      else if (!recWanted) setBadge('#b-mic', 'bad', 'mic off');
    };
  }
  function startRec() { if (!SR || !recWanted || recPaused) return; try { if (!rec) buildRec(); rec.start(); } catch (e) { /* already started */ } }
  function pauseRec() { recPaused = true; if (rec) try { rec.stop(); } catch (e) {} }
  function resumeRec() { recPaused = false; if (recWanted) setTimeout(startRec, 300); }
  function setVoice(on) {
    S.voice = on; save(); recWanted = on && !!SR;
    if (!SR) { setBadge('#b-mic', 'bad', 'no voice'); return; }
    if (on) { recPaused = false; startRec(); } else { if (rec) try { rec.stop(); } catch (e) {} setBadge('#b-mic', 'bad', 'mic off'); }
  }

  /* ---------- keep screen on ---------- */
  let wake = null;
  async function keepAwake() {
    if (!('wakeLock' in navigator)) { setBadge('#b-wake', 'warn', 'no wake lock'); return; }
    try { wake = await navigator.wakeLock.request('screen'); setBadge('#b-wake', 'ok', 'screen on'); wake.addEventListener('release', () => setBadge('#b-wake', 'warn', 'screen may sleep')); }
    catch (e) { setBadge('#b-wake', 'warn', 'screen may sleep'); }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && started) { keepAwake(); tick(); if (S.voice) { recPaused = false; startRec(); } } });

  /* ---------- alarm ---------- */
  let actx = null, alarmIv = null, alarmSay = null;
  function unlockAudio() { try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume(); } catch (e) {} }
  function beep() {
    if (!actx) return;
    const t = actx.currentTime;
    for (let i = 0; i < 3; i++) {
      const o = actx.createOscillator(), g = actx.createGain();
      o.type = 'square'; o.frequency.value = i % 2 ? 1180 : 880; o.connect(g); g.connect(actx.destination);
      g.gain.setValueAtTime(0.0001, t + i * 0.22); g.gain.exponentialRampToValueAtTime(1, t + i * 0.22 + 0.01); g.gain.setValueAtTime(1, t + i * 0.22 + 0.14); g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.22 + 0.2);
      o.start(t + i * 0.22); o.stop(t + i * 0.22 + 0.21);
    }
    if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
  }
  function alarmNames() { return S.timers.filter(t => t.done && !t.ack).map(t => t.name); }
  function alarmUpdate() {
    const names = alarmNames(), box = $('#alarm');
    if (names.length) {
      box.hidden = false; $('#alarm-text').textContent = names.join(', ') + ' timer done';
      if (!alarmIv) { unlockAudio(); beep(); alarmIv = setInterval(beep, 1400); }
      if (!alarmSay) { const say = () => speak(alarmNames().join(' and ') + ' timer done', { queue: false }); setTimeout(say, 1200); alarmSay = setInterval(say, 12000); }
    } else {
      box.hidden = true; if (alarmIv) { clearInterval(alarmIv); alarmIv = null; } if (alarmSay) { clearInterval(alarmSay); alarmSay = null; }
    }
  }
  function stopAlarm() { S.timers.forEach(t => { if (t.done) t.ack = true; }); S.timers = S.timers.filter(t => !(t.done && t.ack)); save(); alarmUpdate(); renderStrip(); if (tab === 'timers') render(); }
  $('#alarm-stop').onclick = stopAlarm;

  /* ---------- timers ---------- */
  function startTimer(name, seconds, step) {
    name = (name || '').trim() || ('Timer ' + (S.timers.length + 1));
    name = name.charAt(0).toUpperCase() + name.slice(1);
    const existing = S.timers.find(t => !t.done && t.name.toLowerCase() === name.toLowerCase());
    if (existing) { existing.endAt = Date.now() + seconds * 1000; existing.total = seconds; }   // same name restarts it
    else S.timers.push({ id: uid(), name, total: seconds, endAt: Date.now() + seconds * 1000, done: false, ack: false });
    save(); unlockAudio(); renderStrip(); if (tab === 'timers') render();
    speak(name + ' timer started, ' + K.sayDuration(seconds));
  }
  function stopTimerNamed(name) {
    name = (name || '').toLowerCase();
    const live = S.timers.filter(t => !t.done);
    const hit = name ? live.filter(t => t.name.toLowerCase().indexOf(name) >= 0) : live.length === 1 ? live : [];
    if (!hit.length) { speak(name ? 'No timer called ' + name : (live.length ? 'Which timer? Say stop and its name, or stop all timers.' : 'No timers running.')); return; }
    S.timers = S.timers.filter(t => hit.indexOf(t) < 0); save(); renderStrip(); if (tab === 'timers') render(); speak(hit[0].name + ' timer stopped');
  }
  function tick() {
    const now = Date.now(); let changed = false;
    S.timers.forEach(t => { if (!t.done && now >= t.endAt) { t.done = true; changed = true; } });
    if (changed) { save(); alarmUpdate(); if (tab === 'timers') render(); }
    renderStrip();
  }
  function renderStrip() {
    const el = $('#timerstrip'), now = Date.now();
    const html = S.timers.map(t => '<button class="tm' + (t.done ? ' done' : '') + '" data-kill="' + esc(t.id) + '">' + esc(t.name) + ' <b>' + (t.done ? 'DONE' : K.fmtClock((t.endAt - now) / 1000)) + '</b> <span class="x">' + (t.done ? 'tap to stop' : '✕ stop') + '</span></button>').join('');
    if (el.dataset.h !== html) { el.innerHTML = html; el.dataset.h = html; }
  }
  setInterval(tick, 250);
  $('#timerstrip').onclick = ev => { const b = ev.target.closest('[data-kill]'); if (!b) return; const t = S.timers.find(x => x.id === b.dataset.kill); if (!t) return; if (t.done) stopAlarm(); else { S.timers = S.timers.filter(x => x !== t); save(); alarmUpdate(); renderStrip(); if (tab === 'timers') render(); toast(t.name + ' timer stopped'); } };

  /* ---------- logging ---------- */
  function clockSG() { return sgNow().toISOString().slice(11, 16); }
  function logReading(key, value, opts) {
    const f = K.FIELD[key]; if (!f) return null;
    opts = opts || {};
    if (f.kind === 'num') { value = Number(value); if (!isFinite(value) || value < 0) { speak('That number did not work. Try again.'); return null; } }
    if (f.kind === 'time') value = value || clockSG();
    if (f.kind === 'text') value = String(value).slice(0, 110);
    const pm = /^(brine|sugar|belachan|vinegar|starch|xanthan)_pct$/.exec(key);
    if (pm && (!isFinite(value) || value < 0 || value > 100)) { speak('That percentage did not work. Try again.'); return null; }
    const flag = f.warn && f.kind === 'num' ? f.warn(value) : '';
    const en = { id: uid(), lot: S.lot, key, label: f.label, value, unit: f.unit, step: K.STEPS[S.step].title, flag: flag ? 'OUT OF LIMIT: ' + flag : '', ts: Date.now(), sent: false, voided: false, voidSent: true };
    if (key === 'pulp_g') { en.prev = S.pulp; S.pulp = value; }
    if (pm) { en.prev = S.recipe[pm[1]].pct; S.recipe[pm[1]].pct = value; }
    S.logs.push(en);
    save(); syncSoon(); if (tab === 'log' || tab === 'amounts' || tab === 'steps') render();
    if (!opts.silent) speak('Logged ' + f.say + ' ' + (f.kind === 'time' ? value : value + (f.unit && f.unit !== '°C' ? ' ' + f.unit : '')) + '.' + (flag ? ' Warning. ' + flag : ''));
    return en;
  }
  function undoLast() {
    const en = S.logs.slice().reverse().find(e => e.lot === S.lot && !e.voided);
    if (!en) { speak('Nothing to undo.'); return; }
    if (en.key === 'pulp_g') S.pulp = en.prev == null ? null : en.prev;
    const pm = /^(brine|sugar|belachan|vinegar|starch|xanthan)_pct$/.exec(en.key); if (pm && en.prev != null) S.recipe[pm[1]].pct = en.prev;
    en.voided = true; en.voidSent = !en.sent;   // never sent: just drop it. Already sent: tell the Sheet to void it.
    save(); syncSoon(); render(); speak('Undid ' + en.label + ' ' + en.value);
  }
  function voidEntry(id) { const en = S.logs.find(e => e.id === id); if (!en || en.voided) return; if (en.key === 'pulp_g') S.pulp = en.prev == null ? null : en.prev; const pm = /^(brine|sugar|belachan|vinegar|starch|xanthan)_pct$/.exec(en.key); if (pm && en.prev != null) S.recipe[pm[1]].pct = en.prev; en.voided = true; en.voidSent = !en.sent; save(); syncSoon(); render(); }

  /* ---------- sync to the Batch Log Sheet (queued, so a Wi-Fi drop loses nothing) ---------- */
  let syncing = false, syncTimer = null, lastErr = '';
  function syncSoon() { clearTimeout(syncTimer); syncTimer = setTimeout(sync, 400); updateSyncBadge(); }
  function pending() { return S.logs.filter(e => (!e.sent && !e.voided) || (e.sent && e.voided && !e.voidSent)); }
  function updateSyncBadge() {
    const n = pending().length;
    if (!S.cfg.url || !S.cfg.token) setBadge('#b-sync', 'warn', 'not linked');
    else if (lastErr && n) setBadge('#b-sync', 'bad', n + ' waiting');
    else if (n) setBadge('#b-sync', 'warn', n + ' waiting');
    else setBadge('#b-sync', 'ok', 'saved');
  }
  async function call(body) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 30000);
    try {
      const res = await fetch(S.cfg.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(Object.assign({ token: S.cfg.token }, body)), redirect: 'follow', signal: ctl.signal });
      const txt = await res.text();
      try { return JSON.parse(txt); } catch (e) { return { ok: false, error: 'The script did not answer properly. Check the deployment is "Anyone" and the URL ends in /exec.' }; }
    } finally { clearTimeout(timer); }
  }
  async function sync() {
    if (syncing) return; updateSyncBadge();
    if (!S.cfg.url || !S.cfg.token || !navigator.onLine) return;
    syncing = true;
    try {
      const toSend = S.logs.filter(e => !e.sent && !e.voided).slice(0, 50);
      if (toSend.length) {
        const r = await call({ action: 'log', entries: toSend.map(e => ({ id: e.id, lot: e.lot, key: e.key, label: e.label, value: e.value, unit: e.unit, step: e.step, flag: e.flag, ts: e.ts })) });
        if (r.ok) { toSend.forEach(e => { if (r.saved.indexOf(e.id) >= 0) { e.sent = true; if (e.voided) e.voidSent = false; } }); lastErr = ''; } else { lastErr = r.error || 'error'; }
      }
      const toVoid = S.logs.filter(e => e.sent && e.voided && !e.voidSent).slice(0, 50);
      if (!lastErr && toVoid.length) { const r = await call({ action: 'void', ids: toVoid.map(e => e.id) }); if (r.ok) toVoid.forEach(e => { e.voidSent = true; }); else lastErr = r.error || 'error'; }
      // keep the local list from growing for ever: drop old finished entries from earlier days
      const cut = Date.now() - 14 * 864e5; S.logs = S.logs.filter(e => e.ts > cut || pending().indexOf(e) >= 0);
      save();
    } catch (e) { lastErr = String(e && e.name === 'AbortError' ? 'timed out' : e); }
    syncing = false; updateSyncBadge(); if (tab === 'log' || tab === 'setup') render();
    if (pending().length && !lastErr) syncSoon();
  }
  setInterval(() => { if (pending().length) sync(); }, 30000);
  window.addEventListener('online', () => { online = true; sync(); if (S.voice) { recPaused = false; startRec(); } });
  window.addEventListener('offline', () => { online = false; updateSyncBadge(); });

  /* ---------- steps ---------- */
  function amountsData() { return S.pulp ? K.calcSauce(S.pulp, S.recipe) : null; }
  function stepText(i) {
    const st = K.STEPS[i];
    if (st.amounts) { const c = amountsData(); return c ? K.sayAmounts(c) : 'Enter the pulp weight first: just say the weight in grams.'; }
    if (st.needsPulp && S.pulp) return st.text + ' Pulp is ' + K.fmtG(S.pulp) + ' grams.';
    return st.text;
  }
  function goStep(i, say) {
    i = Math.max(0, Math.min(K.STEPS.length - 1, i));
    const wasEnd = (i === S.step && (i === 0 || i === K.STEPS.length - 1));
    S.step = i; save(); render();
    if (say !== false) speak('Step ' + (i + 1) + ' of ' + K.STEPS.length + '. ' + K.STEPS[i].title + '. ' + stepText(i) + (wasEnd ? '' : ''));
  }
  function repeatStep() { const i = S.step; speak('Step ' + (i + 1) + ' of ' + K.STEPS.length + '. ' + K.STEPS[i].title + '. ' + stepText(i)); }
  function sayAmounts() { const c = amountsData(); speak(c ? K.sayAmounts(c) : 'Enter the pulp weight first. Just say the weight in grams.'); }
  function startStepTimer(nameHint) {
    const t = K.STEPS[S.step].timer || (nameHint && K.STEPS.map(s => s.timer).filter(Boolean).find(x => x.name.toLowerCase().indexOf(nameHint) >= 0));
    if (!t) { pendingTimerUntil = Date.now() + 20000; speak('This step has no timer. How many minutes?'); return; }
    startTimer(t.name, t.min * 60);
    if (t.logStart) logReading(t.logStart, null, { silent: true });
  }

  /* ---------- voice dispatcher ---------- */
  let pendingTimerUntil = 0;
  function handleHeard(alts) {
    let cmd = null, heard = alts[0];
    const st = K.STEPS[S.step];
    const ctx = { stepFields: st.log, expectPulp: !!st.needsPulp, pendingTimer: Date.now() < pendingTimerUntil };
    for (const a of alts) { cmd = K.parseCommand(a, ctx); if (cmd) { heard = a; break; } }
    $('#heard').textContent = 'Heard: "' + heard + '"' + (cmd ? '' : ' (no command)');
    if (!cmd) {   // chatter and machine noise are ignored, but if it sounded like a weight or a timer, say so rather than staying silent
      if (/\d|timer|pulp|weight|weigh/i.test(heard) && !(alarmNames().length)) speak('Sorry, I did not catch that.');
      return;
    }
    run(cmd);
  }
  function run(c) {
    switch (c.cmd) {
      case 'next': if (S.step >= K.STEPS.length - 1) speak('That was the last step.'); else goStep(S.step + 1); break;
      case 'back': if (S.step <= 0) speak('This is the first step.'); else goStep(S.step - 1); break;
      case 'repeat': repeatStep(); break;
      case 'amounts': sayAmounts(); break;
      case 'stopAlarm': if (alarmNames().length) stopAlarm(); break;   // "stop"/"ok" is ignored when no alarm is ringing
      case 'undo': undoLast(); break;
      case 'setPulp': if (c.value < 50 || c.value > 20000) { speak('That pulp weight looks wrong. Say it again in grams.'); break; } logReading('pulp_g', c.value, { silent: true }); speak('Got it. ' + K.sayAmounts(amountsData()) + ' Say undo if the pulp weight is wrong.'); break;
      case 'setPct': { const it = K.ITEMS.find(x => x.key === c.item); if (!it) break; if (c.value < 0 || c.value > 100) { speak('That percentage looks wrong.'); break; }
        logReading(c.item + '_pct', c.value, { silent: true }); const d = amountsData(), row = d && d.rows.find(r => r.key === c.item);
        speak(it.label + ' ' + c.value + ' percent ' + K.BASE_SHORT[S.recipe[c.item].base].replace('of ', 'of the ') + '.' + (row ? ' That is ' + K.fmtG(row.g) + ' grams.' : '')); break; }
      case 'salt': { const r = K.calcSalt(c.value); speak(r ? 'Ferment salt for ' + K.fmtG(c.value) + ' grams total weight is ' + K.fmtG(r.salt) + ' grams.' : 'Say the total weight in grams.'); break; }
      case 'saltNoValue': speak('Say salt, then the total weight of vegetables and water in grams.'); break;
      case 'startTimer': pendingTimerUntil = 0; startTimer(c.name, c.seconds); break;
      case 'timerNoTime': pendingTimerUntil = Date.now() + 20000; speak('How many minutes?'); break;
      case 'stepTimer': startStepTimer(c.name); break;
      case 'stopTimer': if (!c.name && alarmNames().length) { stopAlarm(); break; } stopTimerNamed(c.name); break;
      case 'stopAllTimers': if (S.timers.length) { S.timers = []; save(); alarmUpdate(); renderStrip(); if (tab === 'timers') render(); speak('All timers stopped.'); } else speak('No timers running.'); break;
      case 'stopName': { const nm = c.name.toLowerCase(); const hit = S.timers.filter(t => t.name.toLowerCase().indexOf(nm) >= 0); if (hit.length) { S.timers = S.timers.filter(t => hit.indexOf(t) < 0); save(); alarmUpdate(); renderStrip(); if (tab === 'timers') render(); speak(hit[0].name + ' timer stopped.'); } break; }
      case 'timers': { const live = S.timers.filter(t => !t.done); speak(live.length ? live.map(t => t.name + ', ' + K.sayDuration((t.endAt - Date.now()) / 1000) + ' left').join('. ') : 'No timers running.'); break; }
      case 'log': logReading(c.key, c.value); break;
      case 'logTime': logReading(c.key, null); break;
      case 'logAmbiguous': speak('Which ' + c.what + '? Say, for example, final p H, then the number.'); break;
      case 'help': speak('Say next, back, repeat, amounts, timer 8 minutes, stop, undo, pulp and a weight, final p H and a number, fill temperature and a number.'); break;
    }
  }

  /* ---------- keypad (big keys, no phone keyboard) ---------- */
  let padCb = null;
  function openPad(label, hint, init, cb) {
    const el = $('#pad'); let val = init != null ? String(init) : ''; padCb = cb;
    function draw() {
      el.innerHTML = '<div class="pad"><div class="lbl">' + esc(label) + '</div><div class="hint">' + esc(hint || '') + '</div><div class="disp">' + esc(val || '0') + '</div><div class="keys">' +
        '123456789'.split('').map(d => '<button data-k="' + d + '">' + d + '</button>').join('') + '<button data-k=".">.</button><button data-k="0">0</button><button data-k="del">⌫</button>' +
        '<button class="can" data-k="cancel">Cancel</button><button class="act" data-k="ok" style="grid-column:span 2">Save</button></div></div>';
    }
    draw(); el.hidden = false;
    el.onclick = ev => {
      const b = ev.target.closest('button'); if (!b) return; const k = b.dataset.k;
      if (k === 'cancel') { el.hidden = true; }
      else if (k === 'ok') { const n = parseFloat(val); if (!isFinite(n)) return; el.hidden = true; padCb && padCb(n); }
      else if (k === 'del') val = val.slice(0, -1);
      else if (k === '.') { if (val.indexOf('.') < 0) val = (val || '0') + '.'; }
      else if (val.length < 7) val += k;
      if (!el.hidden) draw();
    };
  }
  function padFor(key, hintExtra) { const f = K.FIELD[key]; openPad(f.label + (f.unit ? ' (' + f.unit + ')' : ''), hintExtra || '', '', n => logReading(key, n)); }

  /* ---------- views ---------- */
  function render() {
    $('#lot').textContent = S.lot;
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    const v = $('#view'), top = v.scrollTop;
    v.innerHTML = ({ steps: viewSteps, amounts: viewAmounts, log: viewLog, timers: viewTimers, setup: viewSetup })[tab]();
    bind(v); v.scrollTop = top; updateSyncBadge();
  }
  function viewSteps() {
    const st = K.STEPS[S.step], c = amountsData();
    let body;
    if (st.amounts && c) body = amountsTable(c, true); else body = '<div class="steptext">' + esc(stepText(S.step)) + '</div>';
    let chips = '';
    if (st.timer) chips += '<button class="chip timerchip" data-act="steptimer">⏱ Start ' + esc(st.timer.name) + ' timer, ' + st.timer.min + ' min</button>';
    if (st.needsPulp) chips += '<button class="chip" data-act="pad" data-key="pulp_g">⚖ Pulp weight' + (S.pulp ? ': ' + K.fmtG(S.pulp) + ' g' : '') + '</button>';
    st.log.forEach(k => { if (k === 'pulp_g' && st.needsPulp) return; const f = K.FIELD[k]; const last = lastLog(k); chips += '<button class="chip" data-act="' + (f.kind === 'time' ? 'logtime' : 'pad') + '" data-key="' + k + '">' + esc(f.label) + (last ? ' <small>(' + esc(last.value + (f.unit ? ' ' + f.unit : '')) + ')</small>' : '') + '</button>'; });
    return '<div class="card"><div class="stepno">Step ' + (S.step + 1) + ' of ' + K.STEPS.length + '</div><div class="steptitle">' + esc(st.title) + '</div>' + body + '<div class="chips">' + chips + '</div></div>' +
      '<div class="row3"><button class="big" data-act="back">◀ Back</button><button class="big" data-act="repeat">🔊 Repeat</button><button class="big primary" data-act="next">Next ▶</button></div>' +
      '<p class="small">Say "next", "back" or "repeat". If the Vitamix is too loud, use the buttons.</p>';
  }
  function lastLog(k) { return S.logs.slice().reverse().find(e => e.lot === S.lot && e.key === k && !e.voided); }
  function amountsTable(c, tapLog) {
    const row = (name, v, key, cls) => '<tr' + (cls ? ' class="' + cls + '"' : '') + (tapLog && key ? ' data-act="pad" data-key="' + key + '" data-hint="Target ' + K.fmtG(v) + ' g"' : '') + '><td>' + name + '</td><td class="n">' + K.fmtG(v) + ' g</td></tr>';
    const label = r => r.label + ' <span class="target">(' + r.pct + '% ' + K.BASE_SHORT[r.base] + ')</span>';
    let h = row('Pulp', c.pulp, 'pulp_g');
    c.rows.forEach(r => { if (r.g > 0 || r.key !== 'belachan') h += row(label(r), r.g, r.key + '_g'); if (r.key === 'vinegar') h += row('Pulp + brine + vinegar', c.pv, null, 'sub'); });
    h += row('Total sauce', c.total, null, 'sub');
    return '<table>' + h + '</table>' + (tapLog ? '<p class="small">Tap a row to log what you actually weighed.</p>' : '');
  }
  function viewAmounts() {
    const c = amountsData();
    let h = '<div class="card"><button class="big primary" data-act="pad" data-key="pulp_g">' + (S.pulp ? 'Pulp ' + K.fmtG(S.pulp) + ' g (tap to change)' : 'Enter pulp weight (g)') + '</button>' +
      '<h2>Percentages (tap to type)</h2>' + K.ITEMS.map(it => { const r = S.recipe[it.key]; return '<div class="prow"><button class="big" data-act="setpct" data-item="' + it.key + '">' + esc(it.label) + ' ' + r.pct + '%</button>' +
        (it.bases.length > 1 ? '<button class="basebtn" data-act="base" data-item="' + it.key + '">' + esc(K.BASE_SHORT[r.base]) + ' ⟳</button>' : '<span class="basebtn fixed">' + esc(K.BASE_SHORT[r.base]) + '</span>') + '</div>'; }).join('') +
      '<p class="small">Tap the grey button to change what the percentage is taken from.</p></div>';
    h += '<div class="card">' + (c ? amountsTable(c, true) : '<p>Enter the pulp weight to see every amount.</p>') + '</div>';
    if (c) h += '<button class="big primary" data-act="sayamounts">🔊 Read the amounts aloud</button>';
    h += '<div class="card" style="margin-top:12px"><h2>Ferment salt (2%)</h2><button class="big" data-act="salt">Total weight of vegetables + water…</button><div id="saltout"></div></div>';
    return h;
  }
  function viewLog() {
    const cur = K.STEPS[S.step].log, rest = K.FIELDS.filter(f => cur.indexOf(f.key) < 0);
    const btn = f => { const last = lastLog(f.key); return '<button class="chip" data-act="' + (f.kind === 'time' ? 'logtime' : 'pad') + '" data-key="' + f.key + '">' + esc(f.label) + (last ? ' <small>(' + esc(last.value) + ')</small>' : '') + '</button>'; };
    const mine = S.logs.filter(e => e.lot === S.lot).slice().reverse().slice(0, 40);
    return '<div class="card"><h2 style="margin-top:0">For this step</h2><div class="chips">' + (cur.length ? cur.map(k => btn(K.FIELD[k])).join('') : '<span class="small">Nothing specific. Pick any below.</span>') + '</div><h2>All readings</h2><div class="chips">' + rest.map(btn).join('') + '</div></div>' +
      '<div class="card"><h2 style="margin-top:0">Logged for ' + esc(S.lot) + '</h2>' + (mine.length ? mine.map(e => '<div class="logrow' + (e.voided ? ' void' : '') + '"><div>' + esc(e.label) + ': <b>' + esc(e.value) + '</b> ' + esc(e.unit) + (e.flag ? '<span class="flag">' + esc(e.flag) + '</span>' : '') + '<span class="' + (e.sent ? 'sent' : 'unsent') + '"> ' + (e.voided ? '' : (e.sent ? '✓ in Sheet' : '… waiting')) + '</span></div>' + (e.voided ? '' : '<button data-act="void" data-id="' + esc(e.id) + '">Undo</button>') + '</div>').join('') : '<p class="small">Nothing logged yet.</p>') + '</div>';
  }
  function viewTimers() {
    const q = [1, 5, 8, 10, 15, 30];
    let h = '<div class="card"><h2 style="margin-top:0">Quick timers</h2><div class="chips">' + q.map(m => '<button class="chip timerchip" data-act="qt" data-m="' + m + '">' + m + ' min</button>').join('') + '</div>' +
      '<h2>Step timers</h2><div class="chips">' + K.STEPS.filter(s => s.timer).map(s => '<button class="chip timerchip" data-act="qt" data-n="' + esc(s.timer.name) + '" data-m="' + s.timer.min + '">' + esc(s.timer.name) + ' ' + s.timer.min + ' min</button>').join('') + '</div>' +
      '<p class="small">Or say "timer 8 minutes" or "start rice timer 90 seconds".</p></div>';
    h += '<div class="card"><h2 style="margin-top:0">Running</h2>' + (S.timers.length ? S.timers.map(t => '<div class="logrow"><div>' + esc(t.name) + ' <b>' + (t.done ? 'DONE' : K.fmtClock((t.endAt - Date.now()) / 1000)) + '</b></div><button data-act="killtimer" data-id="' + esc(t.id) + '">' + (t.done ? 'Dismiss' : 'Cancel') + '</button></div>').join('') : '<p class="small">None.</p>') + '</div>';
    return h;
  }
  function viewSetup() {
    const linked = S.cfg.url && S.cfg.token, n = pending().length;
    return '<div class="card"><h2 style="margin-top:0">Batch</h2><label class="f">Lot number</label><input type="text" id="s-lot" value="' + esc(S.lot) + '"><button class="big" style="margin-top:10px" data-act="newbatch">Start a new batch</button></div>' +
      '<div class="card"><h2 style="margin-top:0">Voice</h2><div class="seg"><button data-act="voice" data-v="1" class="' + (S.voice ? 'on' : '') + '">Mic on</button><button data-act="voice" data-v="0" class="' + (!S.voice ? 'on' : '') + '">Mic off</button></div>' +
      '<div class="seg"><button data-act="speak" data-v="1" class="' + (S.speak ? 'on' : '') + '">Voice reply on</button><button data-act="speak" data-v="0" class="' + (!S.speak ? 'on' : '') + '">Off</button></div>' +
      '<label class="f">Speed</label><input type="range" id="s-rate" min="0.6" max="1.3" step="0.05" value="' + S.rate + '">' +
      '<label class="f">Language</label><select id="s-lang"><option value="en-SG"' + (S.lang === 'en-SG' ? ' selected' : '') + '>English (Singapore)</option><option value="en-GB"' + (S.lang === 'en-GB' ? ' selected' : '') + '>English (UK)</option><option value="en-US"' + (S.lang === 'en-US' ? ' selected' : '') + '>English (US)</option></select>' +
      '<button class="big" style="margin-top:10px" data-act="testvoice">🔊 Test voice and alarm</button></div>' +
      '<div class="card"><h2 style="margin-top:0">Batch Log Sheet</h2>' + (linked ? '<div class="box ok">Linked. ' + (n ? n + ' reading(s) waiting to send.' : 'All readings sent.') + '</div>' : '<div class="box warn">Not linked. Readings are kept on this phone until you add the script URL and token.</div>') +
      (lastErr ? '<div class="box bad">' + esc(lastErr) + '</div>' : '') +
      '<label class="f">Script URL</label><input type="text" id="s-url" autocomplete="off" value="' + esc(S.cfg.url) + '"><label class="f">Token</label><input type="password" id="s-token" autocomplete="off" value="' + esc(S.cfg.token) + '"><div id="s-msg">' + cfgNote + '</div><button class="big" style="margin-top:10px" data-act="savecfg">Save and test</button></div>' +
      '<div class="card"><h2 style="margin-top:0">What you can say</h2><ul class="cmds"><li><b>next</b>, <b>back</b>, <b>repeat</b></li><li><b>amounts</b> (reads them out)</li><li>On the pulp step just say the weight: <b>1200 grams</b>. Anywhere else: <b>pulp 1200 grams</b></li><li><b>brine 50 percent</b>, <b>starch 1 percent</b>, <b>belachan 5 percent</b></li><li><b>final pH 4.1</b>, <b>ferment pH 3.6</b></li><li><b>fill temperature 88</b>, <b>temperature 92</b></li><li><b>jars 24</b> (on the fill and seal steps)</li><li><b>timer 8 minutes</b> or just <b>8 minutes</b>, <b>start hold timer</b>, <b>timers</b></li><li><b>stop timer</b>, <b>cancel hold timer</b>, <b>stop all timers</b></li><li><b>stop</b> (alarm), <b>undo</b> (last reading)</li></ul></div>' +
      '<p class="small">Tracker v1.0 · readings go to your own Google Sheet only.</p>';
  }
  function bind(v) {
    v.querySelectorAll('[data-act]').forEach(el => { el.onclick = () => act(el); });
    const lot = $('#s-lot'); if (lot) lot.onchange = () => { const x = lot.value.trim().toUpperCase(); if (/^CC-[0-9A-Z-]{1,16}$/.test(x)) { S.lot = x; save(); render(); } else { toast('Lot looks like CC-261207'); lot.value = S.lot; } };
    const rate = $('#s-rate'); if (rate) rate.onchange = () => { S.rate = parseFloat(rate.value); save(); speak('This is the speed.'); };
    const lang = $('#s-lang'); if (lang) lang.onchange = () => { S.lang = lang.value; save(); pickVoice(); if (rec) { try { rec.stop(); } catch (e) {} rec = null; if (recWanted) setTimeout(startRec, 400); } };
  }
  function act(el) {
    const d = el.dataset;
    switch (d.act) {
      case 'next': run({ cmd: 'next' }); break;
      case 'back': run({ cmd: 'back' }); break;
      case 'repeat': repeatStep(); break;
      case 'sayamounts': sayAmounts(); break;
      case 'steptimer': startStepTimer(); break;
      case 'pad': { const f = K.FIELD[d.key]; openPad(f.label + (f.unit ? ' (' + f.unit + ')' : ''), d.hint || '', '', n => { if (d.key === 'pulp_g') run({ cmd: 'setPulp', value: n }); else logReading(d.key, n); }); break; }
      case 'logtime': logReading(d.key, null); break;
      case 'setpct': { const it = K.ITEMS.find(x => x.key === d.item), r = S.recipe[d.item]; openPad(it.label + ' (% ' + K.BASE_SHORT[r.base] + ')', 'Now ' + r.pct + '%', '', n => { if (n > 100) { toast('Percentage looks wrong'); return; } run({ cmd: 'setPct', item: d.item, value: n }); }); break; }
      case 'base': { const it = K.ITEMS.find(x => x.key === d.item), r = S.recipe[d.item]; r.base = it.bases[(it.bases.indexOf(r.base) + 1) % it.bases.length]; save();
        logReading('recipe_bases', K.ITEMS.map(x => x.key + ' ' + S.recipe[x.key].pct + '% ' + K.BASE_SHORT[S.recipe[x.key].base]).join('; '), { silent: true }); render(); toast(it.label + ' now ' + K.BASE_SHORT[r.base]); break; }
      case 'salt': openPad('Total weight of vegetables + water (g)', 'Salt is 2% of this', '', n => { const r = K.calcSalt(n); $('#saltout').innerHTML = '<div class="box ok" style="font-size:28px">Salt: <b>' + K.fmtG(r.salt) + ' g</b> for ' + K.fmtG(n) + ' g</div>'; speak('Ferment salt ' + K.fmtG(r.salt) + ' grams.'); }); break;
      case 'void': voidEntry(d.id); break;
      case 'qt': startTimer(d.n || (d.m + ' minute'), parseFloat(d.m) * 60); break;
      case 'killtimer': S.timers = S.timers.filter(t => t.id !== d.id); save(); alarmUpdate(); renderStrip(); render(); break;
      case 'voice': setVoice(d.v === '1'); render(); break;
      case 'speak': S.speak = d.v === '1'; save(); if (!S.speak && 'speechSynthesis' in window) speechSynthesis.cancel(); render(); break;
      case 'testvoice': unlockAudio(); beep(); speak('Kitchen tracker ready. Say next to go to the next step.'); break;
      case 'newbatch': if (confirm('Start a new batch? This resets the steps, pulp weight and timers. Readings already logged stay in the Sheet.')) newBatch(); break;
      case 'savecfg': saveCfg(); break;
    }
  }
  function newBatch() {
    let lot = todayLot(); const used = new Set(S.logs.map(e => e.lot).concat([S.lot]));
    if (used.has(lot)) { for (const sfx of 'ABCDEFGH') if (!used.has(lot + sfx)) { lot += sfx; break; } }
    S.lot = lot; S.step = 0; S.pulp = null; S.timers = []; save(); alarmUpdate(); tab = 'steps'; render(); speak('New batch ' + lot.replace('CC-', ''));
  }
  async function saveCfg() {
    const url = $('#s-url').value.trim(), token = $('#s-token').value.trim(), msg = $('#s-msg');
    if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(url) || !token) { msg.innerHTML = '<div class="box bad">Enter the full script URL (starts with https://script.google.com) and the token.</div>'; return; }
    S.cfg = { url, token }; save(); cfgNote = '<div class="box warn">Testing…</div>'; msg.innerHTML = cfgNote;
    try { const r = await call({ action: 'ping' }); cfgNote = r.ok ? '<div class="box ok">Connected ✓ (script v' + esc(r.version) + ')</div>' : '<div class="box bad">' + esc(r.code === 'AUTH' ? 'The URL works but the token is wrong.' : r.error) + '</div>'; if (r.ok) sync(); }
    catch (e) { cfgNote = '<div class="box bad">Could not reach the script. Check Wi-Fi.</div>'; }
    const m2 = $('#s-msg'); if (m2) m2.innerHTML = cfgNote;
    updateSyncBadge();
  }

  /* ---------- start ---------- */
  document.querySelectorAll('#tabs button').forEach(b => { b.onclick = () => { tab = b.dataset.tab; render(); $('#view').scrollTop = 0; }; });
  $('#start-btn').onclick = () => {
    started = true; $('#start').hidden = true; unlockAudio(); keepAwake(); pickVoice();
    if (SR) setVoice(S.voice); else { setBadge('#b-mic', 'bad', 'no voice'); toast('This browser has no voice recognition. Use Chrome. Buttons still work.', 5000); }
    speak('Kitchen tracker ready. Step ' + (S.step + 1) + '. ' + K.STEPS[S.step].title + '.');
    alarmUpdate();
  };
  // a setup link  .../#s=base64({"u":url,"t":token}) fills in the Sheet link, then clears itself from the address bar
  try { const m = /[#&]s=([A-Za-z0-9_-]+)/.exec(location.hash); if (m) { const o = JSON.parse(decodeURIComponent(escape(atob(m[1].replace(/-/g, '+').replace(/_/g, '/'))))); if (o.u && o.t) { S.cfg = { url: o.u, token: o.t }; save(); history.replaceState(null, '', location.pathname + location.search); setTimeout(() => toast('Linked to your Sheet ✓'), 400); } } } catch (e) {}
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  setBadge('#b-mic', 'bad', 'mic off'); setBadge('#b-wake', 'warn', 'screen'); render(); tick(); sync();
  window.KT = { S: () => S, run, logReading, handleHeard, startTimer, tick, goStep, render, sync };   // for tests
})();
