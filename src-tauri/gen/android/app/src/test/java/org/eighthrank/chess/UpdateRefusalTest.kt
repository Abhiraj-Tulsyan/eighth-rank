package org.eighthrank.chess

import android.content.pm.PackageInstaller
import org.junit.Assert.assertEquals
import org.junit.Test

/** The messages are Android's own (PackageManager.installStatusToString, PackageInstallerSession). */
class UpdateRefusalTest {
    private fun code(status: Int, message: String, unverified: Boolean = false) =
        updateRefusal(status, message, unverified)

    @Test
    fun onlyTheUsersOwnNoClosesTheWindowWithoutAWord() {
        val aborted = PackageInstaller.STATUS_FAILURE_ABORTED
        assertEquals("cancelled", code(aborted, "INSTALL_FAILED_ABORTED: User rejected permissions"))
        assertEquals("blocked", code(aborted, "INSTALL_FAILED_VERIFICATION_FAILURE: Install not allowed"))
        assertEquals("blocked", code(aborted, "INSTALL_FAILED_VERIFICATION_TIMEOUT"))
        assertEquals("blocked", code(aborted, "INSTALL_FAILED_ABORTED: Developer not verified", unverified = true))
    }

    @Test
    fun theOtherRefusals() {
        assertEquals("blocked", code(PackageInstaller.STATUS_FAILURE_BLOCKED, "status 2"))
        assertEquals("space", code(PackageInstaller.STATUS_FAILURE_STORAGE, "INSTALL_FAILED_INSUFFICIENT_STORAGE"))
        assertEquals("failed", code(PackageInstaller.STATUS_FAILURE_CONFLICT, "INSTALL_FAILED_UPDATE_INCOMPATIBLE"))
        assertEquals("failed", code(PackageInstaller.STATUS_FAILURE_INVALID, "INSTALL_PARSE_FAILED_NOT_APK"))
        assertEquals("failed", code(PackageInstaller.STATUS_FAILURE, "status 1"))
    }
}
