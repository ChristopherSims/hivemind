package org.hivemind.workfloor

import java.security.GeneralSecurityException
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

/** Native TLS trust: the leaf must pass Identity.verify against the saved pin. */
class PinnedTls(private val server: Server, private val savedKey: String?) {
    private val manager = object : X509TrustManager {
        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {
            throw CertificateException()
        }
        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
            if (savedKey == null) throw CertificateException("Unpinned server")
            try {
                Identity.verify(server, chain.firstOrNull(), savedKey)
            } catch (e: GeneralSecurityException) {
                throw CertificateException(e)
            }
        }
    }
    private val verifier = HostnameVerifier { _, session ->
        val peer = try {
            session?.peerCertificates?.firstOrNull() as? X509Certificate
        } catch (_: Exception) {
            null
        }
        pinMatches(peer)
    }

    /** True when the leaf certificate matches the saved pin (and the server identity rules). */
    fun pinMatches(cert: X509Certificate?): Boolean = try {
        if (savedKey == null || cert == null) {
            false
        } else {
            Identity.verify(server, cert, savedKey)
            true
        }
    } catch (_: Exception) {
        false
    }

    fun configure(connection: HttpsURLConnection) {
        val context = SSLContext.getInstance("TLS")
        context.init(null, arrayOf(manager), null)
        connection.sslSocketFactory = context.socketFactory
        connection.hostnameVerifier = verifier
    }

    fun checkServerTrusted(chain: Array<X509Certificate>) = manager.checkServerTrusted(chain, "RSA")
}
