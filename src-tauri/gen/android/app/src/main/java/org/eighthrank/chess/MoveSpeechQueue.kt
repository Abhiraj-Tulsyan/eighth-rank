package org.eighthrank.chess

/** All calls, including callbacks from the speech service, run on the main thread. */
internal class MoveSpeechQueue(
    private val engine: Engine,
    private val schedule: (Runnable, Long) -> Unit,
    private val cancel: (Runnable) -> Unit,
) {
    interface Engine {
        fun initialize(id: String)
        fun speak(text: String, voice: Int, id: String): Boolean
        fun shutdown()
    }

    enum class Result { DONE, UNAVAILABLE, TIMEOUT }

    private val moves = ArrayDeque<Pair<String, (Result) -> Unit>>()
    private var voice = 0
    private var voices = 0
    private var nextId = 0L
    private var active: String? = null
    private var timer: Runnable? = null

    // Initialisation and each fallback voice need their own deadline even
    // though they belong to the same move. Never reuse IDs after a restart.
    private fun begin(): String {
        clearDeadline()
        val id = (++nextId).toString()
        active = id
        val task = Runnable { if (isCurrent(id)) close(Result.TIMEOUT) }
        timer = task
        schedule(task, 20_000L)
        return id
    }

    private fun clearDeadline() {
        active = null
        timer?.let(cancel)
        timer = null
    }

    fun isCurrent(id: String) = id == active

    fun read(text: String, complete: (Result) -> Unit) {
        moves.addLast(text to complete)
        if (moves.size > 1) return
        if (voices > 0) return speakNext()
        try {
            engine.initialize(begin())
        } catch (_: Exception) {
            close(Result.UNAVAILABLE)
        }
    }

    fun ready(id: String, count: Int) {
        if (!isCurrent(id)) return
        voices = count
        if (voice >= count) voice = 0
        speakNext()
    }

    private fun speakNext() {
        val text = moves.firstOrNull()?.first ?: return
        while (voice < voices) {
            val id = begin()
            try {
                if (engine.speak(text, voice, id)) return
            } catch (_: Exception) {
                // A broken voice can still be listed as installed.
            }
            voice++
        }
        close(Result.UNAVAILABLE)
    }

    fun finished(id: String, success: Boolean) {
        if (!isCurrent(id)) return
        clearDeadline()
        if (success) moves.removeFirst().second(Result.DONE) else voice++
        speakNext()
    }

    fun close(result: Result = Result.DONE) {
        clearDeadline()
        // Skip a voice that accepted a move but never called back.
        voice = if (result == Result.TIMEOUT && voices > 0) (voice + 1) % voices else 0
        voices = 0
        engine.shutdown()
        while (moves.isNotEmpty()) moves.removeFirst().second(result)
    }
}
