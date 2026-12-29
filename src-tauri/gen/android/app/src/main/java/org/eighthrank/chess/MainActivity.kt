package org.eighthrank.chess

import android.os.Bundle
import android.view.View
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        android.system.Os.setenv("EIGHTH_RANK_BASE_APK", applicationInfo.sourceDir, true)
        android.system.Os.setenv("EIGHTH_RANK_NATIVE_LIBRARY_DIR", applicationInfo.nativeLibraryDir, true)
        android.system.Os.setenv("EIGHTH_RANK_ANDROID_VERSION", android.os.Build.VERSION.RELEASE, true)
        // Maia uses one thread: its library would keep one per core (startup_env.rs).
        android.system.Os.setenv("RTEN_NUM_THREADS", "1", true)
        if (BuildConfig.DEBUG) {
            androidx.appcompat.app.AppCompatDelegate.setDefaultNightMode(
                androidx.appcompat.app.AppCompatDelegate.MODE_NIGHT_NO
            )
        }
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        // Keep both system bars, display cutouts and the soft keyboard clear
        // of the board and its controls, even on edge-to-edge Android 16.
        val content = findViewById<View>(android.R.id.content)
        ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
            val safe = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
            )
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.requestApplyInsets(content)
    }
}
