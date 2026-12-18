package org.eighthrank.chess

import org.eighthrank.chess.MoveSpeechQueue.Result
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MoveSpeechQueueTest {
    // Each test owns a fake engine and a manual clock. Retain old callbacks to
    // simulate a timeout or a TTS completion already in flight when cancelled.
    private class Fixture : MoveSpeechQueue.Engine {
        val timers = mutableListOf<Runnable>()
        val calls = mutableListOf<Pair<String, Int>>()
        val results = mutableListOf<Pair<String, Result>>()
        var starts = 0
        var stops = 0
        var rejectedVoice: Int? = null
        var failStartup = false
        lateinit var id: String
        val queue = MoveSpeechQueue(this, { timer, delay ->
            assertEquals(20_000L, delay)
            assertTrue(timers.isEmpty())
            timers.add(timer)
        }, { timer -> timers.remove(timer) })

        fun read(text: String) = queue.read(text) { results.add(text to it) }

        override fun initialize(id: String) {
            starts++
            if (failStartup) throw IllegalStateException("Speech service failed")
            this.id = id
        }

        override fun speak(text: String, voice: Int, id: String): Boolean {
            calls.add(text to voice)
            this.id = id
            return voice != rejectedVoice
        }

        override fun shutdown() {
            stops++
        }
    }

    @Test fun fallbackCancelsEarlierTimersAndKeepsMovesInOrder() = with(Fixture()) {
        read("White e4")
        read("Black e5")
        val initTimer = timers.single()
        queue.ready(id, 2)
        val firstTimer = timers.single()
        val firstId = id
        queue.finished(firstId, false)
        val fallbackTimer = timers.single()
        initTimer.run()
        firstTimer.run()
        queue.finished(firstId, true)
        assertTrue(results.isEmpty())
        assertEquals(listOf("White e4" to 0, "White e4" to 1), calls)
        queue.finished(id, true)
        fallbackTimer.run()
        assertEquals("Black e5" to 1, calls.last())
        queue.finished(id, true)
        assertEquals(listOf("White e4" to Result.DONE, "Black e5" to Result.DONE), results)
        assertEquals(0, stops)
        assertTrue(timers.isEmpty())
    }

    @Test fun startupTimeoutRejectsBothMovesAndIgnoresLateEngine() = with(Fixture()) {
        read("e4")
        val old = id
        read("e5")
        timers.single().run()
        assertEquals(listOf("e4" to Result.TIMEOUT, "e5" to Result.TIMEOUT), results)
        assertEquals(1, stops)
        assertTrue(timers.isEmpty())
        read("Nf3")
        assertEquals(2, starts)
        assertFalse(queue.isCurrent(old))
        queue.ready(old, 0)
        queue.ready(id, 1)
        queue.finished(id, true)
        assertEquals(listOf("Nf3" to 0), calls)
        assertEquals("Nf3" to Result.DONE, results.last())
    }

    @Test fun speechTimeoutAllowsANewMoveWithoutReplayingTheOldMove() = with(Fixture()) {
        read("e4")
        queue.ready(id, 2)
        val old = id
        timers.single().run()
        read("e5")
        queue.ready(id, 1)
        queue.finished(old, false)
        queue.finished(id, true)
        assertEquals(listOf("e4" to 0, "e5" to 0), calls)
        assertEquals(listOf("e4" to Result.TIMEOUT, "e5" to Result.DONE), results)
    }

    @Test fun nextMoveSkipsAStalledVoiceAndDropsOldReplies() = with(Fixture()) {
        read("e4")
        queue.ready(id, 2)
        val old = id
        read("e5")
        timers.single().run()
        read("Nf3")
        queue.ready(id, 2)
        queue.finished(old, true)
        queue.finished(id, true)
        assertEquals(listOf("e4" to 0, "Nf3" to 1), calls)
        assertEquals(listOf("e4" to Result.TIMEOUT, "e5" to Result.TIMEOUT, "Nf3" to Result.DONE), results)
        assertTrue(timers.isEmpty())
    }

    @Test fun stopSettlesEachRequestOnceWithoutAWarning() = with(Fixture()) {
        read("d4")
        queue.ready(id, 1)
        read("d5")
        val timer = timers.single()
        queue.close()
        timer.run()
        queue.finished(id, true)
        assertEquals(listOf("d4" to Result.DONE, "d5" to Result.DONE), results)
        assertTrue(timers.isEmpty())
        assertEquals(1, stops)
    }

    @Test fun startupExceptionCancelsTheTimerAndReleasesTheEngine() = with(Fixture()) {
        failStartup = true
        read("e4")
        assertEquals(listOf("e4" to Result.UNAVAILABLE), results)
        assertTrue(timers.isEmpty())
        assertEquals(1, stops)
    }

    @Test fun noInstalledVoicesFailsImmediately() = with(Fixture()) {
        read("e4")
        queue.ready(id, 0)
        assertEquals(listOf("e4" to Result.UNAVAILABLE), results)
        assertTrue(calls.isEmpty())
        assertTrue(timers.isEmpty())
    }

    @Test fun rejectedVoiceFallsBackAndExhaustionStopsTheEngine() = with(Fixture()) {
        rejectedVoice = 0
        read("e4")
        queue.ready(id, 2)
        assertEquals(listOf("e4" to 0, "e4" to 1), calls)
        queue.finished(id, false)
        assertEquals(listOf("e4" to Result.UNAVAILABLE), results)
        assertTrue(timers.isEmpty())
        assertEquals(1, stops)
    }
}
