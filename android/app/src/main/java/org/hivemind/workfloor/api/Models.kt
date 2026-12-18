package org.hivemind.workfloor.api

import org.json.JSONArray
import org.json.JSONObject

data class Project(val id: String, val title: String)

data class WorkfloorMessage(
    val id: String,
    val seq: Int,
    val kind: String,
    val from: String,
    val to: String?,
    val text: String,
    val createdAt: String,
    val demo: Boolean,
    val mentions: List<String>,
)

data class WorkfloorPage(val items: List<WorkfloorMessage>, val cursor: Int?)

data class CaptureHealth(val state: String, val quarantinedEventCount: Int?, val missingSources: Int)

data class CurrentTask(val id: String, val title: String?, val status: String, val progress: Int?, val summary: String?)

data class StudioAgent(
    val id: String,
    val displayName: String,
    val colorToken: String?,
    val effectiveRole: String?,
    val zone: String?,
    val description: String?,
    val status: String,
    val presence: String,
    val runId: String?,
    val runStatus: String?,
    val captureHealth: CaptureHealth?,
    val runtimeRole: String?,
    val runtimeName: String?,
    val currentTask: CurrentTask?,
    val taskCount: Int,
    val toolNames: List<String>,
    val currentToolName: String?,
    val editCount: Int,
    val recentActivityLabel: String?,
    val summary: String?,
    val summaryOrigin: String?,
)

data class StudioSnapshot(val agents: List<StudioAgent>, val onlineAgents: Int, val generatedAt: Long)

object JsonParsers {
    private fun nullableInt(obj: JSONObject, key: String): Int? =
        if (!obj.has(key) || obj.isNull(key)) null else obj.optInt(key)

    private fun nullableString(obj: JSONObject, key: String): String? =
        if (!obj.has(key) || obj.isNull(key)) null else obj.optString(key).ifEmpty { null }

    private fun strings(array: JSONArray?): List<String> {
        if (array == null) return emptyList()
        val out = mutableListOf<String>()
        for (i in 0 until array.length()) if (!array.isNull(i)) out += array.optString(i)
        return out
    }

    fun parseProjects(data: Any?): List<Project> {
        val array = data as? JSONArray ?: return emptyList()
        val out = mutableListOf<Project>()
        for (i in 0 until array.length()) {
            val item = array.optJSONObject(i) ?: continue
            val id = item.optString("id")
            if (id.isNotEmpty()) out += Project(id, item.optString("title", id))
        }
        return out
    }

    fun parseWorkfloorMessage(obj: JSONObject): WorkfloorMessage = WorkfloorMessage(
        id = obj.optString("id"),
        seq = obj.optInt("seq"),
        kind = obj.optString("kind"),
        from = obj.optString("from"),
        to = nullableString(obj, "to"),
        text = obj.optString("text"),
        createdAt = obj.optString("created_at"),
        demo = obj.optBoolean("demo", false),
        mentions = strings(obj.optJSONArray("mentions")),
    )

    fun parseWorkfloorPage(data: Any?): WorkfloorPage {
        val obj = data as? JSONObject ?: return WorkfloorPage(emptyList(), null)
        val items = mutableListOf<WorkfloorMessage>()
        val array = obj.optJSONArray("items")
        if (array != null) {
            for (i in 0 until array.length()) {
                val item = array.optJSONObject(i) ?: continue
                items += parseWorkfloorMessage(item)
            }
        }
        return WorkfloorPage(items, nullableInt(obj, "cursor"))
    }

    fun parseStudioAgent(obj: JSONObject): StudioAgent {
        val health = obj.optJSONObject("capture_health")?.let {
            CaptureHealth(
                state = it.optString("state", "unknown"),
                quarantinedEventCount = nullableInt(it, "quarantined_event_count"),
                missingSources = it.optInt("missing_sources", 0),
            )
        }
        val task = obj.optJSONObject("current_task")?.let {
            CurrentTask(
                id = it.optString("id"),
                title = nullableString(it, "title"),
                status = it.optString("status"),
                progress = nullableInt(it, "progress"),
                summary = nullableString(it, "summary"),
            )
        }
        val binding = obj.optJSONObject("runtime_binding")
        val tools = obj.optJSONArray("tools")
        val toolNames = mutableListOf<String>()
        if (tools != null) {
            for (i in 0 until tools.length()) {
                tools.optJSONObject(i)?.optString("name")?.takeIf { it.isNotEmpty() }?.let { toolNames += it }
            }
        }
        val edits = obj.optJSONArray("recent_edits")
        return StudioAgent(
            id = obj.optString("id"),
            displayName = obj.optString("display_name").ifEmpty { obj.optString("id") },
            colorToken = nullableString(obj, "base_color_token"),
            effectiveRole = nullableString(obj, "effective_role"),
            zone = nullableString(obj, "zone"),
            description = nullableString(obj, "description"),
            status = obj.optString("status"),
            presence = obj.optString("presence", "unknown"),
            runId = nullableString(obj, "run_id"),
            runStatus = nullableString(obj, "run_status"),
            captureHealth = health,
            runtimeRole = binding?.let { nullableString(it, "role") },
            runtimeName = binding?.let { nullableString(it, "runtime") ?: nullableString(it, "harness") },
            currentTask = task,
            taskCount = obj.optJSONArray("tasks")?.length() ?: 0,
            toolNames = toolNames,
            currentToolName = obj.optJSONObject("current_tool")?.optString("name")?.ifEmpty { null },
            editCount = edits?.length() ?: 0,
            recentActivityLabel = obj.optJSONObject("recent_activity")?.optString("label")?.ifEmpty { null },
            summary = nullableString(obj, "summary"),
            summaryOrigin = nullableString(obj, "summary_origin"),
        )
    }

    fun parseStudioSnapshot(data: Any?): StudioSnapshot {
        val obj = data as? JSONObject ?: return StudioSnapshot(emptyList(), 0, 0L)
        val agents = mutableListOf<StudioAgent>()
        val array = obj.optJSONArray("agents")
        if (array != null) {
            for (i in 0 until array.length()) {
                val item = array.optJSONObject(i) ?: continue
                if (item.optString("id").isNotEmpty()) agents += parseStudioAgent(item)
            }
        }
        return StudioSnapshot(
            agents = agents,
            onlineAgents = obj.optJSONObject("counts")?.optInt("online_agents", 0) ?: 0,
            generatedAt = obj.optLong("generated_at", 0L),
        )
    }
}
