package org.hivemind.workfloor

import org.hivemind.workfloor.api.CaptureHealth
import org.hivemind.workfloor.api.CurrentTask
import org.hivemind.workfloor.api.HivemindRepository
import org.hivemind.workfloor.api.ApiException
import org.hivemind.workfloor.api.Project
import org.hivemind.workfloor.api.StudioAgent
import org.hivemind.workfloor.api.StudioSnapshot
import org.hivemind.workfloor.api.WorkfloorMessage
import org.hivemind.workfloor.api.WorkfloorPage

class TestRepository(
    var projectsList: List<Project> = listOf(Project("p1", "Alpha")),
    var page: WorkfloorPage = WorkfloorPage(emptyList(), null),
    var studio: StudioSnapshot = StudioSnapshot(emptyList(), 0, 0L),
) : HivemindRepository {
    val sent = mutableListOf<Triple<String, String?, String?>>()
    var nextSent: WorkfloorMessage? = null
    var failOnSession: Exception? = null
    var sessionFailuresRemaining = 0
    var sessionCalls = 0

    override fun refreshSession(): String {
        sessionCalls++
        if (sessionFailuresRemaining > 0) {
            sessionFailuresRemaining--
            throw ApiException(401, "authentication_required")
        }
        failOnSession?.let { throw it }
        return "csrf"
    }

    override fun projects(): List<Project> = projectsList

    override fun workfloorMessages(projectId: String, after: Int?, limit: Int): WorkfloorPage = page

    override fun sendWorkfloorMessage(projectId: String, to: String?, text: String): WorkfloorMessage {
        sent += Triple(projectId, to, text)
        return nextSent ?: WorkfloorMessage(
            "sent-1", 999, "operator", "operator", to, text, "2026-12-18T00:00:00Z", false, emptyList(),
        )
    }

    override fun agentStudio(projectId: String): StudioSnapshot = studio
}

fun testAgent(
    id: String,
    displayName: String,
    presence: String = "online",
    status: String = "working",
    runId: String? = "r1",
    runStatus: String? = "running",
    colorToken: String? = "blue",
    effectiveRole: String? = "worker",
    currentTask: CurrentTask? = null,
    captureHealth: CaptureHealth? = null,
    summary: String? = null,
    summaryOrigin: String? = null,
    runtimeRole: String? = null,
    runtimeName: String? = null,
    taskCount: Int = 0,
    toolNames: List<String> = emptyList(),
    editCount: Int = 0,
) = StudioAgent(
    id = id, displayName = displayName, colorToken = colorToken, effectiveRole = effectiveRole,
    zone = null, description = null, status = status, presence = presence, runId = runId,
    runStatus = runStatus, captureHealth = captureHealth, runtimeRole = runtimeRole,
    runtimeName = runtimeName, currentTask = currentTask, taskCount = taskCount,
    toolNames = toolNames, currentToolName = null, editCount = editCount,
    recentActivityLabel = null, summary = summary, summaryOrigin = summaryOrigin,
)


class TestStore : PairingStore {
    private var currentIp: String? = null
    private var currentProject: String? = null
    val savedProjects = mutableListOf<String>()
    val keys = mutableMapOf<String, String>()

    override fun ip(): String? = currentIp
    override fun saveIp(ip: String) { currentIp = ip }
    override fun clearIp() { currentIp = null }
    override fun key(origin: String): String? = keys[origin]
    override fun saveKey(origin: String, key: String): Boolean { keys[origin] = key; return true }
    override fun project(): String? = currentProject
    override fun saveProject(id: String): Boolean { currentProject = id; savedProjects += id; return true }
}
