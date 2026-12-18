package org.hivemind.workfloor

import org.hivemind.workfloor.api.HivemindRepository
import org.hivemind.workfloor.api.Project
import org.hivemind.workfloor.api.StudioSnapshot
import org.hivemind.workfloor.api.WorkfloorMessage
import org.hivemind.workfloor.api.WorkfloorPage

class FakeRepository(
    var projectsList: List<Project> = listOf(Project("p1", "Alpha")),
    var page: WorkfloorPage = WorkfloorPage(emptyList(), null),
    var studio: StudioSnapshot = StudioSnapshot(emptyList(), 0, 0L),
) : HivemindRepository {
    val sent = mutableListOf<Triple<String, String?, String>>()
    val messageCalls = mutableListOf<Pair<String, Int?>>()
    var sessionCalls = 0
    var studioCalls = 0
    var failOnSession: Exception? = null
    var failOnPage: Exception? = null
    var failOnSend: Exception? = null
    var failOnStudio: Exception? = null
    var nextSent: WorkfloorMessage? = null

    override fun refreshSession(): String {
        sessionCalls++
        failOnSession?.let { throw it }
        return "csrf"
    }

    override fun projects(): List<Project> = projectsList

    override fun workfloorMessages(projectId: String, after: Int?, limit: Int): WorkfloorPage {
        messageCalls += projectId to after
        failOnPage?.let { throw it }
        return page
    }

    override fun sendWorkfloorMessage(projectId: String, to: String?, text: String): WorkfloorMessage {
        sent += Triple(projectId, to, text)
        failOnSend?.let { throw it }
        return nextSent ?: WorkfloorMessage(
            "sent-1", 999, "operator", "operator", to, text, "2026-12-18T00:00:00Z", false, emptyList(),
        )
    }

    override fun agentStudio(projectId: String): StudioSnapshot {
        studioCalls++
        failOnStudio?.let { throw it }
        return studio
    }
}
