package org.hivemind.workfloor

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.requiredHeight
import androidx.compose.foundation.layout.requiredWidth
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.width
import org.hivemind.workfloor.api.ChatController
import org.hivemind.workfloor.api.StudioSnapshot
import org.hivemind.workfloor.api.WorkfloorMessage
import org.hivemind.workfloor.api.WorkfloorPage
import org.hivemind.workfloor.ui.ChatTab
import org.hivemind.workfloor.ui.HivemindTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class ChatTabTest {
    @get:Rule val compose = createComposeRule()

    @Test fun rendersMessagesAndSendsTrimmedText() {
        val agents = listOf(testAgent("a1", "Nova"), testAgent("a2", "Echo"))
        val repo = TestRepository(
            page = WorkfloorPage(
                listOf(
                    WorkfloorMessage("m1", 1, "operator", "operator", null, "Hello floor", "2026-12-18T01:02:03Z", false, emptyList()),
                    WorkfloorMessage("m2", 2, "agent_message", "a1", "a2", "Agent reply", "2026-12-18T01:02:04Z", false, emptyList()),
                ),
                2,
            ),
            studio = StudioSnapshot(agents, 2, 0L),
        )
        val controller = ChatController(repo, "p1")
        compose.setContent {
            HivemindTheme { ChatTab(controller, agents, pollMillis = null) }
        }
        compose.waitUntil(3000) { controller.state.value.items.size == 2 }
        compose.onNodeWithText("Hello floor").assertIsDisplayed()
        compose.onNodeWithText("Agent reply").assertIsDisplayed()
        compose.onNodeWithText("Floor").assertIsDisplayed()
        compose.onNodeWithText("Operator -> FLOOR").assertIsDisplayed()
        compose.onNodeWithText("Nova -> Echo").assertIsDisplayed()

        compose.onNodeWithTag("chat_input").performTextInput("  hi there  ")
        compose.onNodeWithTag("chat_send").performClick()
        compose.waitUntil(3000) { repo.sent.isNotEmpty() }
        assertEquals(Triple("p1", null, "hi there"), repo.sent.last())
        compose.waitUntil(3000) { controller.state.value.items.any { it.id == "sent-1" } && !controller.state.value.sending }
        compose.waitUntil(3000) {
            compose.onAllNodesWithTag("chat_row_sent-1").fetchSemanticsNodes().isNotEmpty()
        }
        compose.waitForIdle()
        compose.waitUntil(3000) {
            (compose.onNodeWithTag("chat_input").fetchSemanticsNode().config
                .getOrNull(SemanticsProperties.EditableText)?.text ?: "") == ""
        }
        compose.onNodeWithTag("chat_row_sent-1").assertExists()
        compose.onNodeWithText("hi there").assertExists()
    }

    @Test fun showsEmptyState() {
        val repo = TestRepository(page = WorkfloorPage(emptyList(), null))
        val controller = ChatController(repo, "p1")
        compose.setContent {
            HivemindTheme { ChatTab(controller, emptyList(), pollMillis = null) }
        }
        compose.waitUntil(3000) { !controller.state.value.loading }
        compose.onNodeWithText("No messages yet. Say hello to the floor.").assertIsDisplayed()
    }

    @Test fun bubblesStayWithinAReadableWidthOnATablet() {
        val agents = listOf(testAgent("a1", "Nova"))
        val repo = TestRepository(
            page = WorkfloorPage(
                listOf(
                    WorkfloorMessage("m1", 1, "operator", "operator", null, "Hello floor",
                        "2026-12-18T01:02:03Z", false, emptyList()),
                    WorkfloorMessage("m2", 2, "agent_message", "a1", null, "Agent reply",
                        "2026-12-18T01:02:04Z", false, emptyList()),
                ),
                2,
            ),
            studio = StudioSnapshot(agents, 1, 0L),
        )
        val controller = ChatController(repo, "p1")
        compose.setContent {
            HivemindTheme {
                Box(Modifier.requiredWidth(1280.dp).requiredHeight(800.dp)) {
                    ChatTab(controller, agents, pollMillis = null)
                }
            }
        }
        compose.waitUntil(3000) { controller.state.value.items.size == 2 }
        val operatorWidth = compose.onNodeWithTag("chat_row_m1").getUnclippedBoundsInRoot().width
        val agentWidth = compose.onNodeWithTag("chat_row_m2").getUnclippedBoundsInRoot().width
        // One dp of slack for pixel rounding at 250 dpi (620dp = 968.75px).
        assertTrue("operator bubble width $operatorWidth exceeds 620.dp", operatorWidth <= 620.dp + 1.dp)
        assertTrue("agent bubble width $agentWidth exceeds 620.dp", agentWidth <= 620.dp + 1.dp)
    }
}
