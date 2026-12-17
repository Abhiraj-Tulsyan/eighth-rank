package org.eighthrank.chess

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import app.tauri.plugin.Invoke
import java.util.Locale

/** Speak one move at a time so that a fallback voice cannot reorder two quick moves. */
internal class MoveSpeaker(private val context: Context) {
    private val main = Handler(Looper.getMainLooper())
    private var engine: TextToSpeech? = null
    private var next = 0L
    private var utterance: String? = null
    private val queue = ArrayDeque<Pair<String, Invoke>>()
    private var voices = emptyList<Voice>()

    fun read(text: String, invoke: Invoke) {
        queue.addLast(text to invoke)
        if (queue.size > 1) return
        if (engine != null) return speakNext()
        try {
            engine = TextToSpeech(context) { status ->
                main.post { if (queue.firstOrNull()?.second === invoke) initialize(status) }
            }
            main.postDelayed({ if (queue.firstOrNull()?.second === invoke) close(unavailable = true) }, 20000)
        } catch (_: Exception) {
            close(unavailable = true)
        }
    }

    private fun initialize(status: Int) {
        val service = engine ?: return
        if (status != TextToSpeech.SUCCESS) return close(unavailable = true)
        try {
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
            service.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(id: String) {}
                override fun onDone(id: String) { main.post { finish(id, true) } }
                override fun onError(id: String) { main.post { finish(id, false) } }
            })
            speakNext()
        } catch (_: Exception) {
            close(unavailable = true)
        }
    }

    private fun speakNext() {
        val service = engine ?: return
        val (text, invoke) = queue.firstOrNull() ?: return
        val id = (++next).toString()
        utterance = id
        main.postDelayed({ if (queue.firstOrNull()?.second === invoke) close(unavailable = true) }, 20000)
        for (voice in voices) {
            try {
                if (service.setVoice(voice) == TextToSpeech.SUCCESS &&
                    service.speak(text, TextToSpeech.QUEUE_ADD, null, id) == TextToSpeech.SUCCESS) return
            } catch (_: Exception) {
                // Continue to the next installed voice.
            }
            voices = voices.drop(1)
        }
        close(unavailable = true)
    }

    private fun finish(id: String, success: Boolean) {
        if (id != utterance) return
        utterance = null
        if (success) {
            queue.removeFirst().second.resolve()
            main.removeCallbacksAndMessages(null)
        } else {
            voices = voices.drop(1)
        }
        speakNext()
    }

    fun close(unavailable: Boolean = false) {
        main.removeCallbacksAndMessages(null)
        utterance = null
        engine?.stop()
        engine?.shutdown()
        engine = null
        voices = emptyList()
        while (queue.isNotEmpty()) {
            val request = queue.removeFirst().second
            if (unavailable) request.reject("unavailable") else request.resolve()
        }
    }
}
