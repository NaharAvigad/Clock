package com.clayclock.app;

import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Calendar;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Schedules exact alarms with AlarmManager so they fire even when the app is
 * closed. Each alarm fires an AlarmReceiver broadcast which posts a
 * full-screen-intent notification that opens the in-app ringing screen.
 *
 * JS usage (via Capacitor.Plugins.AlarmScheduler):
 *   arm({ alarms: [{id,hour,minute,mode,days,rep,every,times,label,soundUri}] })
 *   dismiss({ id })          -> stop sound, clear notification & repeats for one alarm
 *   consumePending()         -> { id } the alarm id that launched the app (or -1)
 */
@CapacitorPlugin(name = "AlarmScheduler")
public class AlarmScheduler extends Plugin {

    static final int MAX_TIMES = 12;
    static final String PREFS = "clayclock_alarms";
    static final String ACTION = "com.clayclock.app.ALARM_FIRE.";
    /** "Dismiss" action on the ringing notification. */
    static final String ACTION_DISMISS = "com.clayclock.app.ALARM_DISMISS";

    /** Set by MainActivity when a full-screen alarm intent launches the app. */
    public static volatile long pendingRingId = -1L;

    /* ---- pre-alarm reminder ("rings in N minutes") ---- */
    static final String REMINDER_ACTION = "com.clayclock.app.REMINDER_FIRE";
    static final String REMINDER_DISMISS_ACTION = "com.clayclock.app.REMINDER_DISMISS";
    static final String CHANNEL_REMINDER = "alarm_reminder";
    static final int REMINDER_REQ = 990001;
    static final int REMINDER_DISMISS_REQ = 990002;
    static final int REMINDER_NOTIF = 990003;
    static final long REMINDER_WINDOW_MS = 30L * 60L * 1000L;   // show up to 30 min before

    /* ---------------- plugin methods ---------------- */

    @PluginMethod
    public void arm(PluginCall call) {
        Context ctx = getContext().getApplicationContext();
        JSArray arr = call.getArray("alarms");
        List<JSONObject> list = new ArrayList<>();
        if (arr != null) {
            try { for (int i = 0; i < arr.length(); i++) list.add(arr.getJSONObject(i)); }
            catch (JSONException ignored) {}
        }

        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        Set<Long> ids = new HashSet<>();
        for (String s : sp.getStringSet("ids", new HashSet<>())) {
            try { ids.add(Long.parseLong(s)); } catch (Exception ignored) {}
        }
        for (JSONObject o : list) ids.add(o.optLong("id"));

        // cancel every alarm we might have armed before (base + repeat one-shots)
        for (long id : ids) {
            cancelReq(ctx, reqBase(id), cancelIntent(ctx, id, false));
            for (int k = 1; k <= MAX_TIMES; k++) cancelReq(ctx, reqExtra(id, k), cancelIntent(ctx, id, true));
        }

        // (re)arm the enabled alarms
        Set<String> store = new HashSet<>();
        long now = System.currentTimeMillis();
        for (JSONObject o : list) {
            long id = o.optLong("id");
            store.add(String.valueOf(id));
            int hour = o.optInt("hour"), minute = o.optInt("minute");
            String mode = o.optString("mode", "once");
            String label = o.optString("label", "");
            String soundUri = o.optString("soundUri", "");
            boolean rep = o.optBoolean("rep", false);
            int every = o.optInt("every", 10), times = o.optInt("times", 1);
            int[] days = toIntArray(o.optJSONArray("days"));

            long at = nextFire(now, hour, minute, mode, days);
            if (at <= 0) continue;
            armOne(ctx, reqBase(id), at, fireIntent(ctx, id, hour, minute, label, soundUri, mode, days, rep, every, times, false));
            if (rep && times > 1) {
                for (int k = 1; k < times && k <= MAX_TIMES; k++) {
                    long et = at + (long) k * every * 60000L;
                    armOne(ctx, reqExtra(id, k), et, fireIntent(ctx, id, hour, minute, label, soundUri, mode, days, false, every, times, true));
                }
            }
        }
        sp.edit().putStringSet("ids", store).putString("alarms_json", new JSONArray(list).toString()).apply();
        scheduleReminder(ctx, 0L);
        call.resolve();
    }

    @PluginMethod
    public void dismiss(PluginCall call) {
        Context ctx = getContext().getApplicationContext();
        long id = (long) (double) call.getDouble("id", -1.0);
        dismissNative(ctx, id);
        call.resolve();
    }

    /** Stop the sound, clear the ringing notification and cancel any remaining
     *  keep-ringing repeats for one alarm. Shared by the JS dismiss() call and
     *  the notification's "Dismiss" action. */
    static void dismissNative(Context ctx, long id) {
        AlarmAudio.stop();
        cancelNotif(ctx, reqBase(id));
        for (int k = 1; k <= MAX_TIMES; k++) cancelReq(ctx, reqExtra(id, k), cancelIntent(ctx, id, true));
    }

    @PluginMethod
    public void consumePending(PluginCall call) {
        JSObject r = new JSObject();
        r.put("id", pendingRingId);
        pendingRingId = -1L;
        call.resolve(r);
    }

    /** Guide the user through the permissions a full-screen alarm needs:
     *  "Display over other apps" (so the ringing screen can take over even while
     *  another app is open, not just on the lock screen), the Android 14+
     *  full-screen-intent grant, and exact-alarm scheduling. We open at most one
     *  settings page per call and only while the permission is still missing, so
     *  setup advances step-by-step across launches and stops once all are granted. */
    @PluginMethod
    public void requestReliableAlarms(PluginCall call) {
        Context ctx = getContext();
        try {
            // 1. Display over other apps — full-screen ring while a different app is open.
            if (Build.VERSION.SDK_INT >= 23 && !Settings.canDrawOverlays(ctx)) {
                openSettings(ctx, new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                        Uri.parse("package:" + ctx.getPackageName())));
                call.resolve();
                return;
            }
            // 2. Full-screen intent (Android 14+).
            if (Build.VERSION.SDK_INT >= 34) {
                NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null && !nm.canUseFullScreenIntent()) {
                    openSettings(ctx, new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT,
                            Uri.parse("package:" + ctx.getPackageName())));
                    call.resolve();
                    return;
                }
            }
            // 3. Exact alarm scheduling (Android 12+).
            if (Build.VERSION.SDK_INT >= 31) {
                AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
                if (am != null && !am.canScheduleExactAlarms()) {
                    openSettings(ctx, new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                            Uri.parse("package:" + ctx.getPackageName())));
                }
            }
        } catch (Exception ignored) {}
        call.resolve();
    }

    private static void openSettings(Context ctx, Intent i) {
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try { ctx.startActivity(i); } catch (Exception ignored) {}
    }

    /* ---------------- shared static helpers (used by AlarmReceiver too) ---------------- */

    static int piFlags() {
        int f = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) f |= PendingIntent.FLAG_IMMUTABLE;
        return f;
    }

    static int reqBase(long id) { return (int) (Math.abs(id) % 1000000L) * 16; }
    static int reqExtra(long id, int k) { return reqBase(id) + k; }

    static Intent fireIntent(Context ctx, long id, int hour, int minute, String label, String soundUri,
                             String mode, int[] days, boolean rep, int every, int times, boolean isExtra) {
        Intent i = new Intent(ctx, AlarmReceiver.class);
        i.setAction(ACTION + id + (isExtra ? ".x" : ""));
        i.putExtra("id", id);
        i.putExtra("hour", hour);
        i.putExtra("minute", minute);
        i.putExtra("label", label);
        i.putExtra("soundUri", soundUri);
        i.putExtra("mode", mode);
        i.putExtra("days", days);
        i.putExtra("rep", rep);
        i.putExtra("every", every);
        i.putExtra("times", times);
        i.putExtra("isExtra", isExtra);
        return i;
    }

    static Intent cancelIntent(Context ctx, long id, boolean isExtra) {
        Intent i = new Intent(ctx, AlarmReceiver.class);
        i.setAction(ACTION + id + (isExtra ? ".x" : ""));
        return i;
    }

    static void armOne(Context ctx, int reqCode, long triggerAt, Intent fire) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        PendingIntent pi = PendingIntent.getBroadcast(ctx, reqCode, fire, piFlags());
        try {
            if (Build.VERSION.SDK_INT >= 23) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi);
            else am.setExact(AlarmManager.RTC_WAKEUP, triggerAt, pi);
        } catch (SecurityException e) {
            am.set(AlarmManager.RTC_WAKEUP, triggerAt, pi);
        }
    }

    static void cancelReq(Context ctx, int reqCode, Intent fire) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        PendingIntent pi = PendingIntent.getBroadcast(ctx, reqCode, fire, piFlags());
        if (am != null) am.cancel(pi);
        pi.cancel();
    }

    static long nextFire(long from, int hour, int minute, String mode, int[] days) {
        Calendar c = Calendar.getInstance();
        if (!"custom".equals(mode)) {
            c.setTimeInMillis(from);
            c.set(Calendar.HOUR_OF_DAY, hour);
            c.set(Calendar.MINUTE, minute);
            c.set(Calendar.SECOND, 0);
            c.set(Calendar.MILLISECOND, 0);
            if (c.getTimeInMillis() <= from) c.add(Calendar.DAY_OF_MONTH, 1);
            return c.getTimeInMillis();
        }
        if (days == null || days.length == 0) return -1;
        for (int i = 0; i < 8; i++) {
            c.setTimeInMillis(from);
            c.add(Calendar.DAY_OF_MONTH, i);
            c.set(Calendar.HOUR_OF_DAY, hour);
            c.set(Calendar.MINUTE, minute);
            c.set(Calendar.SECOND, 0);
            c.set(Calendar.MILLISECOND, 0);
            int dow = c.get(Calendar.DAY_OF_WEEK) - 1; // Calendar Sunday=1 -> JS Sunday=0
            if (contains(days, dow) && c.getTimeInMillis() > from) return c.getTimeInMillis();
        }
        return -1;
    }

    static boolean contains(int[] a, int v) {
        if (a == null) return false;
        for (int x : a) if (x == v) return true;
        return false;
    }

    static int[] toIntArray(JSONArray a) {
        if (a == null) return new int[0];
        int[] out = new int[a.length()];
        for (int i = 0; i < a.length(); i++) out[i] = a.optInt(i);
        return out;
    }

    /* ---------------- pre-alarm reminder ---------------- */

    static JSONArray loadAlarms(Context ctx) {
        try {
            String s = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("alarms_json", null);
            if (s != null) return new JSONArray(s);
        } catch (Exception ignored) {}
        return new JSONArray();
    }

    /**
     * Make sure exactly one reminder is queued for the alarm coming up soonest:
     * shown right away if it's already inside the 30-minute window, otherwise
     * scheduled for the moment the window opens. `skipUntil` lets a dismissed or
     * just-fired alarm be skipped so the *next* one is used instead.
     */
    static final String KEY_REMINDER_DISMISSED = "reminder_dismissed_at";

    /** Remember which alarm occurrence (identified by its fire time) had its
     *  reminder dismissed, so re-arming the alarms — which happens on every app
     *  foreground — doesn't pop the same reminder back up. */
    static void markReminderDismissed(Context ctx, long at) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit().putLong(KEY_REMINDER_DISMISSED, at).apply();
    }

    static void scheduleReminder(Context ctx, long skipUntil) {
        cancelReq(ctx, REMINDER_REQ, reminderIntent(ctx, 0, 0, 0, ""));
        long now = System.currentTimeMillis();
        long threshold = Math.max(now, skipUntil);
        long dismissedAt = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getLong(KEY_REMINDER_DISMISSED, 0L);

        JSONArray alarms = loadAlarms(ctx);
        long bestAt = Long.MAX_VALUE;
        int bH = 0, bM = 0;
        String bLabel = "";
        for (int i = 0; i < alarms.length(); i++) {
            JSONObject o = alarms.optJSONObject(i);
            if (o == null) continue;
            int hour = o.optInt("hour"), minute = o.optInt("minute");
            long at = nextFire(now, hour, minute, o.optString("mode", "once"), toIntArray(o.optJSONArray("days")));
            if (at <= 0 || at <= threshold) continue;
            if (at == dismissedAt) continue;   // its reminder was already dismissed
            if (at < bestAt) { bestAt = at; bH = hour; bM = minute; bLabel = o.optString("label", ""); }
        }
        if (bestAt == Long.MAX_VALUE) { cancelNotif(ctx, REMINDER_NOTIF); return; }

        long triggerAt = bestAt - REMINDER_WINDOW_MS;
        if (triggerAt <= now) {
            postReminder(ctx, bestAt, bH, bM, bLabel);       // already inside the window
        } else {
            cancelNotif(ctx, REMINDER_NOTIF);                // soonest is still > 30 min out
            armOne(ctx, REMINDER_REQ, triggerAt, reminderIntent(ctx, bestAt, bH, bM, bLabel));
        }
    }

    static Intent reminderIntent(Context ctx, long at, int hour, int minute, String label) {
        Intent i = new Intent(ctx, AlarmReceiver.class);
        i.setAction(REMINDER_ACTION);
        i.putExtra("at", at);
        i.putExtra("hour", hour);
        i.putExtra("minute", minute);
        i.putExtra("label", label);
        return i;
    }

    static void postReminder(Context ctx, long at, int hour, int minute, String label) {
        createReminderChannel(ctx);
        String time = String.format(java.util.Locale.US, "%02d:%02d", hour, minute);
        String title = (label == null || label.isEmpty()) ? "Upcoming alarm" : label;
        String text = "Rings at " + time;

        Intent open = new Intent(ctx, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent contentPi = PendingIntent.getActivity(ctx, REMINDER_REQ, open, piFlags());

        Intent del = new Intent(ctx, AlarmReceiver.class);
        del.setAction(REMINDER_DISMISS_ACTION);
        del.putExtra("at", at);
        PendingIntent delPi = PendingIntent.getBroadcast(ctx, REMINDER_DISMISS_REQ, del, piFlags());

        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CHANNEL_REMINDER)
                .setSmallIcon(R.drawable.ic_stat_alarm)
                .setContentTitle(title)
                .setContentText(text)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOnlyAlertOnce(true)
                .setAutoCancel(true)
                .setContentIntent(contentPi)
                .setDeleteIntent(delPi);
        try { NotificationManagerCompat.from(ctx).notify(REMINDER_NOTIF, b.build()); }
        catch (Exception ignored) {}
    }

    static void cancelNotif(Context ctx, int id) {
        try { NotificationManagerCompat.from(ctx).cancel(id); } catch (Exception ignored) {}
    }

    private static void createReminderChannel(Context ctx) {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            NotificationChannel ch = new NotificationChannel(CHANNEL_REMINDER, "Upcoming alarm",
                    NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("A heads-up before an alarm is due to ring");
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
    }
}
