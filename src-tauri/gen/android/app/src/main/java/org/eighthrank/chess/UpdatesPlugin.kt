package org.eighthrank.chess

import android.app.Activity
import android.os.Build
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

/** Android supplies only the install source. Rust checks the same release for both packages. */
@TauriPlugin
class UpdatesPlugin(private val host: Activity) : Plugin(host) {
    @Command
    fun installer(invoke: Invoke) {
        val manager = host.packageManager
        val source = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            manager.getInstallSourceInfo(host.packageName).installingPackageName
        } else {
            @Suppress("DEPRECATION")
            manager.getInstallerPackageName(host.packageName)
        }
        invoke.resolveObject(source.orEmpty())
    }
}
