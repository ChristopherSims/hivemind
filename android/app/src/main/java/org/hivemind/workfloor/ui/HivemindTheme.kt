package org.hivemind.workfloor.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

val HivemindBackground = Color(0xFF091126)
val HivemindCyan = Color(0xFF63EDFF)
val HivemindAmber = Color(0xFFFFCF76)
val HivemindOnBackground = Color(0xFFEAF2FF)

internal val HivemindColors = darkColorScheme(
    primary = HivemindCyan,
    onPrimary = HivemindBackground,
    secondary = HivemindAmber,
    onSecondary = HivemindBackground,
    background = HivemindBackground,
    onBackground = HivemindOnBackground,
    surface = HivemindBackground,
    onSurface = HivemindOnBackground,
    surfaceVariant = Color(0xFF121C36),
    onSurfaceVariant = Color(0xFFB9C6E4),
    outline = Color(0xFF3E4F72),
    error = Color(0xFFFF8A80),
)

@Composable
fun HivemindTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = HivemindColors, content = content)
}
