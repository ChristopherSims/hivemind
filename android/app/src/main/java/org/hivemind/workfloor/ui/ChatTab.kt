package org.hivemind.workfloor.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.hivemind.workfloor.api.ChatController
import org.hivemind.workfloor.api.StudioAgent
import org.hivemind.workfloor.api.WorkfloorMessage
import org.hivemind.workfloor.api.chatLineParts
import org.hivemind.workfloor.api.chatStamp

@Composable
fun ChatTab(
    controller: ChatController,
    agents: List<StudioAgent>,
    modifier: Modifier = Modifier,
    pollMillis: Long? = 3000L,
) {
    val state by controller.state.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    var text by rememberSaveable { mutableStateOf("") }
    val listState = rememberLazyListState()
    val newestId = state.items.lastOrNull()?.id
    LaunchedEffect(newestId) {
        if (newestId != null) listState.scrollToItem(0)
    }
    LaunchedEffect(controller) {
        controller.loadInitial()
        if (pollMillis != null) {
            while (isActive) {
                delay(pollMillis)
                controller.poll()
            }
        }
    }
    val names = agents.associate { it.id to it.displayName }
    Column(modifier.fillMaxSize().background(HivemindBackground)) {
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())
                .padding(horizontal = 12.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            FilterChip(
                selected = state.target == null,
                onClick = { controller.setTarget(null) },
                label = { Text("Floor") },
                modifier = Modifier.testTag("chat_target_floor"),
            )
            agents.forEach { agent ->
                FilterChip(
                    selected = state.target == agent.id,
                    onClick = { controller.setTarget(agent.id) },
                    label = { Text(agent.displayName) },
                    modifier = Modifier.testTag("chat_target_" + agent.id),
                )
            }
        }
        Text(
            text = "To: " + (state.target?.let { id -> names[id] ?: id } ?: "FLOOR"),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            fontSize = 12.sp,
            modifier = Modifier.padding(horizontal = 12.dp).testTag("chat_target_label"),
        )
        if (state.error != null) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = state.error.orEmpty(),
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.weight(1f),
                )
                TextButton(onClick = { scope.launch { controller.loadInitial() } }) { Text("Retry") }
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            when {
                state.loading && state.items.isEmpty() ->
                    CircularProgressIndicator(Modifier.align(Alignment.Center))
                state.items.isEmpty() ->
                    Text(
                        text = "No messages yet. Say hello to the floor.",
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.align(Alignment.Center).testTag("chat_empty"),
                    )
                else -> LazyColumn(
                    state = listState,
                    modifier = Modifier.fillMaxSize(),
                    reverseLayout = true,
                    contentPadding = PaddingValues(12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    items(state.items.asReversed(), key = { it.id }) { item ->
                        ChatRow(item, names)
                    }
                }
            }
        }
        Row(
            Modifier.fillMaxWidth().padding(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OutlinedTextField(
                value = text,
                onValueChange = { text = it },
                modifier = Modifier.weight(1f).testTag("chat_input"),
                placeholder = { Text("Message the floor") },
                maxLines = 3,
            )
            Spacer(Modifier.width(8.dp))
            Button(
                onClick = { scope.launch { if (controller.send(text)) text = "" } },
                enabled = text.isNotBlank() && !state.sending,
                modifier = Modifier.testTag("chat_send"),
            ) {
                Text("Send")
            }
        }
    }
}

@Composable
private fun ChatRow(item: WorkfloorMessage, names: Map<String, String>) {
    val nameOf = { id: String -> names[id] ?: id }
    val (from, to) = chatLineParts(item, nameOf)
    val isOperator = item.kind == "operator"
    val shape = RoundedCornerShape(12.dp)
    Column(
        Modifier.fillMaxWidth(),
        horizontalAlignment = if (isOperator) Alignment.End else Alignment.Start,
    ) {
        val mentions = item.mentions.joinToString(" ") { "@" + nameOf(it) }
        val body = listOf(mentions, item.text).filter { it.isNotEmpty() }.joinToString(" ")
        Column(
            Modifier
                .widthIn(max = 620.dp)
                .fillMaxWidth(0.78f)
                .clip(shape)
                .background(if (isOperator) androidx.compose.ui.graphics.Color(0xFF123A54) else androidx.compose.ui.graphics.Color(0xFF141C36))
                .border(1.dp, if (isOperator) HivemindCyan else androidx.compose.ui.graphics.Color(0xFF2A3557), shape)
                .padding(10.dp)
                .testTag("chat_row_" + item.id),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = "$from -> $to",
                    color = HivemindCyan,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 12.sp,
                )
                if (item.demo) {
                    Text(
                        text = "DEMO",
                        color = HivemindAmber,
                        fontFamily = FontFamily.Monospace,
                        fontSize = 10.sp,
                        modifier = Modifier.padding(start = 6.dp),
                    )
                }
                Spacer(Modifier.weight(1f))
                Text(
                    text = chatStamp(item.createdAt),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    fontSize = 11.sp,
                )
            }
            Spacer(Modifier.height(4.dp))
            Text(text = body, color = HivemindOnBackground, fontSize = 16.sp)
        }
    }
}
