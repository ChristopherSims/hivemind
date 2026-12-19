package org.hivemind.workfloor.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
fun ConnectScreen(
    message: String,
    initialAddress: String,
    inputError: String?,
    onScan: () -> Unit,
    onConnect: (String) -> Unit,
) {
    var ip by remember(initialAddress) { mutableStateOf(initialAddress) }
    Box(
        Modifier.fillMaxSize().background(HivemindBackground).systemBarsPadding().imePadding(),
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            modifier = Modifier.padding(16.dp).widthIn(max = 440.dp).fillMaxWidth()
                .testTag("connect_card"),
            shape = RoundedCornerShape(20.dp),
            color = MaterialTheme.colorScheme.surfaceVariant,
        ) {
            Column(
                Modifier.verticalScroll(rememberScrollState()).padding(24.dp).testTag("connect_column"),
                horizontalAlignment = Alignment.Start,
            ) {
                HivemindMark(size = 56.dp)
                Text(
                    text = "HIVEMIND / CONNECT",
                    color = HivemindCyan,
                    fontFamily = FontFamily.Monospace,
                    fontWeight = FontWeight.Bold,
                    fontSize = 24.sp,
                    modifier = Modifier.padding(top = 14.dp, bottom = 12.dp).testTag("connect_title"),
                )
                Text(
                    text = message,
                    color = HivemindOnBackground,
                    fontSize = 16.sp,
                    modifier = Modifier.padding(bottom = 16.dp).testTag("connect_message"),
                )
                OutlinedButton(
                    onClick = onScan,
                    modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp).testTag("connect_scan"),
                ) {
                    Text("SCAN PAIRING QR CODE")
                }
                OutlinedTextField(
                    value = ip,
                    onValueChange = { ip = it },
                    singleLine = true,
                    label = { Text("Server IP") },
                    placeholder = { Text("192.168.1.20") },
                    isError = inputError != null,
                    supportingText = inputError?.let { error -> { Text(error) } },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                    modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp).testTag("connect_ip"),
                )
                Text(
                    text = "You will enter the eight-digit pairing code on the next screen.",
                    color = HivemindOnBackground,
                    fontSize = 13.sp,
                    modifier = Modifier.padding(bottom = 16.dp).testTag("connect_code_hint"),
                )
                Button(
                    onClick = { onConnect(ip.trim()) },
                    modifier = Modifier.fillMaxWidth().testTag("connect_button"),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = HivemindAmber,
                        contentColor = HivemindBackground,
                    ),
                ) {
                    Text(
                        text = "Connect to server",
                        fontFamily = FontFamily.Monospace,
                        fontWeight = FontWeight.Bold,
                    )
                }
                Text(
                    text = "Uses HTTPS on port 8443",
                    color = HivemindOnBackground,
                    fontSize = 12.sp,
                    modifier = Modifier.padding(top = 8.dp).align(Alignment.CenterHorizontally)
                        .testTag("connect_transport"),
                )
            }
        }
    }
}
