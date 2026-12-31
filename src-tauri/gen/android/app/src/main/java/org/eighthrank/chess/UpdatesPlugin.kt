package org.eighthrank.chess

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.content.pm.PackageInstaller.SessionParams
import android.os.Build
import android.util.Log
import android.view.WindowManager
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL

@InvokeArg
class NewVersion {
    /** The window's number for this update: Cancel names it. */
    var id = 0L
    lateinit var url: String
    lateinit var onProgress: Channel
}

@InvokeArg
class Cancelled {
    var id = 0L
}

/**
 * Android's part of an update: where this copy came from, and installing a newer APK over it.
 * Rust decides if there is one and gives its address. Android itself refuses a file that is
 * broken, older, or signed with another key, and keeps the installed copy and its data.
 */
@TauriPlugin
class UpdatesPlugin(private val host: Activity) : Plugin(host) {
    private var running: Download? = null
    /** Every update cancelled so far: Cancel can come before its download begins. */
    private val cancelled = mutableSetOf<Long>()
    private var visible = true
    /** Android's own question, until it is answered, and whether it still has to be shown. */
    private var question: Intent? = null
    private var unasked = false

    /**
     * When 8th Rank starts: a download that was cut off because the app ended left up to 200 MB. One that
     * Android has already goes on, as Android 11 closes the app while it asks.
     */
    override fun load(webView: WebView) {
        // Only once: later, a session that Android does not have yet is a download of this app.
        if (!BuildConfig.SELF_UPDATE || started) return
        started = true
        runCatching {
            val installer = host.packageManager.packageInstaller
            for (old in installer.mySessions) if (!old.isCommitted) installer.abandonSession(old.sessionId)
        }
    }

    @Command
    fun installer(invoke: Invoke) {
        // A managed build keeps its delivery route even after a restore or a sideload.
        if (BuildConfig.FDROID) return invoke.resolveObject("distribution:fdroid")
        if (!BuildConfig.SELF_UPDATE) return invoke.resolveObject("com.android.vending")
        val manager = host.packageManager
        val source = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            manager.getInstallSourceInfo(host.packageName).installingPackageName
        } else {
            @Suppress("DEPRECATION")
            manager.getInstallerPackageName(host.packageName)
        }
        invoke.resolveObject(source.orEmpty())
    }

    /** Answers only when it did not work: an update that did closes the app. */
    @Command
    fun install(invoke: Invoke) {
        // Google Play updates its own copies and allows no other way (app/build.gradle.kts).
        if (!BuildConfig.SELF_UPDATE) return refuse(invoke, "not in this copy", "failed")
        val version = invoke.parseArgs(NewVersion::class.java)
        if (version.id in cancelled) return refuse(invoke, "before the download began", "cancelled")
        running?.cancellation?.ask()
        running = Download(version, invoke).also { it.start() }
        host.runOnUiThread { host.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
    }

    @Command
    fun cancel(invoke: Invoke) {
        val id = invoke.parseArgs(Cancelled::class.java).id
        cancelled += id
        // Another update that began since goes on.
        running?.let { if (it.version.id == id) it.cancellation.ask() }
        invoke.resolve()
    }

    /** Again: Android closes its question without an answer when the app's icon is tapped. */
    @Command
    fun ask(invoke: Invoke) {
        question?.let(host::startActivity)
        invoke.resolve()
    }

    override fun onPause(activity: AppCompatActivity) {
        visible = false
    }

    override fun onResume(activity: AppCompatActivity) {
        visible = true
        show()
    }

    /** An app in the background may not open a screen: the question waits. */
    private fun show() {
        if (!visible || !unasked) return
        unasked = false
        question?.let(host::startActivity)
    }

    private fun refuse(invoke: Invoke, why: String, code: String) {
        Log.w("8th Rank", "The update did not work ($code): $why")
        invoke.reject(why, code)
    }

    /** Writes the APK straight into Android's installer: nothing of it stays in the app's files. */
    private inner class Download(
        val version: NewVersion,
        private val invoke: Invoke,
    ) : Thread("update") {
        private val progress = version.onProgress
        val cancellation = Cancellation { session ->
            // It answers as cancelled, however far Android was with it.
            runCatching { host.packageManager.packageInstaller.abandonSession(session) }
        }
        /** The window's code when the step it is at now fails. */
        private var failure = "network"

        override fun run() {
            val installer = host.packageManager.packageInstaller
            // One that nobody answered stays for days, with its 200 MB.
            for (old in installer.mySessions) runCatching { installer.abandonSession(old.sessionId) }
            var id = -1
            var connection: HttpURLConnection? = null
            try {
                progress.sendObject(0) // Connecting can take a while.
                connection = URL(version.url).openConnection() as HttpURLConnection
                connection.connectTimeout = TIMEOUT_MS
                connection.readTimeout = TIMEOUT_MS
                connection.setRequestProperty("Accept-Encoding", "identity")
                val size = connection.contentLengthLong
                if (connection.responseCode != 200 || size <= 0) throw IOException("no APK")
                val wanted = SessionParams(SessionParams.MODE_FULL_INSTALL)
                wanted.setAppPackageName(host.packageName)
                wanted.setSize(size)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)
                    wanted.setRequireUserAction(SessionParams.USER_ACTION_NOT_REQUIRED)
                val download = connection.inputStream
                failure = "space" // Android makes room for `size` now, or refuses.
                id = installer.createSession(wanted)
                installer.openSession(id).use { session ->
                    session.openWrite("8th-rank.apk", 0, size).use { file ->
                        copy(download, file, size)
                        session.fsync(file)
                    }
                    cancellation.look()
                    failure = "failed"
                    progress.sendObject(100) // Before Android's question (101), which can come at once.
                    listen(id, invoke, progress, cancellation)
                    val answer = PendingIntent.getBroadcast(
                        host,
                        id,
                        Intent(ANSWER + id).setPackage(host.packageName),
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0,
                    )
                    cancellation.handOver(id)
                    session.commit(answer.intentSender)
                }
            } catch (e: Exception) {
                if (id >= 0) runCatching { installer.abandonSession(id) }
                // Someone who looks after this phone does not allow installing.
                if (e is SecurityException) failure = "blocked"
                refuse(invoke, e.toString(), if (cancellation.asked) "cancelled" else failure)
            } finally {
                connection?.disconnect() // Closes the download too, wherever it stopped.
            }
            host.runOnUiThread {
                if (running === this) host.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }

        private fun copy(from: InputStream, to: OutputStream, size: Long) {
            var told = -1
            copyUpdate(from, to, size, { failure = it }) { percent ->
                cancellation.look()
                if (percent != told) progress.sendObject(percent)
                told = percent
            }
        }
    }

    private fun listen(id: Int, invoke: Invoke, progress: Channel, cancellation: Cancellation) {
        val answers = object : BroadcastReceiver() {
            override fun onReceive(context: Context, answer: Intent) {
                val status = answer.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
                if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                    if (cancellation.asked) return // Nothing to ask any more: its end comes next.
                    question = IntentCompat.getParcelableExtra(answer, Intent.EXTRA_INTENT, Intent::class.java)
                    unasked = true
                    progress.sendObject(101) // The window can show it again.
                    return show()
                }
                host.unregisterReceiver(this)
                question = null
                if (status == PackageInstaller.STATUS_SUCCESS) return invoke.resolve()
                val why = answer.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "status $status"
                refuse(invoke, why, if (cancellation.asked) "cancelled" else updateRefusal(status, why))
            }
        }
        ContextCompat.registerReceiver(
            host,
            answers,
            IntentFilter(ANSWER + id),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
    }

    private companion object {
        const val ANSWER = "org.eighthrank.chess.UPDATE_ANSWER."
        const val TIMEOUT_MS = 20_000
        /** `load` ran in this process. */
        var started = false
    }
}

/**
 * The Cancel of one download. It comes on another thread, also in the very instant Android gets the
 * file: whichever of the two is last sees the other, so no Cancel is missed.
 */
internal class Cancellation(private val giveBack: (session: Int) -> Unit) {
    @Volatile var asked = false
        private set
    @Volatile private var session: Int? = null

    fun ask() {
        asked = true
        session?.let(giveBack)
    }

    /** Stops the download when it is cancelled. */
    fun look() {
        if (asked) throw IOException("cancelled")
    }

    /** The last look, right before Android gets this session. */
    fun handOver(session: Int) {
        this.session = session
        look()
    }
}

/**
 * Copies the download into Android's installer. `step` gets the window's code for what can fail next:
 * reading is the connection, writing is a phone that is full. `tell` gets how much there is, in percent.
 */
internal fun copyUpdate(
    from: InputStream,
    to: OutputStream,
    size: Long,
    step: (String) -> Unit,
    tell: (Int) -> Unit,
) {
    val part = ByteArray(1 shl 16)
    var done = 0L
    while (true) {
        step("network")
        val read = from.read(part)
        if (read < 0) break
        step("space")
        to.write(part, 0, read)
        done += read
        // 100 is for a finished download that Android has taken over.
        tell((done * 100 / size).toInt().coerceAtMost(99))
    }
    if (done != size) throw IOException("cut short")
    step("space") // Android still writes what it has.
}

/**
 * The window's code for Android's refusal. "Aborted" is the user's own No only with this message:
 * Google Play Protect and Android's check of the developer answer with it too.
 */
internal fun updateRefusal(status: Int, message: String): String = when (status) {
    PackageInstaller.STATUS_FAILURE_STORAGE -> "space"
    PackageInstaller.STATUS_FAILURE_BLOCKED -> "blocked"
    PackageInstaller.STATUS_FAILURE_ABORTED ->
        if (message.startsWith("INSTALL_FAILED_ABORTED")) "cancelled" else "blocked"
    else -> "failed"
}
