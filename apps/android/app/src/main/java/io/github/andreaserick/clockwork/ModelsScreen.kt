package io.github.andreaserick.clockwork

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ModelsScreen(vm: ChatViewModel, onBack: (() -> Unit)?) {
    var deleting by remember { mutableStateOf<PhoneModel?>(null) }
    Scaffold(topBar = {
        TopAppBar(
            title = { Text(if (onBack == null) "Welcome to Clockwork" else "Models") },
            navigationIcon = { if (onBack != null) IconAction(R.drawable.ic_back, "Back", onClick = onBack) },
        )
    }) { padding ->
        Column(
            Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                "Chat with an AI that runs on this phone. Nothing you write leaves it, and it works without internet once a model is downloaded.",
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            for (model in MODELS) ModelCard(vm, model, onDelete = { deleting = model })
        }
    }
    deleting?.let { model ->
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text("Delete ${model.name}?") },
            text = { Text("This frees ${gigabytes(model.bytes)}. Your chats stay. You can download the model again later.") },
            confirmButton = { TextButton(onClick = { vm.deleteModel(model); deleting = null }) { Text("Delete", color = MaterialTheme.colorScheme.error) } },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text("Keep") } },
        )
    }
}

@Composable
private fun ModelCard(vm: ChatViewModel, model: PhoneModel, onDelete: () -> Unit) {
    val state = vm.modelStates[model.id] ?: ModelState.Missing
    val inUse = vm.chosen == model
    Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer)) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(model.name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            if (model == vm.recommended) Text("Recommended for this phone", color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelLarge)
            Text(model.summary, color = MaterialTheme.colorScheme.onSurfaceVariant)
            when (state) {
                is ModelState.Downloading -> {
                    LinearProgressIndicator(progress = { state.bytes.toFloat() / model.bytes }, modifier = Modifier.fillMaxWidth())
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            state.waitingFor ?: "${gigabytes(state.bytes)} of ${gigabytes(model.bytes)}. You can leave the app.",
                            Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium,
                        )
                        TextButton(onClick = { vm.cancelDownload(model) }) { Text("Cancel") }
                    }
                }
                ModelState.Checking -> {
                    LinearProgressIndicator(Modifier.fillMaxWidth())
                    Text("Checking the download…", style = MaterialTheme.typography.bodyMedium)
                }
                ModelState.Ready -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (inUse) Text("In use", Modifier.weight(1f), color = MaterialTheme.colorScheme.primary)
                    else Button(onClick = { vm.choose(model) }) { Text("Use this model") }
                    TextButton(onClick = onDelete) { Text("Delete") }
                }
                else -> {
                    if (state is ModelState.Failed) Text(state.reason, color = MaterialTheme.colorScheme.error)
                    val label = "Download ${gigabytes(model.bytes)}"
                    if (model == vm.recommended) Button(onClick = { vm.download(model) }) { Text(label) }
                    else OutlinedButton(onClick = { vm.download(model) }) { Text(label) }
                    Text("Over Wi-Fi only, from huggingface.co", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
}
