package io.github.andreaserick.clockwork

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.ui.unit.dp

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ModelsScreen(vm: ChatViewModel, onBack: (() -> Unit)?) {
    var deleting by remember { mutableStateOf<PhoneModel?>(null) }
    Scaffold(topBar = {
        TopAppBar(
            title = { Text(if (onBack == null) "Clockwork" else "Models") },
            navigationIcon = { if (onBack != null) IconAction(R.drawable.ic_back, "Back", onClick = onBack) },
        )
    }) { padding ->
        Column(
            Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(padding).padding(16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Column(Modifier.widthIn(max = READING_WIDTH), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (onBack == null) {
                    WatchFace(Modifier.padding(vertical = 8.dp).size(96.dp))
                    Text("An AI that lives on your phone", style = MaterialTheme.typography.headlineMedium)
                }
                Text(
                    "Nothing you write leaves this phone, and it works without internet once a model is downloaded.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                ModelCard(vm, vm.recommended, onDelete = { deleting = vm.recommended })
                Text("Other models", Modifier.padding(top = 12.dp), style = MaterialTheme.typography.titleMedium)
                for (model in MODELS - vm.recommended) ModelCard(vm, model, onDelete = { deleting = model })
            }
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
    val featured = model == vm.recommended
    Card(
        Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer),
        border = if (featured) BorderStroke(1.dp, MaterialTheme.colorScheme.primary) else null,
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (featured) Text("Recommended for this phone", color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelLarge)
            Text(model.name, style = if (featured) MaterialTheme.typography.titleLarge else MaterialTheme.typography.titleMedium)
            Text(model.summary, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (vm.phoneMemory < model.minRamBytes) {
                Text("Made for phones with ${model.memoryGb} GB of memory. It may not start on this one.", color = MaterialTheme.colorScheme.tertiary, style = MaterialTheme.typography.bodyMedium)
            }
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
                    if (featured) Button(onClick = { vm.download(model) }) { Text(label) }
                    else OutlinedButton(onClick = { vm.download(model) }, border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline)) { Text(label) }
                    Text("Over Wi-Fi only, from huggingface.co", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
}
