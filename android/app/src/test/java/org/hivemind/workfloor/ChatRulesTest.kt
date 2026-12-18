package org.hivemind.workfloor

import org.hivemind.workfloor.api.WorkfloorMessage
import org.hivemind.workfloor.api.chatLineParts
import org.hivemind.workfloor.api.chatStamp
import org.hivemind.workfloor.api.mergeChatHistory
import org.hivemind.workfloor.api.normalizeChatText
import org.junit.Assert.assertEquals
import org.junit.Test

class ChatRulesTest {
    private fun msg(
        id: String,
        seq: Int,
        kind: String = "operator",
        from: String = "operator",
        to: String? = null,
        text: String = "",
    ) = WorkfloorMessage(id, seq, kind, from, to, text, "2026-12-18T01:02:03Z", false, emptyList())

    @Test fun normalizesTextToSingleLine() {
        assertEquals("a b c", normalizeChatText(" a\r\n\tb  c "))
        assertEquals("", normalizeChatText("  \n "))
    }

    @Test fun mergeDedupesSortsAndTrims() {
        val merged = mergeChatHistory(
            listOf(msg("a", 1, text = "old"), msg("b", 2)),
            listOf(msg("a", 1, text = "new"), msg("c", 3)),
        )
        assertEquals(listOf("a", "b", "c"), merged.map { it.id })
        assertEquals("new", merged.first().text)
        val many = (1..130).map { msg("m$it", it) }
        val trimmed = mergeChatHistory(emptyList(), many)
        assertEquals(120, trimmed.size)
        assertEquals(11, trimmed.first().seq)
        assertEquals(130, trimmed.last().seq)
    }

    @Test fun labelsMatchDashboard() {
        val nameOf = { id: String ->
            when (id) {
                "ag1" -> "Nova"
                "ag2" -> "Echo"
                else -> id
            }
        }
        assertEquals("Operator" to "FLOOR", chatLineParts(msg("1", 1), nameOf))
        assertEquals("Operator" to "Nova", chatLineParts(msg("2", 2, to = "ag1"), nameOf))
        assertEquals("Nova" to "CHAT", chatLineParts(msg("3", 3, kind = "agent_chat", from = "ag1"), nameOf))
        assertEquals("Nova" to "Echo", chatLineParts(msg("4", 4, kind = "agent_message", from = "ag1", to = "ag2"), nameOf))
    }

    @Test fun chatStampFormatsInDeviceLocalTimeOrEmpty() {
        val original = java.util.TimeZone.getDefault()
        try {
            java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("America/New_York"))
            // 01:02:03Z is 20:02:03 the previous day in New York (UTC-5 in December).
            // The old toLocalTime() kept the Z offset and returned 01:02:03 on any host.
            assertEquals("20:02:03", chatStamp("2026-12-18T01:02:03Z"))
            assertEquals("20:02:03", chatStamp("2026-12-18T01:02:03+00:00"))
            assertEquals("20:02:03", chatStamp("2026-12-18T01:02:03.500Z"))
            assertEquals("", chatStamp("garbage"))
            assertEquals("", chatStamp(""))
        } finally {
            java.util.TimeZone.setDefault(original)
        }
    }
}
