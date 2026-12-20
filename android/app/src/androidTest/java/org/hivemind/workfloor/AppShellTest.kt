package org.hivemind.workfloor

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Text
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import org.hivemind.workfloor.api.ApiException
import org.hivemind.workfloor.api.Project
import org.hivemind.workfloor.api.StudioController
import org.hivemind.workfloor.api.StudioSnapshot
import org.hivemind.workfloor.api.WorkfloorPage
import org.hivemind.workfloor.ui.AppShell
import org.hivemind.workfloor.ui.HivemindTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class AppShellTest {
    @get:Rule val compose = createComposeRule()

    @Test fun showsTabsProjectPickerAndSwitchesDestinations() {
        val nova = testAgent("a1", "Nova")
        val repo = TestRepository(
            projectsList = listOf(Project("p1", "Alpha")),
            page = WorkfloorPage(emptyList(), null),
            studio = StudioSnapshot(listOf(nova), 1, 0L),
        )
        val store = TestStore()
        compose.setContent {
            HivemindTheme {
                AppShell(
                    server = Server("192.168.1.20"),
                    repository = repo,
                    store = store,
                    cookieProvider = { null },
                    onSessionLost = {},
                    dashboard = { id, onOpenWorkfloor ->
                        Text("stub-dashboard:$id", Modifier.clickable { onOpenWorkfloor() })
                    },
                    workfloor = { id, onOpenOverview ->
                        Text("stub-workfloor:$id", Modifier.clickable { onOpenOverview() })
                    },
                    chatPollMillis = null,
                    studioPollMillis = null,
                )
            }
        }
        compose.waitUntil(4000) { store.savedProjects.isNotEmpty() }
        compose.waitForIdle()
        compose.onNodeWithText("Alpha").assertExists()
        compose.onNodeWithText("Dashboard").assertExists()
        compose.onNodeWithText("Workfloor").assertExists()
        compose.onNodeWithText("Chat").assertExists()
        compose.onNodeWithText("Agents").assertExists()
        compose.onNodeWithText("stub-dashboard:p1").assertExists()

        compose.onNodeWithText("stub-dashboard:p1").performClick()
        compose.waitUntil(4000) {
            compose.onAllNodesWithText("stub-workfloor:p1").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("stub-workfloor:p1").assertExists()
        compose.onNodeWithText("stub-workfloor:p1").performClick()
        compose.waitUntil(4000) {
            compose.onAllNodesWithText("stub-dashboard:p1").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("stub-dashboard:p1").assertExists()

        compose.onNodeWithTag("tab_workfloor").performClick()
        compose.waitUntil(4000) {
            compose.onAllNodesWithText("stub-workfloor:p1").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("stub-workfloor:p1").assertExists()

        compose.onNodeWithTag("tab_chat").performClick()
        compose.waitUntil(4000) {
            compose.onAllNodesWithText("Message the floor").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("Message the floor").assertExists()
        // Studio polling is owned by AppShell: the Chat roster chip exists even though the
        // Agents tab was never opened.
        compose.waitUntil(4000) {
            compose.onAllNodesWithTag("chat_target_a1").fetchSemanticsNodes().isNotEmpty()
        }

        compose.onNodeWithTag("tab_agents").performClick()
        compose.waitUntil(4000) {
            compose.onAllNodesWithText("Nova").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("Nova").assertExists()
    }

    @Test fun topBarShowsAStatusChipAndHidesTheRawOrigin() {
        val repo = TestRepository(
            projectsList = listOf(Project("p1", "Alpha")),
            page = WorkfloorPage(emptyList(), null),
            studio = StudioSnapshot(listOf(testAgent("a1", "Nova")), 1, 0L),
        )
        val store = TestStore()
        val origin = Server("192.168.1.20").origin
        compose.setContent {
            HivemindTheme {
                AppShell(
                    server = Server("192.168.1.20"),
                    repository = repo,
                    store = store,
                    cookieProvider = { null },
                    onSessionLost = {},
                    dashboard = { id, _ -> Text("stub-dashboard:$id") },
                    workfloor = { id, _ -> Text("stub-workfloor:$id") },
                    chatPollMillis = null,
                    studioPollMillis = null,
                )
            }
        }
        compose.waitUntil(4000) { store.savedProjects.isNotEmpty() }
        compose.waitForIdle()
        compose.onNodeWithTag("server_status").assertExists()
        compose.onNodeWithText("Live").assertExists()
        assertTrue(
            compose.onAllNodesWithText(origin).fetchSemanticsNodes().isEmpty(),
        )
        compose.onNodeWithTag("server_status").performClick()
        compose.onNodeWithText(origin).assertExists()
    }

    @Test fun sessionLossCallsOnSessionLost() {
        val repo = TestRepository().apply { failOnSession = ApiException(401, "authentication_required") }
        var lost: String? = null
        compose.setContent {
            HivemindTheme {
                AppShell(
                    server = Server("192.168.1.20"),
                    repository = repo,
                    store = TestStore(),
                    cookieProvider = { "hivemind_session=abc" },
                    onSessionLost = { lost = it },
                    dashboard = { _, _ -> Text("stub") },
                    workfloor = { _, _ -> Text("stub-workfloor") },
                    chatPollMillis = null,
                    studioPollMillis = null,
                )
            }
        }
        compose.waitUntil(4000) { lost != null }
        assertEquals(StudioController.SESSION_MESSAGE, lost)
    }

    @Test fun waitsForDashboardSessionCookieBeforeKickingToConnect() {
        val repo = TestRepository(projectsList = listOf(Project("p1", "Alpha"))).apply {
            sessionFailuresRemaining = 1
        }
        var lost: String? = null
        compose.setContent {
            HivemindTheme {
                AppShell(
                    server = Server("192.168.1.20"),
                    repository = repo,
                    store = TestStore(),
                    cookieProvider = { null },
                    onSessionLost = { lost = it },
                    dashboard = { id, _ -> Text("stub-dashboard:$id") },
                    workfloor = { id, _ -> Text("stub-workfloor:$id") },
                    chatPollMillis = null,
                    studioPollMillis = null,
                )
            }
        }
        compose.waitUntil(6000) { repo.sessionCalls >= 2 }
        compose.waitUntil(4000) {
            compose.onAllNodesWithText("stub-dashboard:p1").fetchSemanticsNodes().isNotEmpty()
        }
        assertEquals(null, lost)
    }

    @Test fun wideWidthUsesNavigationRail() {
        val repo = TestRepository(projectsList = listOf(Project("p1", "Alpha")))
        val store = TestStore()
        compose.setContent {
            HivemindTheme {
                Box(Modifier.width(1200.dp)) {
                    AppShell(
                        server = Server("192.168.1.20"),
                        repository = repo,
                        store = store,
                        cookieProvider = { null },
                        onSessionLost = {},
                        dashboard = { id, _ -> Text("stub-dashboard:$id") },
                        workfloor = { id, _ -> Text("stub-workfloor:$id") },
                        chatPollMillis = null,
                        studioPollMillis = null,
                    )
                }
            }
        }
        compose.waitUntil(4000) { store.savedProjects.isNotEmpty() }
        compose.waitForIdle()
        assertTrue(compose.onAllNodesWithTag("app_rail").fetchSemanticsNodes().isNotEmpty())
        assertTrue(compose.onAllNodesWithTag("app_bar").fetchSemanticsNodes().isEmpty())
    }

    @Test fun narrowWidthUsesNavigationBar() {
        val repo = TestRepository(projectsList = listOf(Project("p1", "Alpha")))
        val store = TestStore()
        compose.setContent {
            HivemindTheme {
                Box(Modifier.width(400.dp)) {
                    AppShell(
                        server = Server("192.168.1.20"),
                        repository = repo,
                        store = store,
                        cookieProvider = { null },
                        onSessionLost = {},
                        dashboard = { id, _ -> Text("stub-dashboard:$id") },
                        workfloor = { id, _ -> Text("stub-workfloor:$id") },
                        chatPollMillis = null,
                        studioPollMillis = null,
                    )
                }
            }
        }
        compose.waitUntil(4000) { store.savedProjects.isNotEmpty() }
        compose.waitForIdle()
        assertTrue(compose.onAllNodesWithTag("app_bar").fetchSemanticsNodes().isNotEmpty())
        assertTrue(compose.onAllNodesWithTag("app_rail").fetchSemanticsNodes().isEmpty())
    }
}
