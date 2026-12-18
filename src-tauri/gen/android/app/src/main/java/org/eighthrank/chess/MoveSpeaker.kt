package org.eighthrank.chess

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import app.tauri.plugin.Invoke
import java.util.Locale

internal class MoveSpeaker(private val context: Context) : MoveSpeechQueue.Engine {
    private val main = Handler(Looper.getMainLooper())
    private var engine: TextToSpeech? = null
    private var voices = emptyList<Voice>()
    private val queue = MoveSpeechQueue(
        this,
        { task, delay -> main.postDelayed(task, delay) },
        { task -> main.removeCallbacks(task) },
    )

    fun read(text: String, invoke: Invoke) {
        queue.read(text) { result ->
            when (result) {
                MoveSpeechQueue.Result.DONE -> invoke.resolve()
                MoveSpeechQueue.Result.TIMEOUT -> invoke.reject("timeout", "timeout")
                MoveSpeechQueue.Result.UNAVAILABLE -> invoke.reject("unavailable")
            }
        }
    }

    override fun initialize(id: String) {
        engine = TextToSpeech(context) { status ->
            main.post {
                if (queue.isCurrent(id)) {
                    val count = if (status == TextToSpeech.SUCCESS) loadVoices() else 0
                    queue.ready(id, count)
                }
            }
        }
    }

    private fun loadVoices(): Int {
        val service = engine ?: return 0
        return try {
            val preferred = Locale.getDefault()
            // Engines can list a whole locale as installed even when its files
            // are broken. Try another installed English locale in that case.
            voices = service.voices.orEmpty().filter {
                it.locale.language == "en" && !it.isNetworkConnectionRequired &&
                    TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features.orEmpty()
            }.sortedByDescending {
                when {
                    it.locale == preferred -> 3
                    it.locale.country == preferred.country -> 2
                    it.locale == Locale.US -> 1
                    else -> 0
                }
            }.distinctBy { it.locale }
            val result = service.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(id: String) {}
                override fun onDone(id: String) { main.post { queue.finished(id, true) } }
                override fun onError(id: String) { main.post { queue.finished(id, false) } }
            })
            if (result == TextToSpeech.SUCCESS) voices.size else 0
        } catch (_: Exception) {
            0
        }
    }

    override fun speak(text: String, voice: Int, id: String): Boolean {
        val service = engine ?: return false
        return service.setVoice(voices[voice]) == TextToSpeech.SUCCESS &&
            service.speak(text, TextToSpeech.QUEUE_ADD, null, id) == TextToSpeech.SUCCESS
    }

    fun close() = queue.close()

    override fun shutdown() {
        val service = engine
        engine = null
        voices = emptyList()
        // A dead service must not prevent queued requests from settling.
        runCatching { service?.stop() }
        runCatching { service?.shutdown() }
    }
}
