package org.hivemind.workfloor

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.IOException
import java.net.Inet4Address
import java.net.InetAddress
import java.net.UnknownHostException
import java.security.GeneralSecurityException

sealed interface AppUiState {
    data class Connect(
        val message: String,
        val inputError: String? = null,
        val busy: Boolean = false,
    ) : AppUiState

    data class Connected(val server: Server) : AppUiState
}

/** Seam for pairing redemption so host iteration and error mapping are unit-testable. */
fun interface PairingRedeemer {
    fun redeem(request: PairRequest, server: Server, saved: String?): String
}

fun interface CookieInstaller {
    fun install(origin: String, cookie: String, done: (Boolean) -> Unit)
}

class AppViewModel(
    private val store: PairingStore,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val redeemer: PairingRedeemer = PairingRedeemer { request, server, saved -> request.redeem(server, saved) },
    private val cookieInstaller: CookieInstaller,
) : ViewModel() {
    private val _state = MutableStateFlow(initialState())
    val state: StateFlow<AppUiState> = _state.asStateFlow()

    private fun initialState(): AppUiState {
        val address = store.ip().orEmpty()
        if (address.isNotEmpty()) {
            try {
                return AppUiState.Connected(Server(address))
            } catch (_: IllegalArgumentException) {
                store.clearIp()
            }
        }
        return AppUiState.Connect(INITIAL_MESSAGE)
    }

    /** Returns false when the address is not a private IPv4 literal (ConnectScreen shows the error). */
    fun onConnect(raw: String): Boolean {
        val address = raw.trim()
        val server = try {
            Server(address)
        } catch (_: IllegalArgumentException) {
            return false
        }
        store.saveIp(address)
        _state.value = AppUiState.Connected(server)
        return true
    }

    fun showConnect(message: String) {
        _state.value = AppUiState.Connect(message)
    }

    fun onScan(qrText: String) {
        val request = try {
            PairRequest(qrText)
        } catch (_: IllegalArgumentException) {
            return
        }
        _state.value = AppUiState.Connect(PAIRING_MESSAGE, busy = true)
        viewModelScope.launch {
            val result = withContext(ioDispatcher) { redeem(request) }
            when (result) {
                is PairResult.Success -> finishPairing(result)
                is PairResult.Error -> _state.value = AppUiState.Connect(result.message)
            }
        }
    }

    private sealed interface PairResult {
        data class Success(val server: Server, val ip: String, val cookie: String, val key: String) : PairResult
        data class Error(val message: String) : PairResult
    }

    private fun redeem(request: PairRequest): PairResult {
        for (host in request.hosts) {
            val addresses: Array<InetAddress> = try {
                InetAddress.getAllByName(host)
            } catch (_: UnknownHostException) {
                continue
            }
            for (address in addresses) {
                if (address !is Inet4Address || !address.isSiteLocalAddress) continue
                val ip = address.hostAddress ?: continue
                val server = Server(ip)
                val origin = server.origin
                try {
                    val cookie = redeemer.redeem(request, server, store.key(origin))
                    return PairResult.Success(server, ip, cookie, request.verifiedKey.orEmpty())
                } catch (_: PairRequest.Rejected) {
                    return PairResult.Error(CODE_REJECTED_MESSAGE)
                } catch (_: IOException) {
                    // The next local address may be on the phone's Wi-Fi network.
                } catch (_: GeneralSecurityException) {
                }
            }
        }
        return PairResult.Error(PAIRING_FAILED_MESSAGE)
    }

    private fun finishPairing(result: PairResult.Success) {
        val origin = result.server.origin
        cookieInstaller.install(origin, result.cookie) { ok ->
            if (!ok) {
                _state.value = AppUiState.Connect(SESSION_UNAVAILABLE_MESSAGE)
                return@install
            }
            store.saveKey(origin, result.key)
            store.saveIp(result.ip)
            _state.value = AppUiState.Connected(result.server)
        }
    }

    companion object {
        const val INITIAL_MESSAGE =
            "On your desktop, select Pair phone and generate a code. Scan it here or enter your server IP below."
        const val CAMERA_DENIED_MESSAGE =
            "Camera access denied. Enter the Docker host IP to pair manually."
        const val CONNECT_FAILED_MESSAGE =
            "Connection failed. Check Wi-Fi, the Docker host IP and port 8443."
        const val BACK_MESSAGE = "Connect to the Docker host on your private network."
        const val PAIRING_MESSAGE = "Checking server and pairing..."
        const val CODE_REJECTED_MESSAGE =
            "Code expired or already used. Generate a fresh code on the desktop."
        const val SESSION_UNAVAILABLE_MESSAGE = "Session unavailable. Generate a new code."
        const val PAIRING_FAILED_MESSAGE =
            "Could not verify the host. Check Wi-Fi or use the desktop address option and scan again."
        const val SSL_DEFAULT_MESSAGE = "Server identity check failed. Check the IP and device clock."
        const val KEY_CHANGED_MESSAGE =
            "Server key changed. Connection blocked. Verify the Docker host before resetting app storage."
        const val SESSION_EXPIRED_MESSAGE = "Session expired. Pair the phone again."

        fun factory(store: PairingStore, cookieInstaller: CookieInstaller): ViewModelProvider.Factory =
            viewModelFactory {
                initializer { AppViewModel(store, Dispatchers.IO, PairingRedeemer { r, s, saved -> r.redeem(s, saved) }, cookieInstaller) }
            }
    }
}
