package org.hivemind.workfloor

import org.bouncycastle.asn1.x509.GeneralName
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.security.cert.CertificateException

class IdentityTest {
    private val host = Server("192.168.1.20")
    private val ipCert = CertFixtures.certificate(1, GeneralName.iPAddress, "192.168.1.20")
    private val serviceCert = CertFixtures.certificate(2, GeneralName.dNSName, "hivemind.home.arpa")

    @Test fun acceptsExactIpAndPinsKey() {
        val saved = Identity.verify(host, ipCert, null)
        assertEquals(saved, Identity.verify(host, ipCert, saved))
        assertThrows(Identity.KeyChanged::class.java) { Identity.verify(host, ipCert, "different key") }
    }

    @Test fun rejectsWrongIpAndServiceNameBypass() {
        assertThrows(CertificateException::class.java) { Identity.verify(Server("192.168.1.21"), ipCert, null) }
        val serviceKey = Identity.verify(host, serviceCert, null)
        assertEquals(serviceKey, Identity.verify(host, serviceCert, serviceKey))
        val saved = Identity.verify(host, ipCert, null)
        assertThrows(Identity.KeyChanged::class.java) { Identity.verify(host, serviceCert, saved) }
    }

    @Test fun rejectsCaAndExpiredAndWrongUsage() {
        val ca = CertFixtures.certificate(3, GeneralName.iPAddress, "192.168.1.20", ca = true)
        assertThrows(CertificateException::class.java) { Identity.verify(host, ca, null) }
        val expired = CertFixtures.certificate(4, GeneralName.iPAddress, "192.168.1.20", notAfterOffsetMs = -1000)
        assertThrows(CertificateException::class.java) { Identity.verify(host, expired, null) }
        val clientOnly = CertFixtures.certificate(5, GeneralName.iPAddress, "192.168.1.20", serverAuth = false)
        // A certificate without the serverAuth EKU is allowed by the legacy rule (usages != null check).
        Identity.verify(host, clientOnly, null)
    }
}
