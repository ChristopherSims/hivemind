package org.hivemind.workfloor;

import java.net.URI;

final class Server {
    final String origin;

    Server(String address) {
        String[] parts = address.split("\\.", -1);
        if (parts.length != 4) throw new IllegalArgumentException();
        for (String part : parts) {
            if (!part.matches("0|[1-9][0-9]{0,2}") || Integer.parseInt(part) > 255)
                throw new IllegalArgumentException();
        }
        int second = Integer.parseInt(parts[1]);
        if (!(parts[0].equals("10") || (parts[0].equals("192") && second == 168)
                || (parts[0].equals("172") && second >= 16 && second <= 31)))
            throw new IllegalArgumentException();
        origin = "https://" + address + ":8443";
    }

    boolean allows(String url) {
        try {
            URI uri = URI.create(url);
            return origin.equals(uri.getScheme() + "://" + uri.getRawAuthority());
        } catch (IllegalArgumentException invalid) {
            return false;
        }
    }
}
