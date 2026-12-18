package org.hivemind.workfloor

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import org.hivemind.workfloor.ui.ConnectScreen
import org.hivemind.workfloor.ui.HivemindTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class ConnectScreenTest {
    @get:Rule val compose = createComposeRule()

    @Test fun showsTitleAndCallsConnectWithTrimmedIp() {
        var connected: String? = null
        compose.setContent {
            HivemindTheme {
                ConnectScreen("help text", "", null, onScan = {}, onConnect = { connected = it })
            }
        }
        compose.onNodeWithText("HIVEMIND / CONNECT").assertIsDisplayed()
        compose.onNodeWithTag("connect_ip").performTextInput(" 192.168.1.20 ")
        compose.onNodeWithTag("connect_button").performClick()
        assertEquals("192.168.1.20", connected)
    }

    @Test fun showsInputError() {
        compose.setContent {
            HivemindTheme { ConnectScreen("m", "", "Use a private IPv4 address without a port", {}, {}) }
        }
        compose.onNodeWithText("Use a private IPv4 address without a port").assertIsDisplayed()
    }
}
