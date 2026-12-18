package org.hivemind.workfloor

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import org.hivemind.workfloor.ui.ConnectScreen
import org.hivemind.workfloor.ui.HivemindBackground
import org.hivemind.workfloor.ui.HivemindTheme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            HivemindTheme {
                var error by remember { mutableStateOf<String?>(null) }
                val help = "On your desktop, select Pair phone and generate a code. Scan it here or enter your server IP below."
                ConnectScreen(help, "", error, onScan = {}, onConnect = { ip ->
                    error = try {
                        Server(ip)
                        null
                    } catch (e: IllegalArgumentException) {
                        "Use a private IPv4 address without a port"
                    }
                })
            }
        }
    }
}
