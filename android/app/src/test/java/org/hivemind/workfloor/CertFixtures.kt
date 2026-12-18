package org.hivemind.workfloor

import org.bouncycastle.asn1.x500.X500Name
import org.bouncycastle.asn1.x509.ExtendedKeyUsage
import org.bouncycastle.asn1.x509.Extension
import org.bouncycastle.asn1.x509.GeneralName
import org.bouncycastle.asn1.x509.GeneralNames
import org.bouncycastle.asn1.x509.KeyPurposeId
import org.bouncycastle.cert.jcajce.JcaX509CertificateConverter
import org.bouncycastle.cert.jcajce.JcaX509v3CertificateBuilder
import org.bouncycastle.operator.jcajce.JcaContentSignerBuilder
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.security.cert.X509Certificate
import java.util.Date

object CertFixtures {
    /** Self-signed leaf certificate with one SAN entry, validity +-1h around now; fresh key per call. */
    fun certificate(
        serial: Long,
        sanType: Int,
        sanValue: String,
        serverAuth: Boolean = true,
        ca: Boolean = false,
        notAfterOffsetMs: Long = 3600_000,
    ): X509Certificate {
        val keys = KeyPairGenerator.getInstance("EC").apply { initialize(256) }.generateKeyPair()
        val now = System.currentTimeMillis()
        val builder = JcaX509v3CertificateBuilder(
            X500Name("CN=Test"), BigInteger.valueOf(serial),
            Date(now - 3600_000), Date(now + notAfterOffsetMs), X500Name("CN=Test"), keys.public)
        builder.addExtension(Extension.basicConstraints, true,
            org.bouncycastle.asn1.x509.BasicConstraints(ca))
        if (serverAuth) {
            builder.addExtension(Extension.extendedKeyUsage, false,
                ExtendedKeyUsage(KeyPurposeId.id_kp_serverAuth))
        }
        builder.addExtension(Extension.subjectAlternativeName, false,
            GeneralNames(GeneralName(sanType, sanValue)))
        val signer = JcaContentSignerBuilder("SHA256withECDSA").build(keys.private)
        return JcaX509CertificateConverter().getCertificate(builder.build(signer))
    }
}
