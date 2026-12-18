package org.hivemind.workfloor.api

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import java.io.IOException

data class ChatUiState(
    val items: List<WorkfloorMessage> = emptyList(),
    val cursor: Int? = null,
    val loading: Boolean = true,
    val sending: Boolean = false,
    val error: String? = null,
    val target: String? = null,
)

class ChatController(
    private val repository: HivemindRepository,
    private val projectId: String,
    private val dispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
    private val _state = MutableStateFlow(ChatUiState())
    val state: StateFlow<ChatUiState> = _state.asStateFlow()

    fun setTarget(agentId: String?) {
        _state.value = _state.value.copy(target = agentId)
    }

    suspend fun loadInitial() {
        try {
            val page = withContext(dispatcher) { repository.workfloorMessages(projectId, null, 60) }
            _state.value = _state.value.copy(
                items = mergeChatHistory(_state.value.items, page.items),
                cursor = page.cursor,
                loading = false,
                error = null,
            )
        } catch (e: ApiException) {
            _state.value = _state.value.copy(loading = false, error = messageFor(e, initial = true))
        } catch (_: IOException) {
            _state.value = _state.value.copy(loading = false, error = "Unable to reach server")
        }
    }

    suspend fun poll() {
        val cursor = _state.value.cursor ?: 0
        try {
            val page = withContext(dispatcher) { repository.workfloorMessages(projectId, cursor, 200) }
            if (page.items.isNotEmpty()) {
                _state.value = _state.value.copy(
                    items = mergeChatHistory(_state.value.items, page.items),
                    cursor = page.cursor ?: cursor,
                    error = null,
                )
            }
        } catch (_: IOException) {
            // Poll failures stay silent, matching dashboard src/workfloor-chat.ts.
        }
    }

    /** Sends the message; returns true when the item was accepted so the composer can clear. */
    suspend fun send(rawText: String): Boolean {
        val text = normalizeChatText(rawText)
        if (text.isEmpty() || _state.value.sending) return false
        _state.value = _state.value.copy(sending = true, error = null)
        try {
            val item = withContext(dispatcher) { repository.sendWorkfloorMessage(projectId, _state.value.target, text) }
            // Do not advance the cursor here: the send may have skipped rows created after the
            // last poll, and the next poll must still fetch them (mergeChatHistory dedupes by id).
            _state.value = _state.value.copy(
                items = mergeChatHistory(_state.value.items, listOf(item)),
                sending = false,
            )
            return true
        } catch (e: ApiException) {
            _state.value = _state.value.copy(sending = false, error = messageFor(e, initial = false))
        } catch (_: IOException) {
            _state.value = _state.value.copy(sending = false, error = "Unable to reach server")
        }
        return false
    }

    private fun messageFor(e: ApiException, initial: Boolean): String = when {
        e.status == 401 || e.status == 403 -> StudioController.SESSION_MESSAGE
        initial -> "Unable to load messages (${e.code})"
        else -> "Message failed (${e.code})"
    }
}
