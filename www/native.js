/* =====================================================================
   Clay Clock — native bridge (Capacitor)
   Replaces window.Native with real implementations when running inside
   the Android app. Falls back to Web Audio + localStorage in a browser.
   ===================================================================== */
(function () {
  const Cap = window.Capacitor;
  const isNative = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
  const P = (Cap && Cap.Plugins) || {};
  const LN = P.LocalNotifications;     // @capacitor/local-notifications
  const Prefs = P.Preferences;        // @capacitor/preferences
  const Ring = P.Ringtone;            // custom plugin (android/.../RingtonePlugin.java)
  const Bar = P.StatusBar;            // @capacitor/status-bar
  const AppP = P.App;                 // @capacitor/app

  /* ---------- Web Audio fallback (browser + safety net) ---------- */
  let actx = null, loopId = null;
  function ctx() { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); return actx; }
  function chime() {
    try {
      const a = ctx(), t = a.currentTime;
      [880, 1320].forEach((f, i) => {
        const o = a.createOscillator(), g = a.createGain();
        o.type = 'sine'; o.frequency.value = f;
        const s = t + i * 0.18;
        g.gain.setValueAtTime(0.0001, s);
        g.gain.exponentialRampToValueAtTime(0.5, s + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, s + 0.16);
        o.connect(g).connect(a.destination); o.start(s); o.stop(s + 0.18);
      });
    } catch (e) {}
  }
  function beep(loop) { chime(); if (loop) { clearInterval(loopId); loopId = setInterval(chime, 1100); } }
  function stopBeep() { clearInterval(loopId); loopId = null; }

  /* ---------- sounds ---------- */
  async function listRingtones() {
    const base = [{ title: 'Default alarm', uri: '' }];
    if (Ring && Ring.list) {
      try {
        const res = await Ring.list();
        const items = (res && res.ringtones) || [];
        return base.concat(items);
      } catch (e) { /* fall through */ }
    }
    return base.concat([{ title: 'Classic beep', uri: 'beep' }]);
  }
  async function playSound(uri) {           // short preview
    if (Ring && Ring.play) { try { await Ring.play({ uri: uri || '', loop: false }); return; } catch (e) {} }
    beep(false);
  }
  async function loopSound(uri) {           // ring until stopped
    if (Ring && Ring.play) { try { await Ring.play({ uri: uri || '', loop: true }); return; } catch (e) {} }
    beep(true);
  }
  async function stopSound() {
    if (Ring && Ring.stop) { try { await Ring.stop(); } catch (e) {} }
    stopBeep();
  }

  /* ---------- storage ---------- */
  async function load() {
    if (Prefs) { try { const { value } = await Prefs.get({ key: 'clayclock' }); return value ? JSON.parse(value) : null; } catch (e) {} }
    try { return JSON.parse(localStorage.getItem('clayclock') || 'null'); } catch (e) { return null; }
  }
  async function save(state) {
    const v = JSON.stringify(state);
    if (Prefs) { try { await Prefs.set({ key: 'clayclock', value: v }); return; } catch (e) {} }
    try { localStorage.setItem('clayclock', v); } catch (e) {}
  }

  /* ---------- notifications ---------- */
  async function requestPermissions() {
    if (!LN) return;
    try { await LN.requestPermissions(); } catch (e) {}
    try {
      await LN.createChannel({
        id: 'alarms', name: 'Alarms',
        description: 'Clock alarms', importance: 5,
        visibility: 1, vibration: true
      });
    } catch (e) {}
  }

  function nextFire(a, now) {
    if (a.mode === 'once' || a.mode === 'daily') {
      const c = new Date(now); c.setHours(a.h, a.m, 0, 0);
      if (c <= now) c.setDate(c.getDate() + 1);
      return c;
    }
    for (let i = 0; i < 8; i++) {
      const c = new Date(now); c.setDate(now.getDate() + i); c.setHours(a.h, a.m, 0, 0);
      if (a.days.includes(c.getDay()) && c > now) return c;
    }
    return null;
  }
  const nid = (id, k) => Math.abs((Number(id) * 16 + k) % 2000000000) || 1;

  async function scheduleAlarms(alarms) {
    if (!LN) return;
    try {
      const pending = await LN.getPending();
      if (pending && pending.notifications && pending.notifications.length)
        await LN.cancel({ notifications: pending.notifications.map(n => ({ id: n.id })) });
    } catch (e) {}

    const now = new Date();
    const list = [];
    for (const a of (alarms || [])) {
      if (!a.on) continue;
      const body = `${String(a.h).padStart(2, '0')}:${String(a.m).padStart(2, '0')}`;
      const base = {
        title: a.label || 'Alarm', body,
        channelId: 'alarms', smallIcon: 'ic_stat_alarm',
        extra: { alarmId: a.id }, ongoing: false
      };

      if (a.mode === 'once') {
        const at = nextFire(a, now);
        if (at) list.push({ ...base, id: nid(a.id, 0), schedule: { at, allowWhileIdle: true } });
      } else if (a.mode === 'daily') {
        list.push({ ...base, id: nid(a.id, 0), schedule: { on: { hour: a.h, minute: a.m }, allowWhileIdle: true, repeats: true } });
      } else if (a.mode === 'custom') {
        a.days.forEach((d, i) => list.push({
          ...base, id: nid(a.id, i),
          schedule: { on: { weekday: d + 1, hour: a.h, minute: a.m }, allowWhileIdle: true, repeats: true }
        }));
      }

      // "Keep ringing": extra one-shot rings for the upcoming occurrence
      if (a.rep) {
        const first = nextFire(a, now);
        if (first) for (let k = 1; k < a.times; k++) {
          list.push({ ...base, id: nid(a.id, 100 + k), schedule: { at: new Date(first.getTime() + k * a.every * 60000), allowWhileIdle: true } });
        }
      }
    }
    if (list.length) { try { await LN.schedule({ notifications: list }); } catch (e) { console.warn('schedule failed', e); } }
  }

  /* ---------- wire up ---------- */
  window.Native = {
    isNative,
    ready: Promise.resolve(),
    load, save,
    listRingtones, playSound, loopSound, stopSound,
    scheduleAlarms, requestPermissions
  };

  // status bar styling for the light theme
  if (Bar) {
    try { Bar.setOverlaysWebView({ overlay: false }); Bar.setStyle({ style: 'DARK' }); Bar.setBackgroundColor({ color: '#F3F0E9' }); } catch (e) {}
  }

  // tapping an alarm notification opens the in-app ringing screen
  if (LN) {
    LN.addListener('localNotificationActionPerformed', (e) => {
      const id = e && e.notification && e.notification.extra && e.notification.extra.alarmId;
      if (id != null && window.fireAlarmById) window.fireAlarmById(id);
    });
  }

  // reschedule whenever the app returns to the foreground
  if (AppP) {
    AppP.addListener('appStateChange', (st) => {
      if (st.isActive && window.rescheduleAll) window.rescheduleAll();
    });
  }
})();
