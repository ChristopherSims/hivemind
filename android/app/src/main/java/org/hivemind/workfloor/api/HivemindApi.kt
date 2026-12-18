package org.hivemind.workfloor.api

import org.hivemind.workfloor.PinnedTls
import org.hivemind.workfloor.Server
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.UUID
import javax.net.ssl.HttpsURLConnection

class ApiException(val status: Int, val code: String) : IOException("HTTP $status $code")

interface HivemindRepository {
    fun refreshSession(): String
    fun projects(): List<Project>
    fun workfloorMessages(projectId: String, after: Int?, limit: Int = 60): WorkfloorPage
    fun sendWorkfloorMessage(projectId: String, to: String?, text: String): WorkfloorMessage
    fun agentStudio(projectId: String): StudioSnapshot
}

class HivemindApi(
    private val origin: String,
    private val configureTls: (HttpsURLConnection) -> Unit,
    private val cookieProvider: () -> String?,
) : HivemindRepository {
    constructor(server: Server, savedKey: String?, cookieProvider: () -> String?) :
        this(server.origin, { PinnedTls(server) { savedKey }.configure(it) }, cookieProvider)

    companion object {
        /**
         * Reads the saved pin at request time: the WebView may persist the pin after this
         * client is created (manual-IP connect path), so a frozen null would fail closed forever.
         */
        fun pinned(
            server: Server,
            savedKeyProvider: () -> String?,
            cookieProvider: () -> String?,
        ): HivemindApi = HivemindApi(
            server.origin,
            { connection -> PinnedTls(server, savedKeyProvider).configure(connection) },
            cookieProvider,
        )
    }

    @Volatile
    private var csrfToken: String? = null

    override fun refreshSession(): String {
        val data = call("GET", "/v1/session") as? JSONObject ?: throw ApiException(401, "session_unavailable")
        val token = data.optString("csrf_token")
        if (token.isEmpty()) throw ApiException(401, "session_unavailable")
        csrfToken = token
        return token
    }

    override fun projects(): List<Project> = JsonParsers.parseProjects(call("GET", "/v1/projects"))

    override fun workfloorMessages(projectId: String, after: Int?, limit: Int): WorkfloorPage {
        val project = URLEncoder.encode(projectId, "UTF-8")
        val path = "/v1/projects/$project/workfloor-messages?limit=$limit" + (after?.let { "&after=$it" } ?: "")
        return JsonParsers.parseWorkfloorPage(call("GET", path))
    }

    override fun sendWorkfloorMessage(projectId: String, to: String?, text: String): WorkfloorMessage {
        val project = URLEncoder.encode(projectId, "UTF-8")
        val body = JSONObject().put("to", to ?: JSONObject.NULL).put("text", normalizeChatText(text))
        val item = call("POST", "/v1/projects/$project/workfloor-messages", body, UUID.randomUUID().toString()) as? JSONObject
            ?: throw ApiException(500, "empty_response")
        return JsonParsers.parseWorkfloorMessage(item)
    }

    override fun agentStudio(projectId: String): StudioSnapshot {
        val project = URLEncoder.encode(projectId, "UTF-8")
        return JsonParsers.parseStudioSnapshot(call("GET", "/v1/projects/$project/agent-studio"))
    }

    private fun call(method: String, path: String, body: JSONObject? = null, idempotencyKey: String? = null): Any? {
        if (method != "GET" && csrfToken == null) refreshSession()
        var attempt = 0
        while (true) {
            val connection = URL(origin + path).openConnection() as HttpURLConnection
            if (connection is HttpsURLConnection) configureTls(connection)
            connection.requestMethod = method
            connection.connectTimeout = 4000
            connection.readTimeout = 6000
            connection.useCaches = false
            connection.instanceFollowRedirects = false
            connection.setRequestProperty("Accept", "application/json")
            cookieProvider()?.let { connection.setRequestProperty("Cookie", it) }
            if (method != "GET") {
                connection.setRequestProperty("X-CSRF-Token", csrfToken ?: "")
                connection.setRequestProperty("Content-Type", "application/json")
                // Same key on the CSRF retry: the 403 is rejected before route execution, and a
                // stable key keeps server-side command dedupe effective if the first attempt applied.
                idempotencyKey?.let { connection.setRequestProperty("Idempotency-Key", it) }
                connection.doOutput = true
            }
            try {
                connection.connect()
                if (method != "GET") {
                    connection.outputStream.use { it.write((body ?: JSONObject()).toString().toByteArray(Charsets.UTF_8)) }
                }
                val status = connection.responseCode
                val stream = if (status in 200..299) connection.inputStream else connection.errorStream
                val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
                if (status == 403 && method != "GET" && attempt == 0) {
                    csrfToken = null
                    refreshSession()
                    attempt++
                    continue
                }
                val json = if (text.isNotEmpty()) JSONObject(text) else JSONObject()
                if (status !in 200..299) {
                    val code = json.optJSONObject("error")?.optString("code").orEmpty().ifEmpty { "http_$status" }
                    throw ApiException(status, code)
                }
                return json.opt("data")
            } finally {
                connection.disconnect()
            }
        }
    }
}
