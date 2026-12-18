package org.hivemind.workfloor

import android.os.Bundle
import android.webkit.CookieManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import org.hivemind.workfloor.ui.ConnectScreen
import org.hivemind.workfloor.ui.HivemindTheme

class MainActivity : ComponentActivity() {
    private val store: PairingStore by lazy { PrefsPairingStore(applicationContext) }
    private val viewModel: AppViewModel by viewModels {
        AppViewModel.factory(
            store,
            CookieInstaller { origin, cookie, done ->
                val cookies = CookieManager.getInstance()
                cookies.setAcceptCookie(true)
                cookies.setCookie("$origin/", cookie) { ok ->
                    if (ok) cookies.flush()
                    done(ok)
                }
            },
        )
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            HivemindTheme {
                val state by viewModel.state.collectAsStateWithLifecycle()
                when (val current = state) {
                    is AppUiState.Connect -> {
                        var inputError by remember { mutableStateOf<String?>(null) }
                        ConnectScreen(
                            message = current.message,
                            initialAddress = store.ip().orEmpty(),
                            inputError = inputError,
                            onScan = {},
                            onConnect = { address ->
                                inputError =
                                    if (viewModel.onConnect(address)) null
                                    else "Use a private IPv4 address without a port"
                            },
                        )
                    }
                    is AppUiState.Connected -> Text("webview " + current.server.origin)
                }
            }
        }
    }
}
