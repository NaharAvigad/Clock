package com.clayclock.app;

/** Tiny shared flag so the alarm receiver knows whether the app is in the
 *  foreground. When it is, the in-app ringing screen (JS) handles the alarm,
 *  so the receiver stays silent to avoid a double ring. */
public final class AppState {
    public static volatile boolean isForeground = false;
    private AppState() {}
}
