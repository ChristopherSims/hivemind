package org.hivemind.workfloor.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Dp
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
    Workfloor("Workfloor"),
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
    dashboard: @Composable (projectId: String, onOpenWorkfloor: () -> Unit) -> Unit,
    workfloor: @Composable (projectId: String, onOpenOverview: () -> Unit) -> Unit,
    chatPollMillis: Long? = 3000L,
    studioPollMillis: Long? = StudioController.POLL_MS,
) {
    var tab by rememberSaveable { mutableStateOf(AppTab.Dashboard) }
    var projectId by rememberSaveable { mutableStateOf(store.project().orEmpty()) }
    var projects by remember { mutableStateOf<List<Project>>(emptyList()) }
    var projectError by remember { mutableStateOf<String?>(null) }
    var chatTarget by rememberSaveable { mutableStateOf<String?>(null) }
    var menuOpen by remember { mutableStateOf(false) }
    var originOpen by remember { mutableStateOf(false) }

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
                        val host = server.origin.removePrefix("https://")
                            .removePrefix("http://").substringBefore("/").substringBefore(":")
                        Box {
                            Surface(
                                shape = RoundedCornerShape(50),
                                color = MaterialTheme.colorScheme.surfaceVariant,
                                modifier = Modifier.padding(end = 8.dp)
                                    .clickable { originOpen = true }
                                    .testTag("server_status"),
                            ) {
                                Row(
                                    Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Box(Modifier.size(7.dp).background(HivemindCyan, CircleShape))
                                    Spacer(Modifier.width(6.dp))
                                    Text("Live", color = HivemindOnBackground, fontSize = 12.sp)
                                    Spacer(Modifier.width(6.dp))
                                    Text(
                                        host,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        fontSize = 12.sp,
                                    )
                                }
                            }
                            DropdownMenu(
                                expanded = originOpen,
                                onDismissRequest = { originOpen = false },
                            ) {
                                DropdownMenuItem(
                                    text = { Text(server.origin) },
                                    onClick = { originOpen = false },
                                    modifier = Modifier.testTag("server_origin"),
                                )
                            }
                        }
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
                                icon = { TabHoneycomb(item, tab == item, 26.dp) },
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
                                icon = { TabHoneycomb(item, tab == item, 30.dp) },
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
                        AppTab.Dashboard -> dashboard(projectId) { tab = AppTab.Workfloor }
                        AppTab.Workfloor -> workfloor(projectId) { tab = AppTab.Dashboard }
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

private val HoneyGold = Color(0xFFF0D59A)

@Composable
private fun TabHoneycomb(tab: AppTab, selected: Boolean, iconSize: Dp) {
    Canvas(
        Modifier
            .size(iconSize)
            .testTag("tab_icon_" + tab.label.lowercase()),
    ) {
        val center = Offset(size.width / 2f, size.height / 2f)
        val r = size.minDimension / 2f
        val ringColor = HoneyGold.copy(alpha = if (selected) 1f else 0.62f)
        val centerAlpha = if (selected) 1f else 0.55f
        val ink = HivemindBackground.copy(alpha = if (selected) 1f else 0.82f)
        val outer = hexagonPath(center, r * 0.82f)
        if (selected) {
            // Soft gold halo so the active cell lifts off the dark rail.
            drawPath(
                outer,
                HoneyGold.copy(alpha = 0.22f),
                style = Stroke(width = r * 0.32f, join = StrokeJoin.Round),
            )
        }
        drawPath(outer, ringColor, style = Stroke(width = r * 0.13f, join = StrokeJoin.Round))
        val innerRadius = r * 0.56f
        drawPath(hexagonPath(center, innerRadius), HivemindCyan.copy(alpha = centerAlpha))
        val cyan = HivemindCyan.copy(alpha = centerAlpha)
        when (tab) {
            AppTab.Dashboard -> drawDashboardGlyph(center, innerRadius, ink)
            AppTab.Workfloor -> drawWorkfloorGlyph(center, innerRadius, ink)
            AppTab.Chat -> drawChatGlyph(center, innerRadius, ink, cyan)
            AppTab.Agents -> drawAgentsGlyph(center, innerRadius, ink)
        }
    }
}

private fun DrawScope.drawDashboardGlyph(c: Offset, g: Float, ink: Color) {
    val bottom = c.y + g * 0.44f
    val w = g * 0.2f
    val gap = g * 0.14f
    val heights = floatArrayOf(0.48f, 0.86f, 0.66f)
    heights.forEachIndexed { i, h ->
        val x = c.x + (i - 1) * (w + gap) - w / 2f
        val barHeight = g * h
        drawRoundRect(
            color = ink,
            topLeft = Offset(x, bottom - barHeight),
            size = Size(w, barHeight),
            cornerRadius = CornerRadius(w * 0.35f, w * 0.35f),
        )
    }
}

private fun DrawScope.drawWorkfloorGlyph(c: Offset, g: Float, ink: Color) {
    val dx = g * 0.42f
    val dy = g * 0.38f
    val r = g * 0.19f
    for (x in floatArrayOf(-dx, dx)) {
        for (y in floatArrayOf(-dy, dy)) {
            drawCircle(ink, radius = r, center = Offset(c.x + x, c.y + y))
        }
    }
}

private fun DrawScope.drawChatGlyph(c: Offset, g: Float, ink: Color, dotColor: Color) {
    val left = c.x - g * 0.58f
    val top = c.y - g * 0.48f
    val w = g * 1.16f
    val h = g * 0.74f
    val bubble = Path().apply {
        addRoundRect(RoundRect(left, top, left + w, top + h, CornerRadius(g * 0.24f, g * 0.24f)))
    }
    drawPath(bubble, ink)
    val tail = Path().apply {
        moveTo(c.x - g * 0.34f, top + h - g * 0.05f)
        lineTo(c.x - g * 0.44f, top + h + g * 0.33f)
        lineTo(c.x - g * 0.02f, top + h - g * 0.05f)
        close()
    }
    drawPath(tail, ink)
    val dotY = top + h / 2f
    val dotR = g * 0.1f
    for (dx in floatArrayOf(-0.3f, 0f, 0.3f)) {
        drawCircle(dotColor, radius = dotR, center = Offset(c.x + g * dx, dotY))
    }
}

private fun DrawScope.drawAgentsGlyph(c: Offset, g: Float, ink: Color) {
    // Back figure, offset up and to the right so the cyan gap keeps both readable.
    drawPath(
        bustPath(c.x + g * 0.22f, c.y - g * 0.02f, g * 0.42f, g * 0.42f, g * 0.2f, g * 0.06f),
        ink,
    )
    drawCircle(ink, radius = g * 0.16f, center = Offset(c.x + g * 0.43f, c.y - g * 0.42f))
    // Front figure.
    drawPath(
        bustPath(c.x - g * 0.68f, c.y + g * 0.06f, g * 0.64f, g * 0.44f, g * 0.26f, g * 0.06f),
        ink,
    )
    drawCircle(ink, radius = g * 0.23f, center = Offset(c.x - g * 0.36f, c.y - g * 0.32f))
}

private fun bustPath(
    left: Float,
    top: Float,
    width: Float,
    height: Float,
    topRadius: Float,
    bottomRadius: Float,
): Path {
    val rect = RoundRect(
        left = left,
        top = top,
        right = left + width,
        bottom = top + height,
        topLeftCornerRadius = CornerRadius(topRadius, topRadius),
        topRightCornerRadius = CornerRadius(topRadius, topRadius),
        bottomRightCornerRadius = CornerRadius(bottomRadius, bottomRadius),
        bottomLeftCornerRadius = CornerRadius(bottomRadius, bottomRadius),
    )
    return Path().apply { addRoundRect(rect) }
}
