package org.hivemind.workfloor.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items as gridItems
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import org.hivemind.workfloor.api.StudioAgent
import org.hivemind.workfloor.api.StudioController

private fun accentColor(token: String?): Color = when (token) {
    "blue" -> Color(0xFFA5B8F5)
    "teal" -> Color(0xFF97DCC6)
    "violet" -> Color(0xFFCBB6F7)
    "coral" -> Color(0xFFF2B3A5)
    "green" -> Color(0xFFB8DFAE)
    "magenta" -> Color(0xFFE5B0D8)
    "nexus" -> Color(0xFFF0D59A)
    else -> Color(0xFF8FA3C8)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AgentsTab(
    studio: StudioController,
    onMessage: (StudioAgent) -> Unit,
    modifier: Modifier = Modifier,
) {
    val state by studio.state.collectAsStateWithLifecycle()
    var selected by remember { mutableStateOf<StudioAgent?>(null) }
    val scope = rememberCoroutineScope()

    Column(modifier.fillMaxSize().background(HivemindBackground).padding(16.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = agentsTabSummary(state.agents, state.onlineAgents),
                color = HivemindCyan,
                fontSize = 20.sp,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.testTag("agents_summary"),
            )
            Spacer(Modifier.weight(1f))
            if (state.error != null) {
                TextButton(onClick = { scope.launch { studio.poll() } }) { Text("Retry") }
            }
        }
        if (state.error != null) {
            Text(
                text = state.error.orEmpty(),
                color = MaterialTheme.colorScheme.error,
                fontSize = 13.sp,
                modifier = Modifier.padding(bottom = 8.dp),
            )
        }
        when {
            !state.loaded && state.error == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator()
            }
            state.agents.isEmpty() -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text(
                    text = "No agents in this workspace yet.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.testTag("agents_empty"),
                )
            }
            else -> BoxWithConstraints(Modifier.fillMaxSize()) {
                if (maxWidth >= 840.dp) {
                    LazyVerticalGrid(
                        columns = GridCells.Fixed(3),
                        modifier = Modifier.fillMaxSize().testTag("agents_grid"),
                        contentPadding = PaddingValues(4.dp),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        gridItems(state.agents, key = { it.id }) { agent ->
                            AgentCard(agent, onClick = { selected = agent }, onMessage = onMessage)
                        }
                    }
                } else {
                    LazyColumn(
                        modifier = Modifier.fillMaxSize().testTag("agents_list"),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        items(state.agents, key = { it.id }) { agent ->
                            AgentCard(agent, onClick = { selected = agent }, onMessage = onMessage)
                        }
                    }
                }
            }
        }
    }

    selected?.let { agent ->
        ModalBottomSheet(onDismissRequest = { selected = null }, containerColor = HivemindBackground) {
            AgentDetail(agent, onMessage = {
                onMessage(agent)
                selected = null
            })
        }
    }
}

@Composable
private fun AgentCard(agent: StudioAgent, onClick: () -> Unit, onMessage: (StudioAgent) -> Unit) {
    val accent = accentColor(agentColorToken(agent))
    val footer = buildList {
        if (agent.currentTask == null) add("No current task")
        if (agent.taskCount == 0 && agent.toolNames.isEmpty() && agent.editCount == 0)
            add("No tasks, tools or edits reported")
        else add("${agent.taskCount} tasks \u00b7 ${agent.toolNames.size} tools \u00b7 ${agent.editCount} edits")
    }.joinToString(" \u00b7 ")
    Card(
        modifier = Modifier.fillMaxWidth().heightIn(min = 230.dp).clickable(onClick = onClick).testTag("agent_card_" + agent.id),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
    ) {
        Column(Modifier.padding(14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    Modifier.size(40.dp).clip(CircleShape).background(accent.copy(alpha = 0.25f)),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = agent.displayName.take(1).uppercase(),
                        color = accent,
                        fontWeight = FontWeight.Bold,
                        fontSize = 18.sp,
                    )
                }
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            text = agent.displayName,
                            color = HivemindOnBackground,
                            fontSize = 17.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                        if (agent.effectiveRole == "nexus") {
                            Text(
                                text = "  Nexus",
                                color = accent,
                                fontSize = 12.sp,
                                modifier = Modifier.testTag("agent_nexus_" + agent.id),
                            )
                        }
                    }
                    Text(
                        text = agentRoleLabel(agent) + " \u00b7 " + presenceLabel(agent.presence),
                        color = accent,
                        fontSize = 12.sp,
                    )
                }
                agent.zone?.let { zone ->
                    Text(
                        text = "Zone: $zone",
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        fontSize = 11.sp,
                        modifier = Modifier.testTag("agent_zone_" + agent.id),
                    )
                }
            }
            Spacer(Modifier.height(10.dp))
            agent.currentTask?.let { task ->
                Text(
                    text = task.title.orEmpty(),
                    color = HivemindOnBackground,
                    fontSize = 14.sp,
                )
                Text(
                    text = task.status,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    fontSize = 12.sp,
                )
                val progress = task.progress
                if (progress != null) {
                    LinearProgressIndicator(
                        progress = { progress.coerceIn(0, 100) / 100f },
                        modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                    )
                }
                Text(
                    text = progressLabel(progress),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    fontSize = 12.sp,
                    modifier = Modifier.testTag("agent_progress_" + agent.id),
                )
            }
            Spacer(Modifier.height(8.dp))
            Text(text = activityLine(agent), color = HivemindOnBackground, fontSize = 13.sp)
            if (agent.summary != null) {
                Text(
                    text = attributionNote(agent.summaryOrigin),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    fontSize = 11.sp,
                )
            }
            captureNote(agent)?.takeIf { it.state != "unknown" }?.let { note ->
                Text(
                    text = note.label + (note.detail?.let { " \u00b7 $it" } ?: ""),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    fontSize = 11.sp,
                )
            }
            Spacer(Modifier.height(6.dp))
            Text(
                text = footer,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                fontSize = 11.sp,
            )
            Spacer(Modifier.height(6.dp))
            OutlinedButton(
                onClick = { onMessage(agent) },
                modifier = Modifier.testTag("agent_message_card_" + agent.id),
            ) {
                Text("Message")
            }
        }
    }
}

@Composable
private fun AgentDetail(agent: StudioAgent, onMessage: () -> Unit) {
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp)) {
        Text(text = agent.displayName, color = HivemindOnBackground, fontSize = 22.sp, fontWeight = FontWeight.Bold)
        Text(
            text = agentRoleLabel(agent) + " \u00b7 " + presenceLabel(agent.presence),
            color = HivemindCyan,
            fontSize = 13.sp,
        )
        agent.description?.let { Text(text = it, color = HivemindOnBackground, fontSize = 14.sp, modifier = Modifier.padding(top = 8.dp)) }
        Spacer(Modifier.height(12.dp))
        Text(text = activityLine(agent), color = HivemindOnBackground, fontSize = 14.sp)
        agent.summary?.let {
            Text(
                text = attributionNote(agent.summaryOrigin),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                fontSize = 11.sp,
            )
        }
        agent.currentTask?.let { task ->
            Text(
                text = "Task: " + (task.title ?: task.id) + " (" + task.status + ")",
                color = HivemindOnBackground,
                fontSize = 13.sp,
                modifier = Modifier.padding(top = 8.dp),
            )
            Text(
                text = progressLabel(task.progress),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                fontSize = 12.sp,
            )
        }
        captureNote(agent)?.let { note ->
            Text(
                text = note.label + (note.detail?.let { " \u00b7 $it" } ?: ""),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                fontSize = 12.sp,
                modifier = Modifier.padding(top = 8.dp),
            )
        }
        if (agent.toolNames.isNotEmpty()) {
            Text(
                text = "Tools: " + agent.toolNames.joinToString(", "),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                fontSize = 12.sp,
                modifier = Modifier.padding(top = 8.dp),
            )
        }
        Spacer(Modifier.height(16.dp))
        Button(
            onClick = onMessage,
            modifier = Modifier.fillMaxWidth().testTag("agent_message_button"),
        ) {
            Text("Message ${agent.displayName}")
        }
    }
}
