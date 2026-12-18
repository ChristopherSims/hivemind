package org.hivemind.workfloor

import android.graphics.Color
import android.os.Bundle
import android.webkit.CookieManager
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import org.hivemind.workfloor.ui.HivemindApp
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
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
        )
        setContent {
            HivemindTheme {
                HivemindApp(viewModel, store)
            }
        }
    }

    override fun onStop() {
        CookieManager.getInstance().flush()
        super.onStop()
    }
}
