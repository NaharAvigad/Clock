package com.clayclock.app;

import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(RingtonePlugin.class);
        registerPlugin(AlarmScheduler.class);
        super.onCreate(savedInstanceState);
        showWhenLocked();
        handleRingIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleRingIntent(intent);
    }

    @Override
    public void onResume() {
        super.onResume();
        AppState.isForeground = true;
    }

    @Override
    public void onPause() {
        super.onPause();
        AppState.isForeground = false;
    }

    /** Allow the ringing screen to appear over the lock screen and wake the display. */
    private void showWhenLocked() {
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(
                    WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                            | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                            | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        }
    }

    /** A full-screen alarm intent launched us — hand the alarm id to the web layer. */
    private void handleRingIntent(Intent intent) {
        if (intent == null || !intent.getBooleanExtra("ring", false)) return;
        long id = intent.getLongExtra("alarmId", -1L);
        AlarmScheduler.pendingRingId = id;
        // If the web layer is already running, fire immediately; on a cold start
        // boot() will pick it up via consumePending().
        try {
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().post(() ->
                        getBridge().eval("window.__consumeNativeRing && window.__consumeNativeRing()", null));
            }
        } catch (Exception ignored) {}
    }
}
