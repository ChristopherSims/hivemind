package org.hivemind.workfloor

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import org.hivemind.workfloor.ui.HivemindMark
import org.hivemind.workfloor.ui.HivemindTheme
import org.junit.Rule
import org.junit.Test

class HivemindMarkTest {
    @get:Rule val compose = createComposeRule()

    @Test fun rendersTheHoneycombMark() {
        compose.setContent { HivemindTheme { HivemindMark() } }
        compose.onNodeWithTag("hivemind_mark").assertExists()
    }
}
