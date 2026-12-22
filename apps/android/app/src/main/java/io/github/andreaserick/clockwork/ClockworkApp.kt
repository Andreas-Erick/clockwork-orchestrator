package io.github.andreaserick.clockwork

import android.app.Application
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/** Holds what must exist once per process: the database, the model files and the model in memory. */
class ClockworkApp : Application() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val store by lazy { ChatStore(this) }
    val files by lazy { ModelFiles(this) }
    val model by lazy { LocalModel(this) }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        // In the background a loaded model is the first thing Android would close the app for.
        if (level >= TRIM_MEMORY_BACKGROUND) scope.launch { model.unloadIfIdle() }
    }
}
