package org.hivemind.workfloor

import java.net.URI

class Server(address: String) {
    val origin: String

    init {
        val parts = address.split(".")
        require(parts.size == 4)
        for (part in parts) {
            require(part.matches(Regex("0|[1-9][0-9]{0,2}")) && part.toInt() <= 255)
        }
        val second = parts[1].toInt()
        require(parts[0] == "10" || (parts[0] == "192" && second == 168) ||
                (parts[0] == "172" && second in 16..31))
        origin = "https://$address:8443"
    }

    fun allows(url: String): Boolean {
        return try {
            val uri = URI.create(url)
            origin == "${uri.scheme}://${uri.rawAuthority}"
        } catch (invalid: IllegalArgumentException) {
            false
        }
    }

    override fun equals(other: Any?): Boolean = other is Server && other.origin == origin

    override fun hashCode(): Int = origin.hashCode()

    override fun toString(): String = origin
}
