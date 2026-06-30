package com.clayclock.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

/**
 * Fired by AlarmManager at each alarm time. Posts a high-priority,
 * full-screen-intent notification so Android opens the in-app ringing screen
 * (even over the lock screen) and starts the alarm sound. When the app is
 * already in the foreground the JS layer handles the ring, so we stay quiet.
 */
public class AlarmReceiver extends BroadcastReceiver {

    static final String CHANNEL_FIRE = "alarm_fire";

    @Override
    public void onReceive(Context context, Intent intent) {
        Context ctx = context.getApplicationContext();
        String action = intent.getAction();

        // The "rings in N minutes" reminder fired -> post the heads-up notification.
        if (AlarmScheduler.REMINDER_ACTION.equals(action)) {
            long at = intent.getLongExtra("at", 0L);
            AlarmScheduler.postReminder(ctx, at, intent.getIntExtra("hour", 0),
                    intent.getIntExtra("minute", 0), intent.getStringExtra("label"),
                    intent.getLongExtra("id", 0L));
            return;
        }
        // User swiped the reminder away -> remember it so re-arming the alarms
        // (which happens on every app foreground) doesn't show it again, then
        // line up the reminder for the next alarm.
        if (AlarmScheduler.REMINDER_DISMISS_ACTION.equals(action)) {
            AlarmScheduler.markReminderDismissed(ctx, intent.getLongExtra("at", 0L));
            AlarmScheduler.scheduleReminder(ctx, 0L);
            return;
        }
        // User tapped "Skip next" on the reminder -> skip just this run, keep the
        // alarm on. applySkip re-arms to the following occurrence and clears the
        // reminder; the next alarm's reminder is lined up from skipUntil = at.
        if (AlarmScheduler.REMINDER_SKIP_ACTION.equals(action)) {
            long at = intent.getLongExtra("at", 0L);
            AlarmScheduler.applySkip(ctx, intent.getLongExtra("id", -1L), at);
            AlarmScheduler.scheduleReminder(ctx, at);
            return;
        }

        // User tapped "Dismiss" on the ringing notification -> stop the sound and
        // clear this alarm's notification + remaining keep-ringing repeats.
        if (AlarmScheduler.ACTION_DISMISS.equals(action)) {
            AlarmScheduler.dismissNative(ctx, intent.getLongExtra("id", -1L));
            return;
        }

        long id = intent.getLongExtra("id", 1L);
        int hour = intent.getIntExtra("hour", 0);
        int minute = intent.getIntExtra("minute", 0);
        String label = intent.getStringExtra("label");
        String soundUri = intent.getStringExtra("soundUri");
        String mode = intent.getStringExtra("mode");
        int[] days = intent.getIntArrayExtra("days");
        boolean rep = intent.getBooleanExtra("rep", false);
        int every = intent.getIntExtra("every", 10);
        int times = intent.getIntExtra("times", 1);
        boolean isExtra = intent.getBooleanExtra("isExtra", false);

        // Always ring through the dedicated full-screen AlarmActivity — whether the
        // app is open or not — so the ring is one consistent "separate screen".
        ringNow(ctx, id, label, soundUri, hour, minute);

        if (!isExtra) {
            long now = System.currentTimeMillis();
            // A "once" alarm has now rung — record it so it isn't re-armed for the
            // next day, and the web layer flips it off when next in the foreground.
            if ("once".equals(mode)) AlarmScheduler.markOnceFired(ctx, id);
            // this alarm's pre-alarm reminder has done its job: clear it and line
            // up the reminder for whatever alarm is next.
            AlarmScheduler.cancelNotif(ctx, AlarmScheduler.REMINDER_NOTIF);
            AlarmScheduler.scheduleReminder(ctx, now);
            // schedule the "keep ringing" extra rings for this occurrence
            if (rep && times > 1) {
                for (int k = 1; k < times && k <= AlarmScheduler.MAX_TIMES; k++) {
                    long et = now + (long) k * every * 60000L;
                    AlarmScheduler.armOne(ctx, AlarmScheduler.reqExtra(id, k), et,
                            AlarmScheduler.fireIntent(ctx, id, hour, minute, label, soundUri, mode, days, false, every, times, true));
                }
            }
            // re-arm the next occurrence of recurring alarms so they keep working
            // without needing the app to be reopened
            if ("daily".equals(mode) || "custom".equals(mode)) {
                long next = AlarmScheduler.nextFire(now + 60000L, hour, minute, mode, days);
                if (next > 0) {
                    AlarmScheduler.armOne(ctx, AlarmScheduler.reqBase(id), next,
                            AlarmScheduler.fireIntent(ctx, id, hour, minute, label, soundUri, mode, days, rep, every, times, false));
                }
            }
        }
    }

    private void ringNow(Context ctx, long id, String label, String soundUri, int hour, int minute) {
        createChannel(ctx);

        // The full-screen ring is a dedicated native Activity so it takes over the
        // screen reliably — even unlocked and over another app — instead of being
        // demoted to a heads-up notification like a WebView launch can be.
        Intent open = new Intent(ctx, AlarmActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP
                | Intent.FLAG_ACTIVITY_NO_USER_ACTION);
        open.putExtra("alarmId", id);
        open.putExtra("label", label);
        open.putExtra("hour", hour);
        open.putExtra("minute", minute);
        PendingIntent pi = PendingIntent.getActivity(ctx, AlarmScheduler.reqBase(id), open, AlarmScheduler.piFlags());

        // "Dismiss" action: stop the sound straight from the notification.
        Intent stop = new Intent(ctx, AlarmReceiver.class);
        stop.setAction(AlarmScheduler.ACTION_DISMISS);
        stop.putExtra("id", id);
        PendingIntent stopPi = PendingIntent.getBroadcast(
                ctx, AlarmScheduler.reqBase(id) + 13, stop, AlarmScheduler.piFlags());

        String title = (label == null || label.isEmpty()) ? "Alarm" : label;
        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CHANNEL_FIRE)
                .setSmallIcon(R.drawable.ic_stat_alarm)
                .setContentTitle(title)
                .setContentText("Alarm")
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setAutoCancel(true)
                .setContentIntent(pi)
                .setFullScreenIntent(pi, true)
                .addAction(R.drawable.ic_stat_alarm, "Dismiss", stopPi);

        try { NotificationManagerCompat.from(ctx).notify(AlarmScheduler.reqBase(id), b.build()); }
        catch (Exception ignored) {}

        // Also try to launch the ringing screen directly. This is what makes it
        // take over even while another app is in use / the phone is locked
        // (works when "Display over other apps" is granted, and always on lock).
        try { ctx.startActivity(open); } catch (Exception ignored) {}

        AlarmAudio.play(ctx, soundUri, true);
    }

    private void createChannel(Context ctx) {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            NotificationChannel ch = new NotificationChannel(CHANNEL_FIRE, "Alarm ringing", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("A ringing alarm");
            ch.setSound(null, null);   // we play the chosen ringtone ourselves via AlarmAudio
            ch.enableVibration(true);
            ch.setVibrationPattern(new long[]{0, 600, 400, 600, 400, 600});
            ch.setBypassDnd(true);
            ch.setLockscreenVisibility(android.app.Notification.VISIBILITY_PUBLIC);
            nm.createNotificationChannel(ch);
        }
    }
}
