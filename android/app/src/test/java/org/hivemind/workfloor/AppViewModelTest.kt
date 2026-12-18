package org.hivemind.workfloor

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException

@OptIn(ExperimentalCoroutinesApi::class)
class AppViewModelTest {
    private val dispatcher = StandardTestDispatcher()
    private val qr = "HM1|01234567|AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=|192.168.1.20"

    @Before fun setUpMain() = Dispatchers.setMain(dispatcher)

    @After fun tearDownMain() = Dispatchers.resetMain()

    private fun viewModel(
        store: PairingStore,
        redeemer: PairingRedeemer = PairingRedeemer { _, _, _ -> "hivemind_session=phone.abc; Path=/" },
        installer: CookieInstaller = CookieInstaller { _, _, done -> done(true) },
    ) = AppViewModel(store, dispatcher, redeemer, installer)

    @Test fun startsOnConnectWithoutSavedIp() {
        val state = viewModel(FakePairingStore()).state.value
        assertEquals(AppUiState.Connect(AppViewModel.INITIAL_MESSAGE), state)
    }

    @Test fun resumesConnectedWhenSavedIpIsValidAndClearsInvalid() {
        val store = FakePairingStore().apply { saveIp("192.168.1.20") }
        assertEquals(AppUiState.Connected(Server("192.168.1.20")), viewModel(store).state.value)

        val bad = FakePairingStore().apply { saveIp("8.8.8.8") }
        val vm = viewModel(bad)
        assertEquals(AppUiState.Connect(AppViewModel.INITIAL_MESSAGE), vm.state.value)
        assertEquals(null, bad.ip())
    }

    @Test fun onConnectValidatesAndPersists() {
        val store = FakePairingStore()
        val vm = viewModel(store)
        assertFalse(vm.onConnect("8.8.8.8"))
        assertTrue(vm.state.value is AppUiState.Connect)
        assertTrue(vm.onConnect(" 192.168.1.20 "))
        assertEquals(AppUiState.Connected(Server("192.168.1.20")), vm.state.value)
        assertEquals("192.168.1.20", store.ip())
    }

    @Test fun scanSuccessStoresKeyAndIpAndConnects() = runTest(dispatcher) {
        val store = FakePairingStore()
        val vm = viewModel(store)
        vm.onScan(qr)
        advanceUntilIdle()
        assertEquals(AppUiState.Connected(Server("192.168.1.20")), vm.state.value)
        assertEquals("192.168.1.20", store.ip())
        assertTrue(store.keys.containsKey("https://192.168.1.20:8443"))
    }

    @Test fun scanRejectedShowsCodeExpiredMessage() = runTest(dispatcher) {
        val vm = viewModel(FakePairingStore(), redeemer = PairingRedeemer { _, _, _ -> throw PairRequest.Rejected() })
        vm.onScan(qr)
        advanceUntilIdle()
        assertEquals(AppUiState.Connect(AppViewModel.CODE_REJECTED_MESSAGE), vm.state.value)
    }

    @Test fun scanNetworkFailureShowsVerificationMessage() = runTest(dispatcher) {
        val vm = viewModel(FakePairingStore(), redeemer = PairingRedeemer { _, _, _ -> throw IOException("down") })
        vm.onScan(qr)
        advanceUntilIdle()
        assertEquals(AppUiState.Connect(AppViewModel.PAIRING_FAILED_MESSAGE), vm.state.value)
    }

    @Test fun cookieFailureShowsSessionUnavailableAndStoresNothing() = runTest(dispatcher) {
        val store = FakePairingStore()
        val vm = viewModel(store, installer = CookieInstaller { _, _, done -> done(false) })
        vm.onScan(qr)
        advanceUntilIdle()
        assertEquals(AppUiState.Connect(AppViewModel.SESSION_UNAVAILABLE_MESSAGE), vm.state.value)
        assertEquals(null, store.ip())
        assertTrue(store.keys.isEmpty())
    }

    @Test fun invalidQrIsIgnored() {
        val vm = viewModel(FakePairingStore())
        vm.onScan("not-a-qr")
        assertEquals(AppUiState.Connect(AppViewModel.INITIAL_MESSAGE), vm.state.value)
    }
}
