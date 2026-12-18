package org.hivemind.workfloor

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import kotlinx.coroutines.Dispatchers
import org.hivemind.workfloor.api.CurrentTask
import org.hivemind.workfloor.api.StudioController
import org.hivemind.workfloor.api.StudioSnapshot
import org.hivemind.workfloor.ui.AgentsTab
import org.hivemind.workfloor.ui.HivemindTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class AgentsTabTest {
    @get:Rule val compose = createComposeRule()

    @Test fun showsHonestCardLabelsForLiveAndUnknownAgents() {
        val nova = testAgent(
            id = "a1", displayName = "Nova", presence = "online",
            currentTask = CurrentTask("t1", "Build the Agents tab", "in_progress", null, null),
        )
        val echo = testAgent(
            id = "a2", displayName = "Echo", presence = "unknown", status = "idle",
            runId = null, runStatus = null, effectiveRole = null, colorToken = null,
        )
        val repo = TestRepository(studio = StudioSnapshot(listOf(nova, echo), 1, 0L))
        val controller = StudioController(repo, { "p1" }, Dispatchers.IO)
        compose.setContent {
            HivemindTheme { AgentsTab(controller, onMessage = {}, pollMillis = null) }
        }
        compose.waitUntil(4000) { controller.state.value.loaded }
        compose.waitForIdle()
        compose.onNodeWithText("Nova").assertExists()
        compose.onNodeWithText("Online", substring = true).assertExists()
        compose.onNodeWithText("Progress unknown").assertExists()
        compose.onNodeWithText("Echo").assertExists()
        compose.onNodeWithText("Presence unknown", substring = true).assertExists()
        compose.onNodeWithText("1 working").assertExists()
        assertTrue(
            "must never render an invented 0%",
            compose.onAllNodesWithText("0%", substring = true).fetchSemanticsNodes().isEmpty(),
        )
    }

    @Test fun cardOpensDetailAndMessageInvokesCallback() {
        var messaged: String? = null
        val nova = testAgent(
            id = "a1", displayName = "Nova", presence = "online",
            currentTask = CurrentTask("t1", "Build", "in_progress", null, null),
        )
        val repo = TestRepository(studio = StudioSnapshot(listOf(nova), 1, 0L))
        val controller = StudioController(repo, { "p1" }, Dispatchers.IO)
        compose.setContent {
            HivemindTheme { AgentsTab(controller, onMessage = { messaged = it.id }, pollMillis = null) }
        }
        compose.waitUntil(4000) { controller.state.value.loaded }
        compose.waitForIdle()
        compose.onNodeWithTag("agent_card_a1").performClick()
        compose.waitUntil(4000) {
            compose.onAllNodesWithTag("agent_message_button").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("agent_message_button").performClick()
        compose.waitForIdle()
        assertEquals("a1", messaged)
    }

    @Test fun showsEmptyStateWithoutAgents() {
        val repo = TestRepository(studio = StudioSnapshot(emptyList(), 0, 0L))
        val controller = StudioController(repo, { "p1" }, Dispatchers.IO)
        compose.setContent {
            HivemindTheme { AgentsTab(controller, onMessage = {}, pollMillis = null) }
        }
        compose.waitUntil(4000) { controller.state.value.loaded }
        compose.waitForIdle()
        compose.onNodeWithText("No agents in this workspace yet.").assertExists()
    }
}
