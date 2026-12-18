package org.hivemind.workfloor.api

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import java.io.IOException

data class StudioUiState(
    val agents: List<StudioAgent> = emptyList(),
    val onlineAgents: Int = 0,
    val loaded: Boolean = false,
    val error: String? = null,
)

class StudioController(
    private val repository: HivemindRepository,
    private val projectId: () -> String,
    private val dispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
    private val _state = MutableStateFlow(StudioUiState())
    val state: StateFlow<StudioUiState> = _state.asStateFlow()

    /** Clears the snapshot so a project switch cannot keep showing or targeting the old roster. */
    fun reset() {
        _state.value = StudioUiState()
    }

    suspend fun poll() {
        val project = projectId()
        if (project.isEmpty()) return
        try {
            val snapshot = withContext(dispatcher) { repository.agentStudio(project) }
            _state.value = StudioUiState(snapshot.agents, snapshot.onlineAgents, loaded = true, error = null)
        } catch (e: ApiException) {
            val message =
                if (e.status == 401 || e.status == 403) SESSION_MESSAGE else "Unable to load agents (${e.code})"
            _state.value = _state.value.copy(error = message)
        } catch (_: IOException) {
            _state.value = _state.value.copy(error = "Unable to reach server")
        }
    }

    companion object {
        const val SESSION_MESSAGE = "Session expired. Pair the phone again."
        const val POLL_MS = 5000L
    }
}
