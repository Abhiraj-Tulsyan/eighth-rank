package org.eighthrank.chess

import android.app.Activity
import android.content.Intent
import android.net.Uri
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import com.google.android.play.core.appupdate.AppUpdateInfo
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.UpdateAvailability

/** Only Play can verify ownership and replace an installed Play build. */
@TauriPlugin
class UpdatesPlugin(private val host: Activity) : Plugin(host) {
    private val manager by lazy { AppUpdateManagerFactory.create(host) }
    private var inProgress = false

    @Command
    fun check(invoke: Invoke) = query(invoke, false)

    @Command
    fun install(invoke: Invoke) = query(invoke, true)

    private fun query(invoke: Invoke, install: Boolean) {
        if (BuildConfig.DEBUG) return invoke.resolveObject("preview")
        manager.appUpdateInfo.addOnSuccessListener { info ->
            when (info.updateAvailability()) {
                UpdateAvailability.UPDATE_NOT_AVAILABLE -> invoke.resolveObject("current")
                UpdateAvailability.UPDATE_AVAILABLE,
                UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS ->
                    if (install) start(info, invoke) else invoke.resolveObject("available")
                else -> invoke.reject("Google Play could not check for updates.")
            }
        }.addOnFailureListener { invoke.reject("Google Play could not check for updates.") }
    }

    private fun start(info: AppUpdateInfo, request: Invoke?) {
        if (inProgress) {
            request?.resolveObject("available")
            return
        }
        if (!info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE)) {
            if (request != null) {
                try {
                    val uri = Uri.parse("https://play.google.com/store/apps/details?id=" + host.packageName)
                    host.startActivity(Intent(Intent.ACTION_VIEW, uri))
                    request.resolveObject("available")
                } catch (_: Exception) {
                    request.reject("Open Google Play to update.")
                }
            }
            return
        }
        inProgress = true
        val options = AppUpdateOptions.newBuilder(AppUpdateType.IMMEDIATE).build()
        manager.startUpdateFlow(info, host, options).addOnCompleteListener {
            inProgress = false
            if (it.isSuccessful) request?.resolveObject("available")
            else request?.reject("Open Google Play to update.")
        }
    }

    override fun onResume(activity: AppCompatActivity) {
        if (BuildConfig.DEBUG || inProgress) return
        manager.appUpdateInfo.addOnSuccessListener {
            if (it.updateAvailability() == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS)
                start(it, null)
        }
    }
}
