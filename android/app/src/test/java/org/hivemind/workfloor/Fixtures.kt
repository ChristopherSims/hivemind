package org.hivemind.workfloor

import org.hivemind.workfloor.api.CurrentTask
import org.hivemind.workfloor.api.StudioAgent

fun fixtureAgent(
    id: String = "a1",
    displayName: String = "Nova",
    presence: String = "online",
    status: String = "working",
    runId: String? = "r1",
    runStatus: String? = "running",
    colorToken: String? = "blue",
    effectiveRole: String? = "worker",
    currentTask: CurrentTask? = null,
) = StudioAgent(
    id = id, displayName = displayName, colorToken = colorToken, effectiveRole = effectiveRole,
    zone = null, description = null, status = status, presence = presence, runId = runId,
    runStatus = runStatus, captureHealth = null, runtimeRole = null, runtimeName = null,
    currentTask = currentTask, taskCount = 0, toolNames = emptyList(), currentToolName = null,
    editCount = 0, recentActivityLabel = null, summary = null, summaryOrigin = null,
)
