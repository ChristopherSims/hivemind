package org.hivemind.workfloor

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import org.hivemind.workfloor.api.ApiException
import org.hivemind.workfloor.api.ChatController
import org.hivemind.workfloor.api.StudioController
import org.hivemind.workfloor.api.WorkfloorMessage
import org.hivemind.workfloor.api.WorkfloorPage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

@OptIn(ExperimentalCoroutinesApi::class)
class ChatControllerTest {
    private val dispatcher = StandardTestDispatcher()

    private fun msg(id: String, seq: Int, text: String = "t$id") =
        WorkfloorMessage(id, seq, "operator", "operator", null, text, "2026-12-18T01:02:03Z", false, emptyList())

    @Test fun loadInitialMergesPageAndStoresCursor() = runTest(dispatcher) {
        val repo = FakeRepository(page = WorkfloorPage(listOf(msg("a", 1), msg("b", 2)), 2))
        val controller = ChatController(repo, "p1", dispatcher)
        controller.loadInitial()
        val state = controller.state.value
        assertEquals(listOf("a", "b"), state.items.map { it.id })
        assertEquals(2, state.cursor)
        assertFalse(state.loading)
        assertNull(state.error)
        assertEquals("p1" to null, repo.messageCalls.last())
    }

    @Test fun pollRequestsAfterCursorAndAppends() = runTest(dispatcher) {
        val repo = FakeRepository(page = WorkfloorPage(listOf(msg("a", 1)), 1))
        val controller = ChatController(repo, "p1", dispatcher)
        controller.loadInitial()
        repo.page = WorkfloorPage(listOf(msg("b", 2), msg("c", 3)), 3)
        controller.poll()
        assertEquals(listOf("a", "b", "c"), controller.state.value.items.map { it.id })
        assertEquals(3, controller.state.value.cursor)
        assertEquals("p1" to 1, repo.messageCalls.last())
    }

    @Test fun pollIgnoresEmptyPagesAndSwallowsErrors() = runTest(dispatcher) {
        val repo = FakeRepository(page = WorkfloorPage(listOf(msg("a", 1)), 1))
        val controller = ChatController(repo, "p1", dispatcher)
        controller.loadInitial()
        repo.page = WorkfloorPage(emptyList(), null)
        controller.poll()
        assertEquals(1, controller.state.value.cursor)
        repo.failOnPage = IOException("offline")
        controller.poll()
        assertNull(controller.state.value.error)
        assertEquals(1, controller.state.value.items.size)
    }

    @Test fun sendNormalizesUsesTargetAndAppendsItem() = runTest(dispatcher) {
        val repo = FakeRepository(page = WorkfloorPage(listOf(msg("a", 1)), 1))
        val controller = ChatController(repo, "p1", dispatcher)
        controller.loadInitial()
        controller.setTarget("ag1")
        repo.nextSent = WorkfloorMessage("s", 5, "operator", "operator", "ag1", "hi there", "2026-12-18T01:02:03Z", false, emptyList())
        val ok = controller.send(" hi\nthere ")
        assertTrue(ok)
        assertEquals(Triple("p1", "ag1", "hi there"), repo.sent.last())
        // The cursor stays put on send so the next poll can still fetch rows created
        // between the last poll and this send (mergeChatHistory dedupes the sent item).
        assertEquals(1, controller.state.value.cursor)
        assertEquals(listOf("a", "s"), controller.state.value.items.map { it.id })
        assertFalse(controller.state.value.sending)
    }

    @Test fun pollAfterSendStillFetchesRowsInterleavedBeforeTheSentItem() = runTest(dispatcher) {
        val repo = FakeRepository(page = WorkfloorPage(listOf(msg("a", 1)), 1))
        val controller = ChatController(repo, "p1", dispatcher)
        controller.loadInitial()
        // Another client's row (seq 2) arrives after our last poll; our send gets seq 5.
        val sent = WorkfloorMessage("s", 5, "operator", "operator", null, "mine", "2026-12-18T01:02:05Z", false, emptyList())
        repo.nextSent = sent
        assertTrue(controller.send("mine"))
        assertEquals(1, controller.state.value.cursor)
        repo.page = WorkfloorPage(listOf(msg("b", 2), sent), 5)
        controller.poll()
        assertEquals("p1" to 1, repo.messageCalls.last())
        assertEquals(listOf("a", "b", "s"), controller.state.value.items.map { it.id })
        assertEquals(5, controller.state.value.cursor)
    }

    @Test fun sendRejectsBlankAndMapsErrors() = runTest(dispatcher) {
        val repo = FakeRepository()
        val controller = ChatController(repo, "p1", dispatcher)
        assertFalse(controller.send("   \n "))
        assertTrue(repo.sent.isEmpty())

        repo.failOnSend = ApiException(401, "authentication_required")
        assertFalse(controller.send("hello"))
        assertEquals(StudioController.SESSION_MESSAGE, controller.state.value.error)
        assertFalse(controller.state.value.sending)

        repo.failOnSend = ApiException(422, "invalid_request")
        assertFalse(controller.send("hello"))
        assertEquals("Message failed (invalid_request)", controller.state.value.error)
    }

    @Test fun loadInitialMapsErrors() = runTest(dispatcher) {
        val repo = FakeRepository().apply { failOnPage = ApiException(403, "csrf_required") }
        val controller = ChatController(repo, "p1", dispatcher)
        controller.loadInitial()
        assertEquals(StudioController.SESSION_MESSAGE, controller.state.value.error)
        assertFalse(controller.state.value.loading)

        val repo2 = FakeRepository().apply { failOnPage = IOException("down") }
        val c2 = ChatController(repo2, "p1", dispatcher)
        c2.loadInitial()
        assertEquals("Unable to reach server", c2.state.value.error)
    }
}
