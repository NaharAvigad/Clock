package com.clayclock.app;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;

/** A single process-wide MediaPlayer routed to the ALARM stream, shared by the
 *  RingtonePlugin (in-app ringing / previews) and the AlarmReceiver (alarms that
 *  fire while the app is closed) so the two can never play over each other. */
public final class AlarmAudio {
    private static MediaPlayer player;
    private static String activeUri;     // resolved uri currently loaded
    private static boolean activeLoop;   // whether it's looping
    private static boolean active;       // playback started / starting
    private AlarmAudio() {}

    /** Resolve "", "beep" and null to the default alarm/ringtone uri. */
    private static Uri resolve(Context ctx, String uriStr) {
        if (uriStr == null || uriStr.isEmpty() || "beep".equals(uriStr)) {
            Uri u = RingtoneManager.getActualDefaultRingtoneUri(ctx, RingtoneManager.TYPE_ALARM);
            if (u == null) u = RingtoneManager.getActualDefaultRingtoneUri(ctx, RingtoneManager.TYPE_RINGTONE);
            return u;
        }
        return Uri.parse(uriStr);
    }

    /** True while an alarm sound is (or is about to be) playing. */
    public static synchronized boolean isActive() { return active; }

    public static synchronized void play(Context context, String uriStr, boolean loop) {
        Context ctx = context.getApplicationContext();
        Uri uri = resolve(ctx, uriStr);
        if (uri == null) return;
        String key = uri.toString();

        // Already looping this exact sound? Keep it going so re-entering the app
        // through the notification doesn't restart (reset) the ring.
        if (active && loop && activeLoop && player != null && key.equals(activeUri)) return;

        stop();
        try {
            player = new MediaPlayer();
            player.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build());
            player.setDataSource(ctx, uri);
            player.setLooping(loop);
            player.setOnPreparedListener(MediaPlayer::start);
            player.prepareAsync();
            activeUri = key;
            activeLoop = loop;
            active = true;
        } catch (Exception e) {
            stop();
        }
    }

    public static synchronized void stop() {
        active = false;
        activeLoop = false;
        activeUri = null;
        if (player != null) {
            try { if (player.isPlaying()) player.stop(); } catch (Exception ignored) {}
            try { player.release(); } catch (Exception ignored) {}
            player = null;
        }
    }
}
