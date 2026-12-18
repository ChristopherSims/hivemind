package org.hivemind.workfloor

import com.sun.net.httpserver.HttpServer
import org.hivemind.workfloor.api.ApiException
import org.hivemind.workfloor.api.HivemindApi
import org.hivemind.workfloor.api.JsonParsers
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.net.InetSocketAddress

class HivemindApiTest {
    data class Captured(val method: String, val path: String, val headers: Map<String, String>, val body: String)

    private lateinit var server: HttpServer
    private lateinit var origin: String
    private val requests = mutableListOf<Captured>()
    private var sessionCalls = 0
    private var rejectNextPostWith403 = false
    private var postAuthFailure = false

    @Before fun start() {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        origin = "http://127.0.0.1:${server.address.port}"
        server.createContext("/") { exchange ->
            val body = exchange.requestBody.bufferedReader().readText()
            val headers = exchange.requestHeaders.entries.associate { it.key.lowercase() to it.value.joinToString(",") }
            requests += Captured(exchange.requestMethod, exchange.requestURI.toString(), headers, body)
            val (status, payload) = respond(exchange.requestMethod, exchange.requestURI.path, headers, body)
            val bytes = payload.toString().toByteArray()
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(status, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.start()
    }

    @After fun stop() {
        server.stop(0)
    }

    private fun envelope(data: Any): String =
        JSONObject().put("protocol", "hivemind").put("protocol_version", "0.1.0").put("request_id", "r").put("data", data).toString()

    private fun error(status: Int, code: String): Pair<Int, String> =
        status to JSONObject().put("protocol", "hivemind").put("error", JSONObject().put("code", code)).toString()

    private fun respond(method: String, path: String, headers: Map<String, String>, body: String): Pair<Int, String> {
        if (method == "GET" && path == "/v1/session") {
            sessionCalls++
            return 200 to envelope(JSONObject().put("csrf_token", "tok-$sessionCalls").put("role", "admin"))
        }
        if (method == "GET" && path == "/v1/projects") {
            return 200 to envelope(JSONArray().put(JSONObject().put("id", "p1").put("title", "Alpha")))
        }
        if (method == "GET" && path.startsWith("/v1/projects/p1/workfloor-messages")) {
            val item = JSONObject().put("id", "m1").put("seq", 1).put("kind", "operator")
                .put("from", "operator").put("to", JSONObject.NULL).put("text", "hello")
                .put("created_at", "2026-12-18T01:02:03Z")
            return 200 to envelope(JSONObject().put("items", JSONArray().put(item)).put("cursor", 1))
        }
        if (method == "POST" && path == "/v1/projects/p1/workfloor-messages") {
            if (postAuthFailure) return error(401, "authentication_required")
            if (rejectNextPostWith403) {
                rejectNextPostWith403 = false
                return error(403, "csrf_required")
            }
            val parsed = JSONObject(body)
            val item = JSONObject().put("id", "m2").put("seq", 2).put("kind", "operator")
                .put("from", "operator").put("to", parsed.opt("to")).put("text", parsed.optString("text"))
                .put("created_at", "2026-12-18T01:02:04Z")
            return 200 to envelope(item)
        }
        return error(404, "not_found")
    }

    private fun api() = HivemindApi(origin, {}, { "hivemind_session=abc" })

    @Test fun refreshSessionAndPostSendsCookieCsrfAndIdempotencyKey() {
        val api = api()
        assertEquals("tok-1", api.refreshSession())
        val item = api.sendWorkfloorMessage("p1", null, " hi\nthere ")
        assertEquals("m2", item.id)
        assertEquals("hi there", item.text)
        val post = requests.last { it.method == "POST" }
        assertEquals("hivemind_session=abc", post.headers["cookie"])
        assertEquals("tok-1", post.headers["x-csrf-token"])
        assertTrue(post.headers["idempotency-key"].orEmpty().isNotEmpty())
        assertNull(post.headers["x-hivemind-instance"])
        val sent = JSONObject(post.body)
        assertTrue(sent.isNull("to"))
        assertEquals("hi there", sent.getString("text"))
    }

    @Test fun projectsAndIncrementalMessagesQuery() {
        val api = api()
        val projects = api.projects()
        assertEquals(listOf("p1"), projects.map { it.id })
        assertEquals("Alpha", projects.first().title)
        val page = api.workfloorMessages("p1", 42, 200)
        assertEquals(1, page.items.size)
        assertEquals(1, page.cursor)
        val get = requests.last()
        assertTrue(get.path.contains("limit=200"))
        assertTrue(get.path.contains("after=42"))
    }

    @Test fun csrf403RefreshesOnceAndRetries() {
        val api = api()
        api.refreshSession()
        rejectNextPostWith403 = true
        val item = api.sendWorkfloorMessage("p1", "ag1", "retry me")
        assertEquals("retry me", item.text)
        assertEquals(2, sessionCalls)
        val posts = requests.filter { it.method == "POST" }
        assertEquals(2, posts.size)
        assertEquals(posts[0].headers["idempotency-key"], posts[1].headers["idempotency-key"])
        assertTrue(posts[0].headers["idempotency-key"].orEmpty().isNotEmpty())
    }

    @Test fun authFailureMapsToApiException() {
        val api = api()
        api.refreshSession()
        postAuthFailure = true
        val error = assertThrows(ApiException::class.java) { api.sendWorkfloorMessage("p1", null, "x") }
        assertEquals(401, error.status)
        assertEquals("authentication_required", error.code)
    }

    @Test fun parsesEmptyWorkfloorPageWithNullCursor() {
        val page = JsonParsers.parseWorkfloorPage(JSONObject("{\"items\":[],\"cursor\":null}"))
        assertEquals(0, page.items.size)
        assertNull(page.cursor)
        assertNull(JsonParsers.parseWorkfloorPage(null).cursor)
    }
}
