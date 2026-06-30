package com.clayclock.app;

import android.animation.ObjectAnimator;
import android.animation.ValueAnimator;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.animation.LinearInterpolator;
import android.widget.TextView;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * Full-screen alarm ring shown when the app is NOT in the foreground. Launched
 * directly by {@link AlarmReceiver} (and as the notification's full-screen
 * intent), so the ring reliably takes over the screen — even while unlocked and
 * over another app — instead of being demoted to a heads-up notification.
 *
 * The alarm sound is already playing via the shared {@link AlarmAudio}, so this
 * screen only renders the UI and handles the swipe-up-to-stop gesture.
 */
public class AlarmActivity extends Activity {

    /** Swipe distance (in dp) needed to stop the alarm; mirrors the web overlay. */
    private static final float SWIPE_TRIGGER_DP = 90f;

    private long alarmId = -1L;
    private View content;
    private float startY = -1f;
    private float dragged = 0f;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        showWhenLocked();
        setContentView(R.layout.activity_alarm);
        bind(getIntent());

        content = findViewById(R.id.alarm_content);
        findViewById(R.id.alarm_root).setOnTouchListener(this::onTouch);
        animateChevron();
    }

    /** Arrow rises and fades, then resets to the start — matches the web ring. */
    private void animateChevron() {
        View ch = findViewById(R.id.alarm_chevron);
        if (ch == null) return;
        float d = getResources().getDisplayMetrics().density;
        ObjectAnimator move = ObjectAnimator.ofFloat(ch, "translationY", 12f * d, -24f * d);
        ObjectAnimator fade = ObjectAnimator.ofFloat(ch, "alpha", 0f, 1f, 1f, 0f);
        for (ObjectAnimator a : new ObjectAnimator[]{move, fade}) {
            a.setDuration(1600);
            a.setRepeatCount(ValueAnimator.INFINITE);
            a.setRepeatMode(ValueAnimator.RESTART);
            a.setInterpolator(new LinearInterpolator());
            a.start();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        bind(intent);   // a different alarm arrived while this screen is up
        if (content != null) { content.setTranslationY(0); content.setAlpha(1f); }
    }

    private void bind(Intent it) {
        alarmId = it.getLongExtra("alarmId", -1L);
        int hour = it.getIntExtra("hour", 0);
        int minute = it.getIntExtra("minute", 0);
        String label = it.getStringExtra("label");

        ((TextView) findViewById(R.id.alarm_time))
                .setText(String.format(Locale.US, "%02d:%02d", hour, minute));
        String datePattern = android.text.format.DateFormat.getBestDateTimePattern(Locale.getDefault(), "EEEEMMMMd");
        ((TextView) findViewById(R.id.alarm_date))
                .setText(new SimpleDateFormat(datePattern, Locale.getDefault()).format(new Date()));
        ((TextView) findViewById(R.id.alarm_label))
                .setText((label == null || label.isEmpty()) ? "Alarm" : label);

        // Replace the loud full-screen-intent notification (it shows as a heads-up
        // banner over this screen) with a quiet ongoing one that just offers Dismiss.
        AlarmScheduler.cancelNotif(getApplicationContext(), AlarmScheduler.reqBase(alarmId));
        AlarmScheduler.postQuietRing(getApplicationContext(), alarmId, label, hour, minute);
    }

    @SuppressLint("ClickableViewAccessibility")
    private boolean onTouch(View v, MotionEvent e) {
        switch (e.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                startY = e.getRawY();
                dragged = 0f;
                if (content != null) content.animate().cancel();
                return true;
            case MotionEvent.ACTION_MOVE:
                if (startY < 0) return true;
                dragged = Math.max(0f, startY - e.getRawY());
                if (content != null) {
                    content.setTranslationY(-dragged);
                    content.setAlpha(Math.max(0.1f, 1f - dragged / 320f));
                }
                return true;
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_CANCEL:
                float trigger = SWIPE_TRIGGER_DP * getResources().getDisplayMetrics().density;
                if (dragged >= trigger) dismiss();
                else resetKnob();
                startY = -1f;
                return true;
        }
        return false;
    }

    private void resetKnob() {
        if (content != null) content.animate().translationY(0).alpha(1f).setDuration(220).start();
    }

    private void dismiss() {
        // dismissNative stops the sound and clears the notification + repeats.
        AlarmScheduler.dismissNative(getApplicationContext(), alarmId);
        finish();
    }

    /** Require the swipe gesture — back shouldn't silently leave the sound playing. */
    @Override
    public void onBackPressed() { /* ignored */ }

    private void showWhenLocked() {
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
            KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
            if (km != null) km.requestDismissKeyguard(this, null);
        }
        getWindow().addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                        | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                        | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }
}
