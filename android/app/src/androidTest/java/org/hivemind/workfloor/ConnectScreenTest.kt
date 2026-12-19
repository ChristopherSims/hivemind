package org.hivemind.workfloor

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.width
import org.hivemind.workfloor.ui.ConnectScreen
import org.hivemind.workfloor.ui.HivemindTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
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

    @Test fun showsBrandMarkBoundedCardAndSinglePortFreeConnectLabel() {
        compose.setContent {
            HivemindTheme { ConnectScreen("help text", "", null, onScan = {}, onConnect = {}) }
        }
        compose.onNodeWithTag("hivemind_mark").assertExists()
        val cardWidth = compose.onNodeWithTag("connect_card").getUnclippedBoundsInRoot().width
        // One dp of slack for pixel rounding at 250 dpi (440dp = 687.5px).
        assertTrue("connect card width $cardWidth exceeds 440.dp", cardWidth <= 440.dp + 1.dp)
        compose.onNodeWithText("Connect to server").assertExists()
        compose.onNodeWithText("Uses HTTPS on port 8443").assertExists()
        assertTrue(
            compose.onAllNodesWithText("CONNECT / HTTPS 8443").fetchSemanticsNodes().isEmpty(),
        )
    }

    @Test fun capsTheFormWidthAndNamesTheCodeStep() {
        compose.setContent {
            HivemindTheme { ConnectScreen("help text", "", null, onScan = {}, onConnect = {}) }
        }
        val columnWidth = compose.onNodeWithTag("connect_column").getUnclippedBoundsInRoot().width
        // One dp of slack for pixel rounding at 250 dpi.
        assertTrue("connect column width $columnWidth exceeds 480.dp", columnWidth <= 480.dp + 1.dp)
        compose.onNodeWithText("Connect to server").assertIsDisplayed()
        compose.onNodeWithText("Uses HTTPS on port 8443", substring = true).assertIsDisplayed()
        compose.onNodeWithText("eight-digit pairing code on the next screen", substring = true)
            .assertIsDisplayed()
    }
}
