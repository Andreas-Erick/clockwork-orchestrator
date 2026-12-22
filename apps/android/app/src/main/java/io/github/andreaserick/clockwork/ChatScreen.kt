package io.github.andreaserick.clockwork

import android.content.ClipData
import androidx.annotation.DrawableRes
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.NavigationDrawerItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboard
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
import kotlinx.coroutines.launch

@Composable
fun IconAction(@DrawableRes icon: Int, label: String, onClick: () -> Unit) =
    IconButton(onClick = onClick) { Icon(painterResource(icon), contentDescription = label) }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChatScreen(vm: ChatViewModel, onMenu: () -> Unit, onModels: () -> Unit) {
    val draft = vm.draft
    val answeringHere = draft != null && draft.chatId == (vm.chatId ?: -1L)
    Scaffold(
        topBar = {
            CenterAlignedTopAppBar(
                navigationIcon = { IconAction(R.drawable.ic_menu, "Chats", onMenu) },
                title = { TextButton(onClick = onModels) { Text(vm.chosen?.name.orEmpty(), maxLines = 1) } },
                actions = { IconAction(R.drawable.ic_add, "New chat", vm::newChat) },
            )
        },
        bottomBar = { MessageBox(vm, answeringHere) },
    ) { padding ->
        if (vm.chatId == null && !answeringHere) {
            Box(Modifier.fillMaxSize().padding(padding).padding(32.dp), contentAlignment = Alignment.Center) {
                Text(
                    "Ask anything. It stays on this phone.",
                    style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        } else {
            Messages(vm, answeringHere, padding)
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
    ) {
        if (answeringHere) item(key = "draft") { DraftReply(vm) }
        else if (vm.messages.lastOrNull()?.fromUser == true || vm.problem != null && vm.messages.lastOrNull()?.stopped == true) {
            item(key = "unanswered") {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(vm.problem ?: "This wasn't answered.", Modifier.weight(1f), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (vm.messages.lastOrNull()?.fromUser == true) TextButton(onClick = vm::retry, enabled = vm.draft == null) { Text("Try again") }
                }
            }
        }
        items(vm.messages.asReversed(), key = { it.id }) { m -> if (m.fromUser) Question(m.text) else Reply(m) }
    }
}

@Composable
private fun Question(text: String) = Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
    SelectionContainer {
        Text(
            text,
            Modifier.padding(start = 40.dp).clip(RoundedCornerShape(14.dp)).background(MaterialTheme.colorScheme.surfaceContainerHigh).padding(12.dp),
        )
    }
}

@Composable
private fun Reply(message: ChatMessage) {
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxWidth()) {
        Markdown(message.text)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                listOfNotNull(message.model, "stopped".takeIf { message.stopped }).joinToString(" · "),
                Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            IconAction(R.drawable.ic_copy, "Copy answer") {
                scope.launch { clipboard.setClipEntry(ClipData.newPlainText("Answer", message.text).toClipEntry()) }
            }
        }
    }
}

@Composable
private fun DraftReply(vm: ChatViewModel) {
    val text by vm.draftText.collectAsStateWithLifecycle()
    if (text.isNotBlank()) Markdown(text)
    else Text(
        if (vm.draft?.loading == true) "Loading the model. The first time takes longest." else "Thinking…",
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

@Composable
private fun MessageBox(vm: ChatViewModel, answeringHere: Boolean) {
    var text by rememberSaveable { mutableStateOf("") }
    Column(Modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Bottom)).padding(horizontal = 12.dp, vertical = 8.dp)) {
        // A message that is too long never becomes part of the chat, so the reason is shown here.
        if (vm.messages.lastOrNull()?.fromUser != true && vm.draft == null) {
            vm.problem?.let { Text(it, Modifier.padding(4.dp), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium) }
        }
        if (vm.draft != null && !answeringHere) {
            Text("Still answering in another chat.", Modifier.padding(4.dp), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
        }
        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(
                value = text, onValueChange = { text = it }, modifier = Modifier.weight(1f),
                placeholder = { Text("Message") }, maxLines = 6, shape = RoundedCornerShape(24.dp),
            )
            if (vm.draft != null) {
                FilledIconButton(onClick = vm::stop, Modifier.padding(bottom = 4.dp)) { Icon(painterResource(R.drawable.ic_stop), "Stop") }
            } else {
                FilledIconButton(onClick = { if (vm.send(text)) text = "" }, Modifier.padding(bottom = 4.dp), enabled = text.isNotBlank()) {
                    Icon(painterResource(R.drawable.ic_send), "Send")
                }
            }
        }
    }
}

@Composable
fun ChatList(vm: ChatViewModel, onPicked: () -> Unit, onModels: () -> Unit) {
    var deleting by remember { mutableStateOf<Chat?>(null) }
    ModalDrawerSheet(Modifier.widthIn(max = 320.dp)) {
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
    }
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
