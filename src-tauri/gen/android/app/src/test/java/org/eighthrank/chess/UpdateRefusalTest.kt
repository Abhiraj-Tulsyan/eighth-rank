package org.eighthrank.chess

import android.content.pm.PackageInstaller
import org.junit.Assert.assertEquals
import org.junit.Test

/** The messages are Android's own (PackageManager.installStatusToString, PackageInstallerSession). */
class UpdateRefusalTest {
    @Test
    fun onlyTheUsersOwnNoClosesTheWindowWithoutAWord() {
        val aborted = PackageInstaller.STATUS_FAILURE_ABORTED
        assertEquals("cancelled", updateRefusal(aborted, "INSTALL_FAILED_ABORTED: User rejected permissions"))
        assertEquals("blocked", updateRefusal(aborted, "INSTALL_FAILED_VERIFICATION_FAILURE: Install not allowed"))
        assertEquals("blocked", updateRefusal(aborted, "INSTALL_FAILED_VERIFICATION_TIMEOUT"))
    }

    @Test
    fun theOtherRefusals() {
        assertEquals("blocked", updateRefusal(PackageInstaller.STATUS_FAILURE_BLOCKED, "status 2"))
        assertEquals("space", updateRefusal(PackageInstaller.STATUS_FAILURE_STORAGE, "INSTALL_FAILED_INSUFFICIENT_STORAGE"))
        assertEquals("failed", updateRefusal(PackageInstaller.STATUS_FAILURE_CONFLICT, "INSTALL_FAILED_UPDATE_INCOMPATIBLE"))
        assertEquals("failed", updateRefusal(PackageInstaller.STATUS_FAILURE_INVALID, "INSTALL_PARSE_FAILED_NOT_APK"))
        assertEquals("failed", updateRefusal(PackageInstaller.STATUS_FAILURE, "status 1"))
    }
}
