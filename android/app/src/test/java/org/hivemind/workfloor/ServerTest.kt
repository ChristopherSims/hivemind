package org.hivemind.workfloor

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ServerTest {
    @Test fun acceptsPrivateOriginsAndSubpaths() {
        for (input in listOf("10.0.0.1", "172.16.1.2", "172.31.255.1", "192.168.1.10")) {
            val server = Server(input)
            assertTrue(server.allows("https://$input:8443/workfloor/project?q=test#activity"))
            for (url in listOf("http://$input:8443/", "${server.origin}@evil.org/", "https://$input",
                    "file:///tmp", "javascript:alert(1)", "https://10.2.3.4:8443/")) {
                assertFalse("$input should reject $url", server.allows(url))
            }
        }
    }

    @Test fun rejectsNonPrivateOrMalformedInputs() {
        for (input in listOf("", "127.0.0.1", "172.15.2.1", "8.8.8.8", "172.32.1.1",
                "10.0.0.256", "10.0.1", "10.01.0.1", "10.0.0.1:8080", "10.0.0.1/path")) {
            var threw = false
            try { Server(input) } catch (e: IllegalArgumentException) { threw = true }
            assertTrue("should reject '$input'", threw)
        }
    }
}
