package org.hivemind.workfloor

import org.bouncycastle.asn1.x509.GeneralName
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.cert.CertificateException

class PinnedTlsTest {
    private val host = Server("192.168.1.20")
    private val cert = CertFixtures.certificate(20, GeneralName.iPAddress, "192.168.1.20")

    @Test fun refusesWithoutSavedPin() {
        val tls = PinnedTls(host) { null }
        assertThrows(CertificateException::class.java) { tls.checkServerTrusted(arrayOf(cert)) }
        assertFalse(tls.pinMatches(cert))
    }

    @Test fun acceptsMatchingPinAndRejectsWrong() {
        val saved = Identity.verify(host, cert, null)
        PinnedTls(host) { saved }.checkServerTrusted(arrayOf(cert))
        assertTrue(PinnedTls(host) { saved }.pinMatches(cert))
        assertThrows(CertificateException::class.java) {
            PinnedTls(host) { "wrong" }.checkServerTrusted(arrayOf(cert))
        }
        assertFalse(PinnedTls(host) { "wrong" }.pinMatches(cert))
        assertFalse(PinnedTls(host) { saved }.pinMatches(null))
    }

    /** Manual-IP path: the WebView saves the pin after the native client already exists. */
    @Test fun readsPinSavedAfterTheClientWasCreated() {
        var saved: String? = null
        val tls = PinnedTls(host) { saved }
        assertThrows(CertificateException::class.java) { tls.checkServerTrusted(arrayOf(cert)) }
        assertFalse(tls.pinMatches(cert))
        saved = Identity.verify(host, cert, null)
        tls.checkServerTrusted(arrayOf(cert))
        assertTrue(tls.pinMatches(cert))
        saved = null
        assertThrows(CertificateException::class.java) { tls.checkServerTrusted(arrayOf(cert)) }
        assertFalse(tls.pinMatches(cert))
    }
}
