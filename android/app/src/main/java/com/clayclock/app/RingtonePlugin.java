package com.clayclock.app;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Exposes the phone's built-in ringtones / alarm sounds to the web layer and
 * plays them through a MediaPlayer routed to the ALARM audio stream.
 *
 * JS usage (via Capacitor.Plugins.Ringtone):
 *   Ringtone.list()                       -> { ringtones: [{ title, uri }] }
 *   Ringtone.play({ uri, loop })          -> plays one sound (uri "" = default alarm)
 *   Ringtone.stop()
 */
@CapacitorPlugin(name = "Ringtone")
public class RingtonePlugin extends Plugin {

    private MediaPlayer player;

    @PluginMethod
    public void list(PluginCall call) {
        List<JSONObject> items = new ArrayList<>();
        // Alarm sounds first, then ringtones, then notification tones.
        collect(items, RingtoneManager.TYPE_ALARM);
        collect(items, RingtoneManager.TYPE_RINGTONE);
        collect(items, RingtoneManager.TYPE_NOTIFICATION);

        JSArray arr = new JSArray();
        for (JSONObject o : items) arr.put(o);

        JSObject ret = new JSObject();
        ret.put("ringtones", arr);
        call.resolve(ret);
    }

    private void collect(List<JSONObject> out, int type) {
        try {
            RingtoneManager mgr = new RingtoneManager(getContext());
            mgr.setType(type);
            android.database.Cursor cursor = mgr.getCursor();
            while (cursor.moveToNext()) {
                String title = cursor.getString(RingtoneManager.TITLE_COLUMN_INDEX);
                Uri uri = mgr.getRingtoneUri(cursor.getPosition());
                if (title == null || uri == null) continue;
                String s = uri.toString();
                // avoid duplicates across categories
                boolean dup = false;
                for (JSONObject o : out) { if (s.equals(o.optString("uri"))) { dup = true; break; } }
                if (dup) continue;
                JSONObject o = new JSONObject();
                o.put("title", title);
                o.put("uri", s);
                out.add(o);
            }
        } catch (Exception ignored) {}
    }

    @PluginMethod
    public void play(PluginCall call) {
        String uriStr = call.getString("uri", "");
        boolean loop = Boolean.TRUE.equals(call.getBoolean("loop", false));
        stopPlayer();

        Uri uri;
        if (uriStr == null || uriStr.isEmpty() || "beep".equals(uriStr)) {
            uri = RingtoneManager.getActualDefaultRingtoneUri(getContext(), RingtoneManager.TYPE_ALARM);
            if (uri == null) uri = RingtoneManager.getActualDefaultRingtoneUri(getContext(), RingtoneManager.TYPE_RINGTONE);
        } else {
            uri = Uri.parse(uriStr);
        }
        if (uri == null) { call.resolve(); return; }

        try {
            Context ctx = getContext();
            player = new MediaPlayer();
            player.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build());
            player.setDataSource(ctx, uri);
            player.setLooping(loop);
            player.setOnPreparedListener(MediaPlayer::start);
            player.prepareAsync();
        } catch (Exception e) {
            stopPlayer();
        }
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        stopPlayer();
        call.resolve();
    }

    private void stopPlayer() {
        if (player != null) {
            try { if (player.isPlaying()) player.stop(); } catch (Exception ignored) {}
            try { player.release(); } catch (Exception ignored) {}
            player = null;
        }
    }

    @Override
    protected void handleOnDestroy() {
        stopPlayer();
        super.handleOnDestroy();
    }
}
