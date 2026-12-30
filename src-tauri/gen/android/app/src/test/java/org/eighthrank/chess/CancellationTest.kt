package org.eighthrank.chess

import java.io.IOException
import java.util.concurrent.CyclicBarrier
import kotlin.concurrent.thread
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** A Cancel, and the instant in which Android gets the file. */
class CancellationTest {
    private val givenBack = mutableListOf<Int>()
    private val cancellation = Cancellation { givenBack += it }

    @Test
    fun aCancelBeforeAndroidHasTheFileStopsTheDownload() {
        cancellation.look()
        cancellation.ask()
        assertThrows(IOException::class.java) { cancellation.look() }
        assertThrows(IOException::class.java) { cancellation.handOver(7) }
        assertEquals(emptyList<Int>(), givenBack)
    }

    @Test
    fun aCancelRightAfterTheLastLookTakesTheFileBack() {
        cancellation.handOver(7)
        assertEquals(emptyList<Int>(), givenBack)
        cancellation.ask()
        assertEquals(listOf(7), givenBack)
        assertTrue(cancellation.asked)
    }

    /** Both at once, on two threads: the update stops itself or is given back, never neither. */
    @Test
    fun aCancelInTheSameInstantIsNeverMissed() {
        repeat(20_000) {
            var stopped = false
            var back = false
            val both = Cancellation { back = true }
            val start = CyclicBarrier(2)
            val cancel = thread {
                start.await()
                both.ask()
            }
            start.await()
            try {
                both.handOver(7)
            } catch (_: IOException) {
                stopped = true
            }
            cancel.join()
            assertTrue("missed in try $it", stopped || back)
        }
    }
}
