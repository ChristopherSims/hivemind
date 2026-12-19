package org.hivemind.workfloor

import org.hivemind.workfloor.api.CaptureHealth
import org.hivemind.workfloor.api.CurrentTask
import org.hivemind.workfloor.api.StudioAgent
import org.hivemind.workfloor.ui.activityLine
import org.hivemind.workfloor.ui.agentColorToken
import org.hivemind.workfloor.ui.agentRoleLabel
import org.hivemind.workfloor.ui.attributionNote
import org.hivemind.workfloor.ui.captureNote
import org.hivemind.workfloor.ui.isLive
import org.hivemind.workfloor.ui.needsAttention
import org.hivemind.workfloor.ui.presenceLabel
import org.hivemind.workfloor.ui.progressLabel
import org.hivemind.workfloor.ui.statusBarSummary
import org.hivemind.workfloor.ui.agentsTabSummary
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AgentRulesTest {
    private fun agent(
        id: String = "a1",
        displayName: String = "Nova",
        presence: String = "online",
        status: String = "working",
        runId: String? = "r1",
        runStatus: String? = "running",
        colorToken: String? = "blue",
        effectiveRole: String? = "worker",
        health: CaptureHealth? = null,
        task: CurrentTask? = null,
        tool: String? = null,
        summary: String? = null,
        summaryOrigin: String? = null,
        activity: String? = null,
    ) = StudioAgent(
        id = id, displayName = displayName, colorToken = colorToken, effectiveRole = effectiveRole,
        zone = null, description = null, status = status, presence = presence, runId = runId,
        runStatus = runStatus, captureHealth = health,
        currentTask = task, taskCount = 0, toolNames = emptyList(), currentToolName = tool,
        editCount = 0, recentActivityLabel = activity, summary = summary, summaryOrigin = summaryOrigin,
    )

    @Test fun presenceLabelsAreHonest() {
        assertEquals("Online", presenceLabel("online"))
        assertEquals("Stale heartbeat", presenceLabel("stale"))
        assertEquals("Offline", presenceLabel("offline"))
        assertEquals("Presence unknown", presenceLabel("unknown"))
        assertEquals("Presence unknown", presenceLabel("something-else"))
    }

    @Test fun liveMeansNonTerminalRun() {
        assertTrue(isLive(agent()))
        assertFalse(isLive(agent(runStatus = "completed")))
        assertFalse(isLive(agent(runStatus = "failed")))
        assertFalse(isLive(agent(runStatus = "cancelled")))
        assertFalse(isLive(agent(runId = null, runStatus = null)))
    }

    @Test fun activityLineFollowsDashboardPrecedence() {
        assertEquals("Running bash", activityLine(agent(tool = "bash")))
        assertEquals("Writing docs", activityLine(agent(summary = "Writing docs")))
        assertEquals(
            "Task summary",
            activityLine(agent(task = CurrentTask("t", "T", "working", null, "Task summary"))),
        )
        assertEquals("Edited file", activityLine(agent(activity = "Edited file")))
        assertEquals("Live run, no reported summary yet", activityLine(agent()))
        assertEquals("No reported activity", activityLine(agent(runId = null, runStatus = null)))
    }

    @Test fun progressLabelNeverInventsZero() {
        assertEquals("Progress unknown", progressLabel(null))
        assertEquals("40% self-reported", progressLabel(40))
    }

    @Test fun captureNoteLabelsAndDetails() {
        assertNull(captureNote(agent(runId = null, runStatus = null)))
        assertEquals("Capture unmeasured", captureNote(agent())?.label)
        assertEquals("Capture healthy", captureNote(agent(health = CaptureHealth("healthy", null, 0)))?.label)
        assertNull(captureNote(agent(health = CaptureHealth("healthy", 0, 0)))?.detail)
        val gaps = captureNote(agent(health = CaptureHealth("gaps", 2, 1)))
        assertEquals("Capture gaps", gaps?.label)
        assertEquals("1 source sequence gap \u00b7 2 quarantined events", gaps?.detail)
        val one = captureNote(agent(health = CaptureHealth("gaps", 1, 1)))
        assertEquals("1 source sequence gap \u00b7 1 quarantined event", one?.detail)
        val noDetail = captureNote(agent(health = CaptureHealth("gaps", null, 0)))
        assertEquals("Runtime reported gaps without detail", noDetail?.detail)
    }

    @Test fun needsAttentionUsesStatusAndStaleLive() {
        assertTrue(needsAttention(agent(status = "blocked")))
        assertTrue(needsAttention(agent(status = "waiting_input")))
        assertTrue(needsAttention(agent(presence = "stale")))
        assertTrue(needsAttention(agent(presence = "offline")))
        assertFalse(needsAttention(agent()))
        assertFalse(needsAttention(agent(runId = null, runStatus = null, presence = "offline")))
    }

    @Test fun statusBarSummaryPrefersWorkingThenOnlineThenCount() {
        assertEquals("1 working", statusBarSummary(listOf(agent()), 1))
        assertEquals("1 online", statusBarSummary(listOf(agent(runId = null, runStatus = null, presence = "online")), 1))
        assertEquals("1 agent", statusBarSummary(listOf(agent(runId = null, runStatus = null, presence = "offline")), 0))
        assertEquals("2 agents", statusBarSummary(listOf(
            agent(runId = null, runStatus = null), agent(id = "a2", runId = null, runStatus = null),
        ), 0))
    }

    @Test fun summaryNamesStaleHeartbeatsAlongsidePresence() {
        val two = listOf(
            agent(presence = "online", status = "idle", runId = null, runStatus = null),
            agent(id = "a2", presence = "stale", status = "idle", runId = null, runStatus = null),
        )
        assertEquals("2 online, 1 stale heartbeat", agentsTabSummary(two, 2))
        val working = listOf(agent())
        assertEquals("1 working", agentsTabSummary(working, 1))
    }

    @Test fun colourAndRoleFallbacks() {
        assertEquals("nexus", agentColorToken(agent(effectiveRole = "nexus", colorToken = "blue")))
        assertEquals("blue", agentColorToken(agent()))
        assertNull(agentColorToken(agent(colorToken = "chartreuse")))
        assertNull(agentColorToken(agent(colorToken = null)))
        assertEquals("Nexus", agentRoleLabel(agent(effectiveRole = "nexus")))
        assertEquals("Agent", agentRoleLabel(agent(effectiveRole = null)))
        assertEquals("Agent", agentRoleLabel(agent(effectiveRole = "")))
        assertEquals("worker", agentRoleLabel(agent()))
        assertEquals("Agent self-report (task checkpoint)", attributionNote("task_checkpoint"))
        assertEquals("Agent self-report", attributionNote("agent_reported"))
        assertEquals("Origin unknown", attributionNote(null))
    }
}
