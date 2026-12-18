package org.hivemind.workfloor

import java.security.GeneralSecurityException
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.Base64

object Identity {
    @Throws(GeneralSecurityException::class)
    fun verify(server: Server, leaf: X509Certificate?, saved: String?): String {
        if (leaf == null || leaf.basicConstraints >= 0) throw CertificateException("Missing server certificate")
        leaf.checkValidity()
        val usages = leaf.extendedKeyUsage
        if (usages != null && !usages.contains("1.3.6.1.5.5.7.3.1")) throw CertificateException("Invalid server usage")
        val names = leaf.subjectAlternativeNames
        if (names != null) {
            for (name in names) {
                val service = name[0] == 2 && name[1] == "hivemind.home.arpa"
                val exactIp = name[0] == 7 && server.origin == "https://${name[1]}:8443"
                if (!service && !exactIp) continue
                val key = Base64.getEncoder().encodeToString(
                    MessageDigest.getInstance("SHA-256").digest(leaf.publicKey.encoded))
                if (saved != null && saved != key) throw KeyChanged()
                return key
            }
        }
        throw CertificateException("Wrong IP")
    }

    class KeyChanged : CertificateException()
}
