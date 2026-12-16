package org.hivemind.workfloor;

public class ServerTest {
    public static void main(String[] args) {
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
        System.out.println("Server validation and navigation tests passed");
    }
}
