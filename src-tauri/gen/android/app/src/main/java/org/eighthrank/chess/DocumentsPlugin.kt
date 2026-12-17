package org.eighthrank.chess

import android.app.Activity
import android.content.Intent
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@InvokeArg
class GameFile { lateinit var text: String }

/** A single file picked by the player. Never request access to their storage. */
@TauriPlugin
class DocumentsPlugin(private val host: Activity) : Plugin(host) {
    @Command
    fun save(invoke: Invoke) = pick(invoke, Intent(Intent.ACTION_CREATE_DOCUMENT)
        .setType("application/x-chess-pgn").putExtra(Intent.EXTRA_TITLE, "8th-Rank.pgn"), "saved")

    @Command
    fun load(invoke: Invoke) = pick(invoke, Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*"), "loaded")

    private fun pick(invoke: Invoke, intent: Intent, callback: String) {
        host.runOnUiThread {
            try {
                startActivityForResult(invoke, intent.addCategory(Intent.CATEGORY_OPENABLE), callback)
            } catch (_: Exception) {
                invoke.reject("No file picker is available.")
            }
        }
    }

    @ActivityCallback
    fun saved(invoke: Invoke, result: ActivityResult) {
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) return invoke.resolveObject(false)
        Thread {
            try {
                val pgn = invoke.parseArgs(GameFile::class.java).text
                checkNotNull(host.contentResolver.openOutputStream(uri, "wt")).use { it.write(pgn.toByteArray()) }
                invoke.resolveObject(true)
            } catch (_: Exception) { invoke.reject("Could not write the game.") }
        }.start()
    }

    @ActivityCallback
    fun loaded(invoke: Invoke, result: ActivityResult) {
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) return invoke.resolveObject("")
        Thread {
            try {
                val bytes = checkNotNull(host.contentResolver.openInputStream(uri)).use { input ->
                    val file = java.io.ByteArrayOutputStream()
                    val buffer = ByteArray(8192)
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        require(file.size() + count <= 1024 * 1024)
                        file.write(buffer, 0, count)
                    }
                    file.toByteArray()
                }
                invoke.resolveObject(bytes.decodeToString(throwOnInvalidSequence = true).removePrefix("\uFEFF"))
            } catch (_: Exception) { invoke.reject("Choose a UTF-8 game under 1 MB.") }
        }.start()
    }
}
