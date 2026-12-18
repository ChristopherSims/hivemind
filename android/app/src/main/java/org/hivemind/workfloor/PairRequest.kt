package org.hivemind.workfloor

import java.io.IOException
import java.net.Proxy
import java.net.URL
import java.security.GeneralSecurityException
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.Base64
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

class PairRequest(text: String) {
    val code: String
    val fingerprint: ByteArray
    val hosts: Array<String>

    @Volatile
    var verifiedKey: String? = null
        private set

    init {
        val fields = text.split("|")
        require(fields.size in 4..9 && fields[0] == "HM1" && fields[1].matches(Regex("[0-9]{8}")))
        code = fields[1]
        fingerprint = Base64.getDecoder().decode(fields[2])
        require(fingerprint.size == 32)
        hosts = fields.drop(3).toTypedArray()
        for (host in hosts) {
            if (!host.matches(Regex("(?i)[a-z0-9][a-z0-9-]{0,62}\\.local"))) Server(host)
        }
    }

    @Throws(GeneralSecurityException::class)
    fun verify(server: Server, cert: X509Certificate, saved: String?): String {
        if (!MessageDigest.isEqual(fingerprint,
                MessageDigest.getInstance("SHA-256").digest(cert.encoded)))
            throw CertificateException("Unexpected server")
        return Identity.verify(server, cert, saved)
    }

    // Only send the one-time code on a connection authenticated by the scanned leaf.
    @Throws(IOException::class, GeneralSecurityException::class)
    fun redeem(server: Server, saved: String?): String {
        val context = SSLContext.getInstance("TLS")
        context.init(null, arrayOf(object : X509TrustManager {
            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
            override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {
                throw CertificateException()
            }
            override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
                try {
                    verify(server, chain[0], saved)
                } catch (e: GeneralSecurityException) {
                    throw CertificateException(e)
                }
            }
        }), null)
        val connection = URL(server.origin + "/v1/phone-pairing/redeem").openConnection(Proxy.NO_PROXY) as HttpsURLConnection
        connection.sslSocketFactory = context.socketFactory
        connection.hostnameVerifier = HostnameVerifier { _, session ->
            try {
                verify(server, session.peerCertificates[0] as X509Certificate, saved)
                true
            } catch (_: Exception) {
                false
            }
        }
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 2500
        connection.readTimeout = 4000
        connection.setRequestProperty("Content-Type", "application/json")
        connection.setRequestProperty("Origin", server.origin)
        connection.doOutput = true
        try {
            connection.outputStream.use { out ->
                out.write("{\"code\":\"$code\"}".toByteArray(Charsets.UTF_8))
            }
            if (connection.responseCode != 200) throw Rejected()
            val cookie = connection.getHeaderField("Set-Cookie")
            if (installableCookie(cookie) == null) throw Rejected()
            verifiedKey = verify(server, connection.serverCertificates[0] as X509Certificate, saved)
            return cookie!!
        } finally {
            connection.disconnect()
        }
    }

    class Rejected : IOException()

    companion object {
        fun installableCookie(header: String?): String? =
            if (header != null && header.startsWith("hivemind_session=phone.")) header else null
    }
}
