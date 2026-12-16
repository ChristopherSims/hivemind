package org.hivemind.workfloor;

import java.net.*;
import java.security.*;
import java.security.cert.*;
import java.util.*;
import javax.net.ssl.*;
import java.io.IOException;

final class PairRequest {
    final String code;
    String verifiedKey;
    final byte[] fingerprint;
    final String[] hosts;

    PairRequest(String text) {
        String[] fields = text.split("\\|", -1);
        if (fields.length < 4 || fields.length > 9 || !"HM1".equals(fields[0])
                || !fields[1].matches("[0-9]{8}")) throw new IllegalArgumentException();
        code = fields[1];
        fingerprint = Base64.getDecoder().decode(fields[2]);
        if (fingerprint.length != 32) throw new IllegalArgumentException();
        hosts = Arrays.copyOfRange(fields, 3, fields.length);
        for (String host : hosts) {
            if (!host.matches("(?i)[a-z0-9][a-z0-9-]{0,62}\\.local")) new Server(host);
        }
    }

    String verify(Server server, X509Certificate cert, String saved) throws GeneralSecurityException {
        if (!MessageDigest.isEqual(fingerprint, MessageDigest.getInstance("SHA-256").digest(cert.getEncoded())))
            throw new CertificateException("Unexpected server");
        return Identity.verify(server, cert, saved);
    }

    // Only send the one-time code on a connection authenticated by the scanned leaf.
    String redeem(Server server, String saved) throws IOException, GeneralSecurityException {
        SSLContext context = SSLContext.getInstance("TLS");
        context.init(null, new TrustManager[]{new X509TrustManager() {
            public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            public void checkClientTrusted(X509Certificate[] chain, String type) throws CertificateException {
                throw new CertificateException();
            }
            public void checkServerTrusted(X509Certificate[] chain, String type) throws CertificateException {
                try { verify(server, chain[0], saved); }
                catch (GeneralSecurityException e) { throw new CertificateException(e); }
            }
        }}, null);
        HttpsURLConnection connection = (HttpsURLConnection)
                new URL(server.origin + "/v1/phone-pairing/redeem").openConnection(Proxy.NO_PROXY);
        connection.setSSLSocketFactory(context.getSocketFactory());
        connection.setHostnameVerifier((host, session) -> {
            try {
                verify(server, (X509Certificate) session.getPeerCertificates()[0], saved);
                return true;
            } catch (Exception invalid) { return false; }
        });
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(2500);
        connection.setReadTimeout(4000);
        connection.setRequestProperty("Content-Type", "application/json");
        connection.setRequestProperty("Origin", server.origin);
        connection.setDoOutput(true);
        try {
            try (java.io.OutputStream out = connection.getOutputStream()) {
                out.write(("{\"code\":\"" + code + "\"}").getBytes(java.nio.charset.StandardCharsets.UTF_8));
            }
            if (connection.getResponseCode() != 200) throw new Rejected();
            String cookie = connection.getHeaderField("Set-Cookie");
            if (cookie == null || !cookie.startsWith("hivemind_session=phone.")) throw new Rejected();
            verifiedKey = verify(server, (X509Certificate) connection.getServerCertificates()[0], saved);
            return cookie;
        } finally { connection.disconnect(); }
    }

    static final class Rejected extends IOException {}
}
