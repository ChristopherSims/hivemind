package org.hivemind.workfloor;

import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Base64;
import java.util.Collection;
import java.util.List;

final class Identity {
    // Bind a private IP to the public key, so Caddy can renew the leaf certificate.
    static String verify(Server server, X509Certificate leaf, String saved)
            throws GeneralSecurityException {
        if (leaf == null || leaf.getBasicConstraints() >= 0)
            throw new CertificateException("Missing server certificate");
        leaf.checkValidity();
        List<String> usages = leaf.getExtendedKeyUsage();
        if (usages != null && !usages.contains("1.3.6.1.5.5.7.3.1"))
            throw new CertificateException("Invalid server usage");
        Collection<List<?>> names = leaf.getSubjectAlternativeNames();
        if (names != null) {
            for (List<?> name : names) {
                // Docker cannot infer the host LAN address from inside its bridge.
                boolean service = Integer.valueOf(2).equals(name.get(0))
                        && "hivemind.home.arpa".equals(name.get(1));
                boolean exactIp = Integer.valueOf(7).equals(name.get(0))
                        && server.origin.equals("https://" + name.get(1) + ":8443");
                if (!service && !exactIp) continue;
                byte[] digest = MessageDigest.getInstance("SHA-256").digest(leaf.getPublicKey().getEncoded());
                String key = Base64.getEncoder().encodeToString(digest);
                if (saved != null && !saved.equals(key)) throw new KeyChanged();
                return key;
            }
        }
        throw new CertificateException("Wrong IP");
    }

    static final class KeyChanged extends CertificateException {}
}
