package org.hivemind.workfloor.ui

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.net.http.SslError
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import org.hivemind.workfloor.AppViewModel
import org.hivemind.workfloor.Identity
import org.hivemind.workfloor.PairingStore
import org.hivemind.workfloor.Server
import java.io.ByteArrayInputStream
import java.security.GeneralSecurityException

/**
 * The dashboard WebView host. Ports MainActivity.open() from the Java client:
 * URL allow-list, SSL public-key pinning, key-change block, file chooser.
 */
class DashboardWebView(
    context: Context,
    val server: Server,
    private val prefs: PairingStore,
    private val onSslFailure: (String) -> Unit,
    private val onLoadFailure: () -> Unit,
    private val onNavigate: (Uri) -> Boolean = { false },
    private val onFileChooser: (ValueCallback<Array<Uri>>) -> Boolean,
) {
    val view: WebView = WebView(context)

    @SuppressLint("SetJavaScriptEnabled")
    fun configure() {
        view.clearSslPreferences()
        CookieManager.getInstance().setAcceptCookie(true)
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        }
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val uri = request.url
                if (onNavigate(uri)) return true
                return !server.allows(uri.toString())
            }

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                if (server.allows(request.url.toString())) return null
                return WebResourceResponse("text/plain", "UTF-8", ByteArrayInputStream(ByteArray(0)))
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) onLoadFailure()
            }

            override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
                var problem = AppViewModel.SSL_DEFAULT_MESSAGE
                val certificate = error.certificate?.x509Certificate
                if (server.allows(error.url) &&
                    (error.primaryError == SslError.SSL_UNTRUSTED || error.primaryError == SslError.SSL_IDMISMATCH) &&
                    certificate != null
                ) {
                    val saved = prefs.key(server.origin)
                    try {
                        val key = Identity.verify(server, certificate, saved)
                        if (saved != null || prefs.saveKey(server.origin, key)) {
                            handler.proceed()
                            return
                        }
                    } catch (_: Identity.KeyChanged) {
                        problem = AppViewModel.KEY_CHANGED_MESSAGE
                    } catch (_: GeneralSecurityException) {
                        // Keep the connection closed.
                    }
                }
                handler.cancel()
                onSslFailure(problem)
            }
        }
        view.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView,
                result: ValueCallback<Array<Uri>>,
                params: FileChooserParams,
            ): Boolean = onFileChooser(result)
        }
        view.layoutParams = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
        )
    }

    fun load(url: String) {
        view.loadUrl(url)
    }

    fun canGoBack(): Boolean = view.canGoBack()

    fun goBack() {
        view.goBack()
    }

    fun destroy() {
        (view.parent as? ViewGroup)?.removeView(view)
        view.destroy()
    }
}

@Composable
fun DashboardTab(
    server: Server,
    store: PairingStore,
    onSslFailure: (String) -> Unit,
    onLoadFailure: () -> Unit,
    onBackAtRoot: () -> Unit,
    modifier: Modifier = Modifier,
    url: String = server.origin + "/",
    onNavigate: ((Uri) -> Boolean)? = null,
) {
    val context = LocalContext.current
    var picker by remember { mutableStateOf<ValueCallback<Array<Uri>>?>(null) }
    val pickerResult = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val pending = picker ?: return@rememberLauncherForActivityResult
        picker = null
        val uri = if (result.resultCode == Activity.RESULT_OK) result.data?.data else null
        pending.onReceiveValue(if (uri != null && uri.scheme == "content") arrayOf(uri) else null)
    }
    val ssl by rememberUpdatedState(onSslFailure)
    val loadFailure by rememberUpdatedState(onLoadFailure)
    val navigate by rememberUpdatedState(onNavigate ?: { false })
    val session = remember(server) {
        DashboardWebView(
            context = context,
            server = server,
            prefs = store,
            onSslFailure = { ssl(it) },
            onLoadFailure = { loadFailure() },
            onNavigate = { uri -> navigate(uri) },
            onFileChooser = { result ->
                if (picker != null) {
                    // Legacy open() returned false for a duplicate request so WebView drops it;
                    // never leave an unresolved callback waiting on the WebView side.
                    false
                } else {
                    picker = result
                    try {
                        pickerResult.launch(
                            Intent(Intent.ACTION_OPEN_DOCUMENT)
                                .addCategory(Intent.CATEGORY_OPENABLE)
                                .setType("*/*"),
                        )
                        true
                    } catch (_: ActivityNotFoundException) {
                        picker = null
                        result.onReceiveValue(null)
                        false
                    }
                }
            },
        ).also { it.configure() }
    }
    LaunchedEffect(session, url) {
        session.load(url)
    }
    DisposableEffect(session) {
        onDispose {
            picker?.onReceiveValue(null)
            picker = null
            session.destroy()
        }
    }
    BackHandler {
        if (session.canGoBack()) session.goBack() else onBackAtRoot()
    }
    AndroidView(
        factory = { session.view },
        modifier = modifier.fillMaxSize().imePadding(),
    )
}
