/* =====================================================================
   Clock — native bridge (Capacitor)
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
  const Haptics = P.Haptics;          // @capacitor/haptics
  const Alarm = P.AlarmScheduler;     // custom plugin (AlarmScheduler.java)
  const REMINDER_BASE = 1900000000;   // notification id range reserved for reminders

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

  /* ---------- storage ----------
     Always mirror to BOTH Preferences (survives WebView cache clears) and
     localStorage. On load, prefer whichever actually has data so the two
     stores can never disagree and silently "lose" changes. */
  async function load() {
    let fromPrefs = null;
    if (Prefs) { try { const { value } = await Prefs.get({ key: 'clayclock' }); if (value) fromPrefs = JSON.parse(value); } catch (e) {} }
    if (fromPrefs) return fromPrefs;
    try { return JSON.parse(localStorage.getItem('clayclock') || 'null'); } catch (e) { return null; }
  }
  async function save(state) {
    const v = JSON.stringify(state);
    try { localStorage.setItem('clayclock', v); } catch (e) {}
    if (Prefs) { try { await Prefs.set({ key: 'clayclock', value: v }); } catch (e) {} }
  }

  /* ---------- notifications ---------- */
  async function requestPermissions() {
    if (LN) {
      try { await LN.requestPermissions(); } catch (e) {}
      try {
        await LN.createChannel({
          id: 'alarms', name: 'Alarms',
          description: 'Clock alarms', importance: 5,
          visibility: 1, vibration: true
        });
      } catch (e) {}
    }
    // overlay + exact-alarm access so the ringing screen can appear over other apps
    if (Alarm && Alarm.requestReliableAlarms) { try { await Alarm.requestReliableAlarms(); } catch (e) {} }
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
    // The actual ringing is driven by exact AlarmManager alarms (full-screen,
    // works when the app is closed). Fall back to plain notifications only if
    // the native plugin isn't available (e.g. an older build).
    if (Alarm && Alarm.arm) {
      try {
        await Alarm.arm({
          alarms: (alarms || []).filter(a => a.on).map(a => ({
            id: a.id, hour: a.h, minute: a.m, mode: a.mode,
            days: a.days || [], rep: !!a.rep, every: a.every || 10, times: a.times || 1,
            label: a.label || '', soundUri: (a.sound && a.sound.uri) || ''
          }))
        });
      } catch (e) { console.warn('arm failed', e); }
      // clear any ring notifications left pending by an older notification-based build
      if (LN) {
        try {
          const pending = await LN.getPending();
          const stale = ((pending && pending.notifications) || []).map(n => ({ id: n.id }));
          if (stale.length) await LN.cancel({ notifications: stale });
        } catch (e) {}
      }
    } else {
      await scheduleViaNotifications(alarms);
    }
  }

  // Fallback: schedule the ring itself as notifications (no full-screen).
  async function scheduleViaNotifications(alarms) {
    if (!LN) return;
    const now = new Date();
    const list = [];
    for (const a of (alarms || [])) {
      if (!a.on) continue;
      const body = `${String(a.h).padStart(2, '0')}:${String(a.m).padStart(2, '0')}`;
      const base = { title: a.label || 'Alarm', body, channelId: 'alarms', smallIcon: 'ic_stat_alarm', extra: { alarmId: a.id }, ongoing: false };
      if (a.mode === 'once') {
        const at = nextFire(a, now);
        if (at) list.push({ ...base, id: nid(a.id, 0), schedule: { at, allowWhileIdle: true } });
      } else if (a.mode === 'daily') {
        list.push({ ...base, id: nid(a.id, 0), schedule: { on: { hour: a.h, minute: a.m }, allowWhileIdle: true, repeats: true } });
      } else if (a.mode === 'custom') {
        a.days.forEach((d, i) => list.push({ ...base, id: nid(a.id, i), schedule: { on: { weekday: d + 1, hour: a.h, minute: a.m }, allowWhileIdle: true, repeats: true } }));
      }
      if (a.rep) {
        const first = nextFire(a, now);
        if (first) for (let k = 1; k < a.times; k++) list.push({ ...base, id: nid(a.id, 100 + k), schedule: { at: new Date(first.getTime() + k * a.every * 60000), allowWhileIdle: true } });
      }
    }
    try {
      const pending = await LN.getPending();
      const old = ((pending && pending.notifications) || []).filter(n => n.id < REMINDER_BASE).map(n => ({ id: n.id }));
      if (old.length) await LN.cancel({ notifications: old });
    } catch (e) {}
    if (list.length) { try { await LN.schedule({ notifications: list }); } catch (e) {} }
  }

  async function dismissAlarm(id) {
    if (Alarm && Alarm.dismiss) { try { await Alarm.dismiss({ id }); } catch (e) {} }
  }
  async function consumePendingRing() {
    if (Alarm && Alarm.consumePending) {
      try { const r = await Alarm.consumePending(); return (r && r.id != null) ? r.id : -1; } catch (e) {}
    }
    return -1;
  }

  /* ---------- one-time skip (skip just the next run of a recurring alarm) ---------- */
  async function skipNext(id, at) {        // returns the skipped fire-time (ms) or 0
    if (Alarm && Alarm.skipNext) { try { const r = await Alarm.skipNext({ id, at: at || 0 }); return (r && r.at) ? r.at : 0; } catch (e) {} }
    return 0;
  }
  async function clearSkip(id) {
    if (Alarm && Alarm.clearSkip) { try { await Alarm.clearSkip({ id }); } catch (e) {} }
  }
  async function getSkips() {               // [{ id, at }]
    if (Alarm && Alarm.getSkips) { try { const r = await Alarm.getSkips(); return (r && r.skips) || []; } catch (e) {} }
    return [];
  }
  async function consumeFiredOnce() {       // ids of "once" alarms that rang while closed
    if (Alarm && Alarm.consumeFiredOnce) { try { const r = await Alarm.consumeFiredOnce(); return (r && r.ids) || []; } catch (e) {} }
    return [];
  }

  /* ---------- haptic detent for the wheel pickers ---------- */
  function tick() {
    if (!Haptics) return;
    try { Haptics.selectionChanged(); }
    catch (e) { try { Haptics.impact({ style: 'LIGHT' }); } catch (e2) {} }
  }

  /* ---------- wire up ---------- */
  window.Native = {
    isNative,
    ready: Promise.resolve(),
    load, save,
    listRingtones, playSound, loopSound, stopSound,
    scheduleAlarms, requestPermissions, tick,
    dismissAlarm, consumePendingRing,
    skipNext, clearSkip, getSkips, consumeFiredOnce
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

  // reschedule on resume; flush unsaved state when leaving the foreground
  if (AppP) {
    AppP.addListener('appStateChange', (st) => {
      if (st.isActive) { if (window.rescheduleAll) window.rescheduleAll(); }
      else if (window.flushSave) window.flushSave();
    });
    AppP.addListener('pause', () => { if (window.flushSave) window.flushSave(); });
  }
})();
