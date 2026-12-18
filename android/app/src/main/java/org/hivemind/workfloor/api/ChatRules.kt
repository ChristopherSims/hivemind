package org.hivemind.workfloor.api

import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter

const val CHAT_HISTORY_MAX = 120

fun normalizeChatText(text: String): String =
    text.replace(Regex("[\\r\\n\\t]+"), " ").replace(Regex("\\s+"), " ").trim()

/** Dedupe by id (incoming wins), order ascending by seq, keep the newest max items. */
fun mergeChatHistory(
    current: List<WorkfloorMessage>,
    incoming: List<WorkfloorMessage>,
    max: Int = CHAT_HISTORY_MAX,
): List<WorkfloorMessage> {
    val byId = LinkedHashMap<String, WorkfloorMessage>()
    for (item in current) byId[item.id] = item
    for (item in incoming) byId[item.id] = item
    val sorted = byId.values.sortedBy { it.seq }
    return if (sorted.size > max) sorted.takeLast(max) else sorted
}

fun chatStamp(iso: String): String {
    val time = try {
        OffsetDateTime.parse(iso).toInstant().atZone(ZoneId.systemDefault()).toLocalTime()
    } catch (_: Exception) {
        try {
            Instant.parse(iso).atZone(ZoneId.systemDefault()).toLocalTime()
        } catch (_: Exception) {
            return ""
        }
    }
    return time.format(DateTimeFormatter.ofPattern("HH:mm:ss"))
}

/** Sender and target labels, matching dashboard src/workfloor-chat.ts chatLineParts. */
fun chatLineParts(item: WorkfloorMessage, nameOf: (String) -> String): Pair<String, String> =
    when (item.kind) {
        "operator" -> "Operator" to (item.to?.takeIf { it.isNotEmpty() }?.let(nameOf) ?: "FLOOR")
        "agent_chat" -> nameOf(item.from) to "CHAT"
        else -> nameOf(item.from) to nameOf(item.to ?: "")
    }
