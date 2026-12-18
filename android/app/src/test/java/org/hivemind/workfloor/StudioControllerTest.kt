package org.hivemind.workfloor

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import org.hivemind.workfloor.api.ApiException
import org.hivemind.workfloor.api.StudioController
import org.hivemind.workfloor.api.StudioSnapshot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

@OptIn(ExperimentalCoroutinesApi::class)
class StudioControllerTest {
    private val dispatcher = StandardTestDispatcher()

    @Test fun pollFillsAgentsAndSetsLoaded() = runTest(dispatcher) {
        val repo = FakeRepository(studio = StudioSnapshot(listOf(fixtureAgent("a1")), 1, 10L))
        val controller = StudioController(repo, { "p1" }, dispatcher)
        controller.poll()
        val state = controller.state.value
        assertEquals(listOf("a1"), state.agents.map { it.id })
        assertEquals(1, state.onlineAgents)
        assertTrue(state.loaded)
        assertNull(state.error)
    }

    @Test fun failedPollKeepsPreviousAgentsAndSetsError() = runTest(dispatcher) {
        val repo = FakeRepository(studio = StudioSnapshot(listOf(fixtureAgent("a1")), 1, 10L))
        val controller = StudioController(repo, { "p1" }, dispatcher)
        controller.poll()
        repo.failOnStudio = IOException("boom")
        controller.poll()
        assertEquals(listOf("a1"), controller.state.value.agents.map { it.id })
        assertEquals("Unable to reach server", controller.state.value.error)
    }

    @Test fun authFailureShowsSessionMessage() = runTest(dispatcher) {
        val repo = FakeRepository().apply { failOnStudio = ApiException(401, "authentication_required") }
        val controller = StudioController(repo, { "p1" }, dispatcher)
        controller.poll()
        assertEquals(StudioController.SESSION_MESSAGE, controller.state.value.error)
    }

    @Test fun otherApiFailureShowsCode() = runTest(dispatcher) {
        val repo = FakeRepository().apply { failOnStudio = ApiException(500, "internal_error") }
        val controller = StudioController(repo, { "p1" }, dispatcher)
        controller.poll()
        assertEquals("Unable to load agents (internal_error)", controller.state.value.error)
    }

    @Test fun emptyProjectSkipsCall() = runTest(dispatcher) {
        val repo = FakeRepository()
        val controller = StudioController(repo, { "" }, dispatcher)
        controller.poll()
        assertEquals(0, repo.studioCalls)
        assertEquals(0, controller.state.value.agents.size)
    }

    @Test fun resetClearsRosterOnProjectSwitch() = runTest(dispatcher) {
        val repo = FakeRepository(studio = StudioSnapshot(listOf(fixtureAgent("a1")), 1, 10L))
        val controller = StudioController(repo, { "p1" }, dispatcher)
        controller.poll()
        assertEquals(1, controller.state.value.agents.size)
        controller.reset()
        assertEquals(0, controller.state.value.agents.size)
        assertTrue(!controller.state.value.loaded)
        assertNull(controller.state.value.error)
    }
}
