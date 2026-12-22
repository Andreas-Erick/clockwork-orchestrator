package io.github.andreaserick.clockwork

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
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
    val drawer = rememberDrawerState(DrawerValue.Closed)
    val scope = rememberCoroutineScope()

    // Without a model there is nothing to chat with, so that comes first.
    if (showModels || vm.chosen == null) {
        BackHandler(enabled = vm.chosen != null) { showModels = false }
        ModelsScreen(vm, onBack = if (vm.chosen == null) null else ({ showModels = false }))
        return
    }
    BackHandler(enabled = drawer.isOpen) { scope.launch { drawer.close() } }
    ModalNavigationDrawer(
        drawerState = drawer,
        drawerContent = {
            ChatList(vm, onPicked = { scope.launch { drawer.close() } }, onModels = {
                showModels = true
                scope.launch { drawer.close() }
            })
        },
    ) {
        ChatScreen(vm, onMenu = { scope.launch { drawer.open() } }, onModels = { showModels = true })
    }
}
