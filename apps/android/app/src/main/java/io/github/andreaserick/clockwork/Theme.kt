package io.github.andreaserick.clockwork

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

// The desktop app's colours (packages/web/src/styles/tokens.css): the default theme, and "paper" in light mode.
private val Dark = darkColorScheme(
    primary = Color(0xFF60D3CD), onPrimary = Color(0xFF001B1A),
    primaryContainer = Color(0xFF222C2F), onPrimaryContainer = Color(0xFFECF1F2),
    secondaryContainer = Color(0xFF222C2F), onSecondaryContainer = Color(0xFFECF1F2),
    background = Color(0xFF131A1B), onBackground = Color(0xFFECF1F2),
    surface = Color(0xFF131A1B), onSurface = Color(0xFFECF1F2), onSurfaceVariant = Color(0xFFA0ACAF),
    surfaceContainerLowest = Color(0xFF0E1415), surfaceContainerLow = Color(0xFF1A2224),
    surfaceContainer = Color(0xFF1A2224), surfaceContainerHigh = Color(0xFF222C2F), surfaceContainerHighest = Color(0xFF222C2F),
    outline = Color(0xFF7C888B), outlineVariant = Color(0xFF313A3C),
    error = Color(0xFFF3766F), onError = Color(0xFF2A0503),
)

private val Paper = lightColorScheme(
    primary = Color(0xFF21579C), onPrimary = Color(0xFFFBFAF7),
    primaryContainer = Color(0xFFECE9E4), onPrimaryContainer = Color(0xFF171C23),
    secondaryContainer = Color(0xFFECE9E4), onSecondaryContainer = Color(0xFF171C23),
    background = Color(0xFFF8F5F1), onBackground = Color(0xFF171C23),
    surface = Color(0xFFF8F5F1), onSurface = Color(0xFF171C23), onSurfaceVariant = Color(0xFF575D65),
    surfaceContainerLowest = Color(0xFFECE9E4), surfaceContainerLow = Color(0xFFFEFDFC),
    surfaceContainer = Color(0xFFFEFDFC), surfaceContainerHigh = Color(0xFFF2EFE9), surfaceContainerHighest = Color(0xFFF2EFE9),
    outline = Color(0xFF7A7F86), outlineVariant = Color(0xFFDCD8D2),
    error = Color(0xFFBA3630), onError = Color.White,
)

@Composable
fun ClockworkTheme(content: @Composable () -> Unit) =
    MaterialTheme(colorScheme = if (isSystemInDarkTheme()) Dark else Paper, content = content)
