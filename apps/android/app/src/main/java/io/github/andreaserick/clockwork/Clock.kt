package io.github.andreaserick.clockwork

import android.animation.ValueAnimator
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import java.time.LocalTime
import kotlin.math.cos
import kotlin.math.sin

/** Degrees clockwise from twelve o'clock. */
fun hourHandDegrees(hour: Int, minute: Int): Float = (hour % 12) * 30f + minute * 0.5f

/** The app's mark: an open ring and one hand on a hub. [radius] is the middle of the ring. */
private fun DrawScope.mark(radius: Float, handDegrees: Float, ring: Color, hand: Color) {
    val r = radius
    drawArc(
        ring, startAngle = 48f, sweepAngle = 264f, useCenter = false,
        topLeft = Offset(center.x - r, center.y - r), size = Size(2 * r, 2 * r), style = Stroke(r * 0.39f, cap = StrokeCap.Round),
    )
    drawLine(hand, center, at(handDegrees, r * 0.62f), strokeWidth = r * 0.29f, cap = StrokeCap.Round)
    drawCircle(hand, r * 0.35f)
}

private fun DrawScope.at(degrees: Float, distance: Float): Offset {
    val a = Math.toRadians(degrees - 90.0)
    return Offset(center.x + distance * cos(a).toFloat(), center.y + distance * sin(a).toFloat())
}

/** The mark as a clock that shows the real time: the hand is the hour, and the lit marks around it are the minutes. */
@Composable
fun WatchFace(modifier: Modifier = Modifier) {
    var now by remember { mutableStateOf(LocalTime.now()) }
    LaunchedEffect(Unit) {
        while (true) {
            now = LocalTime.now()
            delay(60_000L - now.second * 1_000L - now.nano / 1_000_000)
        }
    }
    val ink = MaterialTheme.colorScheme.onSurface
    val accent = MaterialTheme.colorScheme.primary
    val quiet = MaterialTheme.colorScheme.outlineVariant
    Canvas(modifier) {
        val edge = size.minDimension / 2
        for (minute in 0 until 60) {
            val long = minute % 5 == 0
            drawLine(
                if (minute <= now.minute) accent else quiet,
                at(minute * 6f, edge * (if (long) 0.87f else 0.91f)), at(minute * 6f, edge * 0.98f),
                strokeWidth = (if (long) 2.dp else 1.dp).toPx(), cap = StrokeCap.Round,
            )
        }
        mark(edge * 0.56f, hourHandDegrees(now.hour, now.minute), ink, accent)
    }
}

/** The mark moving on by one step a second, as a clock's escapement does. It stands still if animations are off. */
@Composable
fun Escapement(seconds: Int, modifier: Modifier = Modifier) {
    val moving = remember { ValueAnimator.areAnimatorsEnabled() }
    val angle by animateFloatAsState(
        90f + if (moving) seconds * 30f else 0f, spring(dampingRatio = Spring.DampingRatioMediumBouncy, stiffness = Spring.StiffnessMedium), label = "tick",
    )
    val ink = MaterialTheme.colorScheme.onSurfaceVariant
    val accent = MaterialTheme.colorScheme.primary
    Canvas(modifier.size(28.dp)) { mark(size.minDimension * 0.4f, angle, ink, accent) }
}
