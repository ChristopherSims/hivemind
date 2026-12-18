package org.hivemind.workfloor

import org.bouncycastle.asn1.x509.GeneralName
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.Base64

class PairRequestTest {
    private val ipCert = CertFixtures.certificate(10, GeneralName.iPAddress, "192.168.1.20")
    private val mobileCert = CertFixtures.certificate(11, GeneralName.dNSName, "hivemind.home.arpa")
    private val host = Server("192.168.1.20")

    private fun digest(cert: X509Certificate): String =
        Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-256").digest(cert.encoded))

    private fun qr(textDigest: String, vararg hosts: String) = "HM1|01234567|$textDigest|" + hosts.joinToString("|")

    @Test fun parsesQrWithLocalHostAndIp() {
        val request = PairRequest(qr(digest(ipCert), "desktop.local", "192.168.1.20"))
        assertEquals("01234567", request.code)
        assertEquals(2, request.hosts.size)
        assertArrayEquals(MessageDigest.getInstance("SHA-256").digest(ipCert.encoded), request.fingerprint)
    }

    @Test fun rejectsInvalidQrShapes() {
        for (bad in listOf("", "HM1|1234|abc|10.0.0.1", "HM2|01234567|${digest(ipCert)}|10.0.0.1",
                "HM1|01234567|${digest(ipCert)}|127.0.0.1", "HM1|01234567|${digest(ipCert)}|evil.org",
                "HM1|01234567|${digest(ipCert)}|10.0.0.1/path", "HM1|01234567|${digest(ipCert)}|",
                "HM1|01234567|${digest(ipCert)}")) {
            assertThrows(bad, IllegalArgumentException::class.java) { PairRequest(bad) }
        }
    }

    @Test fun verifiesMatchingFingerprintAndRejectsOthers() {
        val request = PairRequest(qr(digest(ipCert), "desktop.local", "192.168.1.20"))
        val key = Identity.verify(host, ipCert, null)
        assertEquals(key, request.verify(host, ipCert, null))
        assertThrows(CertificateException::class.java) { request.verify(host, mobileCert, null) }
    }

    @Test fun acceptsOnlyPhoneSessionCookies() {
        assertEquals(
            "hivemind_session=phone.abc123; Path=/; HttpOnly",
            PairRequest.installableCookie("hivemind_session=phone.abc123; Path=/; HttpOnly"),
        )
        assertEquals(null, PairRequest.installableCookie(null))
        assertEquals(null, PairRequest.installableCookie(""))
        assertEquals(null, PairRequest.installableCookie("hivemind_session=desktop.abc; Path=/"))
        assertEquals(null, PairRequest.installableCookie("other=phone.abc"))
    }

    @Test fun parsesHostsLimitAndPreservesOrder() {
        val request = PairRequest(qr(digest(ipCert), "desktop.local", "192.168.1.20", "10.0.0.5"))
        assertEquals(listOf("desktop.local", "192.168.1.20", "10.0.0.5"), request.hosts.toList())
        val tooMany = "HM1|01234567|${digest(ipCert)}|" + (1..7).joinToString("|") { "10.0.0.$it" }
        assertThrows(IllegalArgumentException::class.java) { PairRequest(tooMany) }
    }
}
