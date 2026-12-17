package org.eighthrank.chess

import android.Manifest
import android.app.Activity
import android.os.Handler
import android.os.Looper
import androidx.appcompat.app.AppCompatActivity
import app.tauri.PermissionState
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@InvokeArg
class MoveWords {
    lateinit var text: String
}

/** Only an online call can request the microphone. Blindfold uses speech output only. */
@TauriPlugin(permissions = [Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "mic")])
class VoicePlugin(host: Activity) : Plugin(host) {
    private val main = Handler(Looper.getMainLooper())
    private val speaker = MoveSpeaker(host.applicationContext)

    @Command
    fun callPermission(invoke: Invoke) {
        main.post {
            if (getPermissionState("mic") == PermissionState.GRANTED) invoke.resolve()
            else requestPermissionForAlias("mic", invoke, "callPermissionResult")
        }
    }

    @PermissionCallback
    fun callPermissionResult(invoke: Invoke) {
        if (getPermissionState("mic") == PermissionState.GRANTED) invoke.resolve()
        else invoke.reject("Microphone permission is required to talk.")
    }

    @Command
    fun speakMove(invoke: Invoke) {
        val text = invoke.parseArgs(MoveWords::class.java).text
        main.post { speaker.read(text, invoke) }
    }

    @Command
    fun stopSpeaking(invoke: Invoke) {
        main.post {
            speaker.close()
            invoke.resolve()
        }
    }

    override fun onPause(activity: AppCompatActivity) {
        speaker.close()
    }

    override fun onDestroy(activity: AppCompatActivity) {
        speaker.close()
    }
}
