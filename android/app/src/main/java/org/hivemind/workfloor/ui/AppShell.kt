package org.hivemind.workfloor.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import org.hivemind.workfloor.PairingStore
import org.hivemind.workfloor.Server
import org.hivemind.workfloor.api.ApiException
import org.hivemind.workfloor.api.ChatController
import org.hivemind.workfloor.api.HivemindRepository
import org.hivemind.workfloor.api.Project
import org.hivemind.workfloor.api.StudioController
import java.io.IOException

enum class AppTab(val label: String) {
    Dashboard("Dashboard"),
    Chat("Chat"),
    Agents("Agents"),
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AppShell(
    server: Server,
    repository: HivemindRepository,
    store: PairingStore,
    cookieProvider: () -> String?,
    onSessionLost: (String) -> Unit,
    dashboard: @Composable (projectId: String) -> Unit,
    chatPollMillis: Long? = 3000L,
    studioPollMillis: Long? = StudioController.POLL_MS,
) {
    var tab by rememberSaveable { mutableStateOf(AppTab.Dashboard) }
    var projectId by rememberSaveable { mutableStateOf(store.project().orEmpty()) }
    var projects by remember { mutableStateOf<List<Project>>(emptyList()) }
    var projectError by remember { mutableStateOf<String?>(null) }
    var chatTarget by rememberSaveable { mutableStateOf<String?>(null) }
    var menuOpen by remember { mutableStateOf(false) }

    val studio = remember(repository) { StudioController(repository, { projectId }, Dispatchers.IO) }
    val studioState by studio.state.collectAsStateWithLifecycle()

    LaunchedEffect(Unit) {
        var attempts = 0
        while (true) {
            try {
                val loaded = withContext(Dispatchers.IO) {
                    repository.refreshSession()
                    repository.projects()
                }
                projects = loaded
                val chosen = projectId.takeIf { id -> loaded.any { it.id == id } } ?: loaded.firstOrNull()?.id.orEmpty()
                projectId = chosen
                if (chosen.isNotEmpty()) store.saveProject(chosen)
                projectError = null
                break
            } catch (e: ApiException) {
                if (e.status == 401 || e.status == 403) {
                    // The WebView may still be signing in (manual-IP path / dashboard login):
                    // wait for its session cookie before treating 401 as a lost session.
                    if (cookieProvider() == null && attempts < 40) {
                        attempts++
                        delay(1500)
                        continue
                    }
                    onSessionLost(StudioController.SESSION_MESSAGE)
                    break
                }
                projectError = "Unable to load projects (${e.code})"
                break
            } catch (_: IOException) {
                if (attempts < 3) {
                    attempts++
                    delay(1500)
                    continue
                }
                projectError = "Unable to reach server"
                break
            }
        }
    }

    val chatController = remember(projectId) { ChatController(repository, projectId) }
    LaunchedEffect(chatTarget) {
        chatTarget?.let { id ->
            chatController.setTarget(id)
            chatTarget = null
        }
    }

    // Studio polling lives here, not in AgentsTab: Chat needs the roster for chips and display
    // names even when Agents was never opened. A project switch resets the roster first so
    // stale cross-project targets cannot be offered.
    LaunchedEffect(projectId) {
        if (projectId.isEmpty()) return@LaunchedEffect
        studio.reset()
        while (isActive) {
            studio.poll()
            if (studioPollMillis == null) break
            delay(studioPollMillis)
        }
    }

    if (tab != AppTab.Dashboard) {
        BackHandler { tab = AppTab.Dashboard }
    }

    BoxWithConstraints(
        Modifier.fillMaxSize().background(HivemindBackground).systemBarsPadding(),
    ) {
        val wide = maxWidth >= 840.dp
        Scaffold(
            modifier = Modifier.fillMaxSize(),
            containerColor = HivemindBackground,
            topBar = {
                TopAppBar(
                    colors = TopAppBarDefaults.topAppBarColors(
                        containerColor = HivemindBackground,
                        titleContentColor = HivemindOnBackground,
                    ),
                    title = {
                        Box {
                            TextButton(
                                onClick = { menuOpen = true },
                                modifier = Modifier.testTag("project_picker"),
                            ) {
                                Text(
                                    text = projects.firstOrNull { it.id == projectId }?.title ?: "Hivemind",
                                    color = HivemindCyan,
                                    fontSize = 18.sp,
                                )
                            }
                            DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                                projects.forEach { project ->
                                    DropdownMenuItem(
                                        text = { Text(project.title) },
                                        onClick = {
                                            projectId = project.id
                                            store.saveProject(project.id)
                                            chatTarget = null
                                            menuOpen = false
                                        },
                                        modifier = Modifier.testTag("project_item_" + project.id),
                                    )
                                }
                            }
                        }
                    },
                    actions = {
                        Text(
                            text = server.origin,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            fontSize = 11.sp,
                            modifier = Modifier.padding(end = 12.dp),
                        )
                    },
                )
            },
            bottomBar = {
                if (!wide) {
                    NavigationBar(Modifier.testTag("app_bar"), containerColor = Color(0xFF0D1730)) {
                        AppTab.entries.forEach { item ->
                            NavigationBarItem(
                                selected = tab == item,
                                onClick = { tab = item },
                                icon = { TabDot(tab == item) },
                                label = { Text(item.label) },
                                modifier = Modifier.testTag("tab_" + item.label.lowercase()),
                            )
                        }
                    }
                }
            },
        ) { padding ->
            Row(Modifier.padding(padding).fillMaxSize()) {
                if (wide) {
                    NavigationRail(
                        modifier = Modifier.testTag("app_rail"),
                        containerColor = Color(0xFF0D1730),
                    ) {
                        AppTab.entries.forEach { item ->
                            NavigationRailItem(
                                selected = tab == item,
                                onClick = { tab = item },
                                icon = { TabDot(tab == item) },
                                label = { Text(item.label) },
                                modifier = Modifier.testTag("tab_" + item.label.lowercase()),
                            )
                        }
                    }
                }
                Column(Modifier.weight(1f).fillMaxSize()) {
                    if (projectError != null) {
                        Text(
                            text = projectError.orEmpty(),
                            color = MaterialTheme.colorScheme.error,
                            fontSize = 13.sp,
                            modifier = Modifier.padding(12.dp),
                        )
                    }
                    when (tab) {
                        AppTab.Dashboard -> dashboard(projectId)
                        AppTab.Chat -> ChatTab(
                            controller = chatController,
                            agents = studioState.agents,
                            modifier = Modifier.fillMaxSize(),
                            pollMillis = chatPollMillis,
                        )
                        AppTab.Agents -> AgentsTab(
                            studio = studio,
                            onMessage = { agent ->
                                chatTarget = agent.id
                                tab = AppTab.Chat
                            },
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun TabDot(selected: Boolean) {
    Box(
        Modifier
            .size(8.dp)
            .background(if (selected) HivemindCyan else Color(0xFF3A4A6B), CircleShape),
    )
}
