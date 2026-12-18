package org.hivemind.workfloor.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlin.math.cos
import kotlin.math.sin

private val MarkGold = Color(0xFFF0D59A)

internal fun hexagonPath(center: Offset, radius: Float): Path {
    val path = Path()
    for (i in 0 until 6) {
        val angle = Math.toRadians((-90 + 60 * i).toDouble())
        val x = center.x + (radius * cos(angle)).toFloat()
        val y = center.y + (radius * sin(angle)).toFloat()
        if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
    }
    path.close()
    return path
}

@Composable
fun HivemindMark(modifier: Modifier = Modifier, size: Dp = 56.dp) {
    Canvas(modifier.size(size).testTag("hivemind_mark")) {
        val center = Offset(this.size.width / 2f, this.size.height / 2f)
        val r = this.size.minDimension / 2f
        val outer = hexagonPath(center, r * 0.92f)
        drawPath(outer, MarkGold.copy(alpha = 0.35f),
            style = Stroke(width = r * 0.32f, join = StrokeJoin.Round))
        drawPath(outer, MarkGold, style = Stroke(width = r * 0.12f, join = StrokeJoin.Round))
        drawPath(hexagonPath(center, r * 0.64f), HivemindCyan.copy(alpha = 0.9f))
        val bar = r * 0.12f
        val gap = r * 0.17f
        drawRect(HivemindBackground, Offset(center.x - gap - bar, center.y - r * 0.30f),
            Size(bar, r * 0.60f))
        drawRect(HivemindBackground, Offset(center.x + gap, center.y - r * 0.30f),
            Size(bar, r * 0.60f))
        drawRect(HivemindBackground, Offset(center.x - gap, center.y - bar / 2f),
            Size(gap * 2f, bar))
    }
}
