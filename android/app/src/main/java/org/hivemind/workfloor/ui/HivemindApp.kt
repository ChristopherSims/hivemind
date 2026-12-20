package org.hivemind.workfloor.ui

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.webkit.CookieManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import org.hivemind.workfloor.AppUiState
import org.hivemind.workfloor.AppViewModel
import org.hivemind.workfloor.PairingStore
import org.hivemind.workfloor.api.HivemindApi
import java.net.URLEncoder

@Composable
fun HivemindApp(viewModel: AppViewModel, store: PairingStore) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val context = LocalContext.current

    val scanner = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            result.data?.getStringExtra("pair")?.let(viewModel::onScan)
        }
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) scanner.launch(Intent(context, ScannerActivity::class.java))
        else viewModel.showConnect(AppViewModel.CAMERA_DENIED_MESSAGE)
    }
    val startScan: () -> Unit = {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            scanner.launch(Intent(context, ScannerActivity::class.java))
        } else {
            permission.launch(Manifest.permission.CAMERA)
        }
    }

    when (val current = state) {
        is AppUiState.Connect -> {
            if (current.busy) {
                BusyScreen(current.message)
            } else {
                var inputError by remember { mutableStateOf<String?>(null) }
                ConnectScreen(
                    message = current.message,
                    initialAddress = store.ip().orEmpty(),
                    inputError = inputError,
                    onScan = startScan,
                    onConnect = { address ->
                        inputError =
                            if (viewModel.onConnect(address)) null
                            else "Use a private IPv4 address without a port"
                    },
                )
            }
        }
        is AppUiState.Connected -> {
            val server = current.server
            val repository = remember(server) {
                HivemindApi.pinned(
                    server,
                    { store.key(server.origin) },
                ) {
                    CookieManager.getInstance().getCookie(server.origin)
                }
            }
            val cookieProvider: () -> String? = { CookieManager.getInstance().getCookie(server.origin) }
            AppShell(
                server = server,
                repository = repository,
                store = store,
                cookieProvider = cookieProvider,
                onSessionLost = { message -> viewModel.showConnect(message) },
                dashboard = { projectId, onOpenWorkfloor ->
                    val encoded = URLEncoder.encode(projectId, "UTF-8")
                    val url = if (projectId.isNotEmpty()) {
                        server.origin + "/projects/" + encoded + "/board"
                    } else {
                        server.origin + "/"
                    }
                    DashboardTab(
                        server = server,
                        store = store,
                        onSslFailure = { message -> viewModel.showConnect(message) },
                        onLoadFailure = { viewModel.showConnect(AppViewModel.CONNECT_FAILED_MESSAGE) },
                        onBackAtRoot = { viewModel.showConnect(AppViewModel.BACK_MESSAGE) },
                        url = url,
                        onNavigate = { uri ->
                            val path = uri.path ?: ""
                            if (path.startsWith("/workfloor/")) {
                                onOpenWorkfloor()
                                true
                            } else {
                                false
                            }
                        },
                    )
                },
                workfloor = { projectId, onOpenOverview ->
                    val encoded = URLEncoder.encode(projectId, "UTF-8")
                    val url = if (projectId.isNotEmpty()) {
                        server.origin + "/workfloor/" + encoded
                    } else {
                        server.origin + "/"
                    }
                    DashboardTab(
                        server = server,
                        store = store,
                        onSslFailure = { message -> viewModel.showConnect(message) },
                        onLoadFailure = { viewModel.showConnect(AppViewModel.CONNECT_FAILED_MESSAGE) },
                        onBackAtRoot = { viewModel.showConnect(AppViewModel.BACK_MESSAGE) },
                        url = url,
                        onNavigate = { uri ->
                            val path = uri.path ?: ""
                            val isOverview = projectId.isNotEmpty() &&
                                (path == "/projects/" + encoded + "/board" || path == "/projects/" + encoded)
                            if (isOverview) {
                                onOpenOverview()
                                true
                            } else {
                                false
                            }
                        },
                    )
                },
            )
        }
    }
}

@Composable
private fun BusyScreen(message: String) {
    Box(
        modifier = Modifier.fillMaxSize().background(HivemindBackground).systemBarsPadding(),
        contentAlignment = Alignment.Center,
    ) {
        Text(text = message, color = HivemindOnBackground, fontSize = 16.sp)
    }
}
