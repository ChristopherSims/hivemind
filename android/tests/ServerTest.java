package org.hivemind.workfloor;

import java.security.cert.*;

public class ServerTest {
    public static void main(String[] args) throws Exception {
        for (String input : new String[]{"10.0.0.1", "172.16.1.2", "172.31.255.1", "192.168.1.10"}) {
            Server server = new Server(input);
            assert server.allows("https://" + input + ":8443/workfloor/project?q=test#activity");
            for (String url : new String[]{"http://" + input + ":8443/", server.origin + "@evil.org/",
                    "https://" + input, "file:///tmp", "javascript:alert(1)", "https://10.2.3.4:8443/"})
                assert !server.allows(url) : url;
        }
        for (String input : new String[]{"", "127.0.0.1", "172.15.2.1", "8.8.8.8", "172.32.1.1",
                "10.0.0.256", "10.0.1", "10.01.0.1", "10.0.0.1:8080", "10.0.0.1/path"}) {
            try {
                new Server(input);
                throw new AssertionError(input);
            } catch (IllegalArgumentException expected) { }
        }
        X509Certificate cert;
        try (java.io.InputStream input = new java.io.FileInputStream(args[0])) {
            cert = (X509Certificate) CertificateFactory.getInstance("X.509").generateCertificate(input);
        }
        Server host = new Server("192.168.1.20");
        String digest = java.util.Base64.getEncoder().encodeToString(
                java.security.MessageDigest.getInstance("SHA-256").digest(cert.getEncoded()));
        String prefix = "HM1|01234567|" + digest + "|";
        PairRequest request = new PairRequest(prefix + "desktop.local|192.168.1.20");
        assert request.code.equals("01234567") && request.hosts.length == 2;
        for (String invalid : new String[]{"127.0.0.1", "evil.org", "10.0.0.1/path", "10.0.0.1:80", ""}) {
            try {
                new PairRequest(prefix + invalid);
                throw new AssertionError("Accepted invalid host");
            } catch (IllegalArgumentException expected) { }
        }
        assert request.verify(host, cert, null).equals(Identity.verify(host, cert, null));
        String saved = Identity.verify(host, cert, null);
        assert saved.equals(Identity.verify(host, cert, saved));
        try {
            Identity.verify(host, cert, "different key");
            throw new AssertionError("Accepted replacement key");
        } catch (Identity.KeyChanged expected) { }
        try {
            Identity.verify(new Server("192.168.1.21"), cert, null);
            throw new AssertionError("Accepted wrong IP");
        } catch (CertificateException expected) { }
        try (java.io.InputStream input = new java.io.FileInputStream(args[1])) {
            X509Certificate mobile = (X509Certificate) CertificateFactory.getInstance("X.509").generateCertificate(input);
            try {
                request.verify(host, mobile, null);
                throw new AssertionError("Accepted wrong fingerprint");
            } catch (CertificateException expected) { }
            String key = Identity.verify(host, mobile, null);
            assert key.equals(Identity.verify(host, mobile, key));
            try {
                Identity.verify(host, mobile, saved);
                throw new AssertionError("Service name bypassed saved key");
            } catch (Identity.KeyChanged expected) { }
        }
        System.out.println("Server validation and navigation tests passed");
    }
}
