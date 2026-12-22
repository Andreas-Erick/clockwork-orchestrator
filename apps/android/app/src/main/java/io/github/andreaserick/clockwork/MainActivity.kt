package io.github.andreaserick.clockwork

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.PermanentDrawerSheet
import androidx.compose.material3.PermanentNavigationDrawer
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent { ClockworkTheme { Clockwork() } }
    }
}

@Composable
private fun Clockwork(vm: ChatViewModel = viewModel()) {
    var showModels by rememberSaveable { mutableStateOf(false) }
    // Kept here, so that it survives a look at the models and turning the phone.
    val text = rememberTextFieldState()
    val drawer = rememberDrawerState(DrawerValue.Closed)
    val scope = rememberCoroutineScope()

    // Without a model there is nothing to chat with, so that comes first.
    if (showModels || vm.chosen == null) {
        BackHandler(enabled = vm.chosen != null) { showModels = false }
        ModelsScreen(vm, onBack = if (vm.chosen == null) null else ({ showModels = false }))
        return
    }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        if (maxWidth >= 840.dp) {
            // Room for the list beside the chat: tablets, unfolded phones and most phones held sideways.
            PermanentNavigationDrawer(drawerContent = {
                PermanentDrawerSheet(Modifier.width(320.dp)) { ChatList(vm, onPicked = {}, onModels = { showModels = true }) }
            }) {
                ChatScreen(vm, text, onMenu = null, onModels = { showModels = true })
            }
        } else {
            BackHandler(enabled = drawer.isOpen) { scope.launch { drawer.close() } }
            ModalNavigationDrawer(
                drawerState = drawer,
                drawerContent = {
                    ModalDrawerSheet(Modifier.width(320.dp)) {
                        ChatList(vm, onPicked = { scope.launch { drawer.close() } }, onModels = {
                            showModels = true
                            scope.launch { drawer.close() }
                        })
                    }
                },
            ) {
                ChatScreen(vm, text, onMenu = { scope.launch { drawer.open() } }, onModels = { showModels = true })
            }
        }
    }
}
