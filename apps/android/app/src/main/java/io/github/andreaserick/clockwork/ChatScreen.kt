package io.github.andreaserick.clockwork

import android.content.ClipData
import android.os.SystemClock
import androidx.annotation.DrawableRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationDrawerItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.toClipEntry
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
fun IconAction(@DrawableRes icon: Int, label: String, onClick: () -> Unit) =
    IconButton(onClick = onClick) { Icon(painterResource(icon), contentDescription = label) }

/** Lines longer than this are hard to read. */
val READING_WIDTH = 680.dp

private class Starter(val label: String, val prompt: String)

/** Things a small model without internet does well. */
private val STARTERS = listOf(
    Starter("Explain something simply", "Explain compound interest with a simple example."),
    Starter("Cook with what I have", "I have eggs, potatoes and an onion. What can I cook in 30 minutes?"),
    Starter("Find the right words", "Write a short, friendly message asking my neighbour to turn the music down."),
)

/** [onMenu] is null when the list of chats is already on screen. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChatScreen(vm: ChatViewModel, text: TextFieldState, onMenu: (() -> Unit)?, onModels: () -> Unit) {
    val draft = vm.draft
    val answeringHere = draft != null && draft.chatId == (vm.chatId ?: -1L)
    val haptics = LocalHapticFeedback.current
    var wasAnswering by remember { mutableStateOf(false) }
    LaunchedEffect(answeringHere) {
        // A short tick when an answer is ready, for someone who has looked away.
        if (wasAnswering && vm.draft == null && vm.messages.lastOrNull()?.let { !it.fromUser && !it.stopped } == true) {
            haptics.performHapticFeedback(HapticFeedbackType.Confirm)
        }
        wasAnswering = answeringHere
    }
    Scaffold(
        topBar = {
            CenterAlignedTopAppBar(
                navigationIcon = { if (onMenu != null) IconAction(R.drawable.ic_menu, "Chats", onMenu) },
                title = {
                    Surface(onClick = onModels, shape = CircleShape, color = MaterialTheme.colorScheme.surfaceContainer) {
                        Row(Modifier.padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(vm.chosen?.name.orEmpty(), style = MaterialTheme.typography.labelLarge, maxLines = 1)
                            Icon(painterResource(R.drawable.ic_down), "Choose a model", Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                },
                actions = { IconAction(R.drawable.ic_add, "New chat", vm::newChat) },
            )
        },
        bottomBar = { MessageBox(vm, text, answeringHere) },
    ) { padding ->
        if (vm.chatId == null && !answeringHere) NewChat(Modifier.fillMaxSize().padding(padding), onStarter = text::setTextAndPlaceCursorAtEnd)
        else Messages(vm, answeringHere, padding)
    }
}

@Composable
private fun NewChat(modifier: Modifier, onStarter: (String) -> Unit) = Box(modifier, contentAlignment = Alignment.Center) {
    Column(Modifier.verticalScroll(rememberScrollState()).padding(24.dp).widthIn(max = 420.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        WatchFace(Modifier.size(148.dp))
        Text("What do you want to know?", Modifier.padding(top = 24.dp), style = MaterialTheme.typography.headlineMedium, textAlign = TextAlign.Center)
        Text("It stays on this phone.", Modifier.padding(top = 4.dp, bottom = 20.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
        for (s in STARTERS) {
            // Fills the message box and sends nothing, so it can be changed first.
            Surface(
                onClick = { onStarter(s.prompt) }, Modifier.fillMaxWidth().padding(vertical = 4.dp),
                shape = RoundedCornerShape(14.dp), color = MaterialTheme.colorScheme.surfaceContainer,
            ) { Text(s.label, Modifier.padding(horizontal = 16.dp, vertical = 14.dp)) }
        }
    }
}

@Composable
private fun Messages(vm: ChatViewModel, answeringHere: Boolean, padding: PaddingValues) {
    val list = rememberLazyListState()
    // The list is upside down, so it starts at the newest message and stays there while an answer grows, but doesn't
    // move when the user has scrolled up to read.
    LaunchedEffect(vm.chatId, answeringHere) { if (answeringHere) list.scrollToItem(0) }
    LazyColumn(
        Modifier.fillMaxSize().padding(padding),
        state = list,
        reverseLayout = true,
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.Top),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (answeringHere) item(key = "draft") { DraftReply(vm) }
        else if (vm.messages.lastOrNull()?.fromUser == true || vm.problem != null && vm.messages.lastOrNull()?.stopped == true) {
            item(key = "unanswered") {
                Row(Modifier.readable(), verticalAlignment = Alignment.CenterVertically) {
                    Text(vm.problem ?: "This wasn't answered.", Modifier.weight(1f), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (vm.messages.lastOrNull()?.fromUser == true) TextButton(onClick = vm::retry, enabled = vm.draft == null) { Text("Try again") }
                }
            }
        }
        items(vm.messages.asReversed(), key = { it.id }) { m -> if (m.fromUser) Question(m.text) else Reply(m) }
    }
}

@Composable
private fun Question(text: String) = Box(Modifier.readable(), contentAlignment = Alignment.CenterEnd) {
    SelectionContainer {
        Text(
            text,
            Modifier.padding(start = 40.dp).clip(RoundedCornerShape(18.dp, 18.dp, 4.dp, 18.dp)).background(MaterialTheme.colorScheme.surfaceContainerHigh).padding(12.dp),
        )
    }
}

@Composable
private fun Reply(message: ChatMessage) {
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    Column(Modifier.readable()) {
        Markdown(message.text)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                listOfNotNull(message.model, message.seconds?.let(::duration), "stopped".takeIf { message.stopped }).joinToString(" · "),
                Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            IconAction(R.drawable.ic_copy, "Copy answer") {
                scope.launch { clipboard.setClipEntry(ClipData.newPlainText("Answer", message.text).toClipEntry()) }
            }
        }
    }
}

@Composable
private fun DraftReply(vm: ChatViewModel) = Box(Modifier.readable()) {
    val text by vm.draftText.collectAsStateWithLifecycle()
    if (text.isNotBlank()) Markdown(text) else vm.draft?.let { Waiting(it, vm.chosen?.name.orEmpty()) }
}

/** What the model is doing, for how long, and the mark ticking along. */
@Composable
private fun Waiting(draft: Draft, model: String) {
    var seconds by remember(draft.since) { mutableStateOf<Int?>(null) }
    LaunchedEffect(draft.since) {
        // Steps shorter than this would only flash by.
        delay(200)
        while (true) {
            val passed = SystemClock.elapsedRealtime() - draft.since
            seconds = (passed / 1_000).toInt()
            delay(1_000 - passed % 1_000)
        }
    }
    val s = seconds ?: return
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Escapement(s)
        Text(
            (if (draft.loading) "Loading $model" else "Reading your message") + if (s > 0) " · ${duration(s)}" else "",
            color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyLarge.copy(fontFeatureSettings = "tnum"),
        )
    }
}

@Composable
private fun MessageBox(vm: ChatViewModel, text: TextFieldState, answeringHere: Boolean) = Box(
    Modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Bottom))
        .padding(horizontal = 12.dp, vertical = 8.dp),
    contentAlignment = Alignment.Center,
) {
    Column(Modifier.readable()) {
        // A message that is too long never becomes part of the chat, so the reason is shown here.
        if (vm.messages.lastOrNull()?.fromUser != true && vm.draft == null) {
            vm.problem?.let { Text(it, Modifier.padding(4.dp), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium) }
        }
        if (vm.draft != null && !answeringHere) {
            Text("Still answering in another chat.", Modifier.padding(4.dp), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
        }
        var focused by remember { mutableStateOf(false) }
        Surface(
            shape = RoundedCornerShape(28.dp), color = MaterialTheme.colorScheme.surfaceContainer,
            border = BorderStroke(if (focused) 2.dp else 1.dp, if (focused) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline),
        ) {
            Row(Modifier.padding(4.dp), verticalAlignment = Alignment.Bottom) {
                BasicTextField(
                    state = text, lineLimits = TextFieldLineLimits.MultiLine(maxHeightInLines = 6),
                    modifier = Modifier.weight(1f).heightIn(min = 48.dp).onFocusChanged { focused = it.isFocused },
                    textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface),
                    cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                    decorator = { field ->
                        Box(Modifier.padding(start = 16.dp, end = 8.dp, top = 11.dp, bottom = 11.dp), contentAlignment = Alignment.CenterStart) {
                            if (text.text.isEmpty()) Text("Message", color = MaterialTheme.colorScheme.onSurfaceVariant)
                            field()
                        }
                    },
                )
                if (vm.draft != null) {
                    FilledIconButton(onClick = vm::stop, Modifier.size(48.dp)) { Icon(painterResource(R.drawable.ic_stop), "Stop") }
                } else {
                    FilledIconButton(onClick = { if (vm.send(text.text.toString())) text.clearText() }, Modifier.size(48.dp), enabled = text.text.isNotBlank()) {
                        Icon(painterResource(R.drawable.ic_send), "Send")
                    }
                }
            }
        }
    }
}

private fun Modifier.readable() = widthIn(max = READING_WIDTH).fillMaxWidth()

@Composable
fun ColumnScope.ChatList(vm: ChatViewModel, onPicked: () -> Unit, onModels: () -> Unit) {
    var deleting by remember { mutableStateOf<Chat?>(null) }
    Text("Chats", Modifier.padding(horizontal = 24.dp, vertical = 16.dp), style = MaterialTheme.typography.titleLarge)
    LazyColumn(Modifier.weight(1f).padding(horizontal = 12.dp)) {
        if (vm.chats.isEmpty()) item { Text("No chats yet.", Modifier.padding(12.dp), color = MaterialTheme.colorScheme.onSurfaceVariant) }
        items(vm.chats, key = { it.id }) { chat ->
            NavigationDrawerItem(
                label = { Text(chat.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                selected = chat.id == vm.chatId,
                onClick = { vm.openChat(chat.id); onPicked() },
                badge = { IconAction(R.drawable.ic_delete, "Delete ${chat.title}") { deleting = chat } },
            )
        }
    }
    HorizontalDivider()
    Row(Modifier.fillMaxWidth().clickable(onClick = onModels).padding(24.dp)) { Text("Models") }
    deleting?.let { chat ->
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text("Delete this chat?") },
            text = { Text("“${chat.title}” is only on this phone and can't be restored.") },
            confirmButton = { TextButton(onClick = { vm.deleteChat(chat.id); deleting = null }) { Text("Delete", color = MaterialTheme.colorScheme.error) } },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text("Keep") } },
        )
    }
}

@Composable
private fun Markdown(text: String) {
    val blocks = remember(text) { parseBlocks(text) }
    SelectionContainer {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            for (block in blocks) when (block) {
                is Block.Paragraph -> Text(styled(block.text))
                is Block.Heading -> Text(styled(block.text), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                is Block.Item -> Row(Modifier.padding(start = (block.depth * 16).dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(block.marker)
                    Text(styled(block.text))
                }
                is Block.Code -> Text(
                    block.text,
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(MaterialTheme.colorScheme.surfaceContainerLowest)
                        .horizontalScroll(rememberScrollState()).padding(12.dp),
                    fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodyMedium,
                )
            }
        }
    }
}

@Composable
private fun styled(text: String): AnnotatedString {
    val codeBackground = MaterialTheme.colorScheme.surfaceContainerHigh
    return remember(text, codeBackground) {
        buildAnnotatedString {
            for (span in parseSpans(text)) withStyle(
                when (span.style) {
                    Style.PLAIN -> SpanStyle()
                    Style.BOLD -> SpanStyle(fontWeight = FontWeight.SemiBold)
                    Style.ITALIC -> SpanStyle(fontStyle = FontStyle.Italic)
                    Style.CODE -> SpanStyle(fontFamily = FontFamily.Monospace, background = codeBackground)
                },
            ) { append(span.text) }
        }
    }
}
