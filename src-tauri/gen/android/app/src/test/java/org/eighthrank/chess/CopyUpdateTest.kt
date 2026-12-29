package org.eighthrank.chess

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

/** What the window says when the update stops half way (REASONS in PhoneUpdate.tsx). */
class CopyUpdateTest {
    private val apk = ByteArray(200_000) { (it % 251).toByte() }
    private var step = ""
    private val told = mutableListOf<Int>()

    private fun copy(from: InputStream, to: OutputStream, tell: (Int) -> Unit = { told += it }) =
        copyUpdate(from, to, apk.size.toLong(), { step = it }, tell)

    @Test
    fun everyByteArrivesAndOneHundredIsLeftToAndroid() {
        val installer = ByteArrayOutputStream()
        copy(ByteArrayInputStream(apk), installer)
        assertArrayEquals(apk, installer.toByteArray())
        assertEquals(told.sorted(), told)
        assertEquals(99, told.last())
        assertEquals("space", step) // Android still writes it to the phone after this.
    }

    @Test
    fun aFullPhoneIsNotTheConnection() {
        val full = object : OutputStream() {
            var room = 100_000
            override fun write(one: Int) = throw IOException("write failed: ENOSPC (No space left on device)")
            override fun write(part: ByteArray, off: Int, len: Int) {
                room -= len
                if (room < 0) write(0)
            }
        }
        assertThrows(IOException::class.java) { copy(ByteArrayInputStream(apk), full) }
        assertEquals("space", step)
    }

    @Test
    fun aConnectionThatBreaksOrEndsEarlyIsTheConnection() {
        val breaks = object : InputStream() {
            var left = 100_000
            override fun read() = throw IOException("Connection reset")
            override fun read(part: ByteArray, off: Int, len: Int): Int {
                if (left <= 0) read()
                return minOf(len, left).also { left -= it }
            }
        }
        assertThrows(IOException::class.java) { copy(breaks, ByteArrayOutputStream()) }
        assertEquals("network", step)
        assertEquals(50, told.last()) // Half of it came, and the window said so.
        val cut = assertThrows(IOException::class.java) {
            copy(ByteArrayInputStream(apk, 0, 150_000), ByteArrayOutputStream())
        }
        assertEquals("cut short", cut.message)
        assertEquals("network", step)
    }

    @Test
    fun cancelStopsBeforeTheNextWrite() {
        val installer = ByteArrayOutputStream()
        val stop = { percent: Int -> if (percent > 0) throw IOException("cancelled") }
        assertThrows(IOException::class.java) { copy(ByteArrayInputStream(apk), installer, stop) }
        assertEquals(1 shl 16, installer.size())
    }
}
