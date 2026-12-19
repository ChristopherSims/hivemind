package org.hivemind.workfloor.ui

import org.hivemind.workfloor.api.CaptureHealth
import org.hivemind.workfloor.api.StudioAgent

private val TERMINAL_RUN = setOf("completed", "failed", "cancelled")
private val ATTENTION_STATUS = setOf("blocked", "waiting_input", "paused", "failed")
private val PALETTE = setOf("blue", "teal", "violet", "coral", "green", "magenta")

fun presenceLabel(presence: String): String = when (presence) {
    "online" -> "Online"
    "stale" -> "Stale heartbeat"
    "offline" -> "Offline"
    else -> "Presence unknown"
}

fun isLive(agent: StudioAgent): Boolean = agent.runId != null && agent.runStatus !in TERMINAL_RUN

fun needsAttention(agent: StudioAgent): Boolean =
    agent.status in ATTENTION_STATUS || (isLive(agent) && (agent.presence == "stale" || agent.presence == "offline"))

fun activityLine(agent: StudioAgent): String = when {
    agent.currentToolName != null -> "Running ${agent.currentToolName}"
    !agent.summary.isNullOrEmpty() -> agent.summary!!
    !agent.currentTask?.summary.isNullOrEmpty() -> agent.currentTask?.summary!!
    !agent.recentActivityLabel.isNullOrEmpty() -> agent.recentActivityLabel!!
    isLive(agent) -> "Live run, no reported summary yet"
    else -> "No reported activity"
}

fun attributionNote(summaryOrigin: String?): String = when (summaryOrigin) {
    "task_checkpoint" -> "Agent self-report (task checkpoint)"
    "agent_reported" -> "Agent self-report"
    else -> "Origin unknown"
}

fun progressLabel(progress: Int?): String = if (progress != null) "$progress% self-reported" else "Progress unknown"

data class CaptureNote(val state: String, val label: String, val detail: String?)

fun captureNote(agent: StudioAgent): CaptureNote? {
    if (agent.runId == null) return null
    val health: CaptureHealth = agent.captureHealth ?: CaptureHealth("unknown", null, 0)
    val label = when (health.state) {
        "healthy" -> "Capture healthy"
        "gaps" -> "Capture gaps"
        else -> "Capture unmeasured"
    }
    val parts = mutableListOf<String>()
    if (health.missingSources > 0) {
        parts += "${health.missingSources} source sequence gap" + (if (health.missingSources == 1) "" else "s")
    }
    val quarantined = health.quarantinedEventCount ?: 0
    if (quarantined > 0) {
        parts += "$quarantined quarantined event" + (if (quarantined == 1) "" else "s")
    }
    val detail = if (health.state == "gaps") {
        parts.joinToString(" \u00b7 ").ifEmpty { "Runtime reported gaps without detail" }
    } else {
        null
    }
    return CaptureNote(health.state, label, detail)
}

fun statusBarSummary(agents: List<StudioAgent>, online: Int): String {
    val working = agents.count { isLive(it) && !needsAttention(it) }
    if (working > 0) return "$working working"
    if (online > 0) return "$online online"
    return "${agents.size} agent" + (if (agents.size == 1) "" else "s")
}

/** Header reading for the Agents tab: presence summary plus an itemised stale count. */
fun agentsTabSummary(agents: List<StudioAgent>, online: Int): String {
    val base = statusBarSummary(agents, online)
    val stale = agents.count { it.presence == "stale" }
    return if (stale > 0) "$base, $stale stale heartbeat" + (if (stale == 1) "" else "s") else base
}

/** Palette token for a card accent: nexus wins, then a known base_color_token, else null. */
fun agentColorToken(agent: StudioAgent): String? = when {
    agent.effectiveRole == "nexus" -> "nexus"
    agent.colorToken in PALETTE -> agent.colorToken
    else -> null
}

fun agentRoleLabel(agent: StudioAgent): String =
    if (agent.effectiveRole == "nexus") "Nexus" else (agent.effectiveRole?.ifEmpty { null } ?: "Agent")
