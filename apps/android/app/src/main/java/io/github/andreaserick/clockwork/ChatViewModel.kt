package io.github.andreaserick.clockwork

import android.app.ActivityManager
import android.app.Application
import android.os.SystemClock
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.edit
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** An answer being written. [since] is when it started loading the model or, after that, reading the message. */
data class Draft(val chatId: Long, val loading: Boolean = true, val since: Long = SystemClock.elapsedRealtime())

class ChatViewModel(application: Application) : AndroidViewModel(application) {
    private val app = application as ClockworkApp
    private val prefs = application.getSharedPreferences("choices", Application.MODE_PRIVATE)
    private var answering: Job? = null
    private var watching: Job? = null

    val phoneMemory: Long =
        ActivityManager.MemoryInfo().also { application.getSystemService(ActivityManager::class.java).getMemoryInfo(it) }.totalMem
    val recommended: PhoneModel = recommendedModel(phoneMemory)

    var chats by mutableStateOf(emptyList<Chat>())
        private set
    var chatId by mutableStateOf<Long?>(null)
        private set
    var messages by mutableStateOf(emptyList<ChatMessage>())
        private set
    var draft by mutableStateOf<Draft?>(null)
        private set
    private val written = MutableStateFlow("")
    val draftText: StateFlow<String> = written
    var problem by mutableStateOf<String?>(null)
        private set
    val modelStates = mutableStateMapOf<String, ModelState>()
    var chosen by mutableStateOf(modelById(prefs.getString("model", null))?.takeIf(app.files::isReady))
        private set

    init {
        for (m in MODELS) modelStates[m.id] = app.files.state(m)
        if (chosen == null) chosen = MODELS.find(app.files::isReady)
        watchDownloads()
        viewModelScope.launch { chats = io { app.store.chats() } }
    }

    fun newChat() {
        chatId = null
        messages = emptyList()
        problem = null
    }

    fun openChat(id: Long) {
        chatId = id
        messages = emptyList()
        problem = null
        viewModelScope.launch { refresh(id) }
    }

    fun deleteChat(id: Long) {
        viewModelScope.launch {
            if (draft?.chatId == id) {
                answering?.cancel()
                answering?.join()
            }
            io { app.store.deleteChat(id) }
            chats = io { app.store.chats() }
            if (chatId == id) newChat()
        }
    }

    /** Sends [text], and returns false when it can't be sent, so that it stays in the message box. */
    fun send(text: String): Boolean {
        val prompt = text.trim()
        val model = chosen
        if (prompt.isEmpty() || model == null || draft != null) return false
        if (!fitsAlone(prompt, model.contextTokens)) {
            problem = "This message is too long for ${model.name}. Send it in shorter parts."
            return false
        }
        problem = null
        // Set before anything waits, so that a second tap finds it.
        draft = Draft(chatId ?: -1)
        val openId = chatId
        answering = viewModelScope.launch {
            try {
                // Stop can come before the answer starts. The question is saved and shown all the same, with "Try again".
                val id = withContext(NonCancellable) {
                    val saved = openId ?: io { app.store.createChat(titleFor(prompt)) }
                    io { app.store.addMessage(saved, fromUser = true, text = prompt) }
                    if (chatId == openId) chatId = saved
                    chats = io { app.store.chats() }
                    refresh(saved)
                    saved
                }
                answer(id, model)
            } finally {
                draft = null
            }
        }
        return true
    }

    /** Asks the last question again, after a failure or when the app was closed before the answer was finished. */
    fun retry() {
        val id = chatId ?: return
        val model = chosen ?: return
        if (draft != null) return
        problem = null
        draft = Draft(id)
        answering = viewModelScope.launch { answer(id, model) }
    }

    fun stop() {
        answering?.cancel()
    }

    private suspend fun answer(id: Long, model: PhoneModel) {
        draft = Draft(id)
        written.value = ""
        val started = SystemClock.elapsedRealtime()
        var stopped = false
        try {
            val file = app.files.file(model)?.takeIf { app.files.isReady(model) } ?: error("model file missing")
            val turns = io { app.store.messages(id) }.map { Turn(it.fromUser, it.text) }
            val question = turns.lastOrNull()?.takeIf { it.fromUser } ?: return
            app.model.reply(
                model, file, id, turns.dropLast(1), question.text,
                onLoaded = { viewModelScope.launch { draft = draft?.copy(loading = false, since = SystemClock.elapsedRealtime()) } },
                onText = { piece -> written.update { it + piece } },
            )
        } catch (e: CancellationException) {
            stopped = true
            throw e
        } catch (e: Exception) {
            Log.e("Clockwork", "answer failed", e)
            if (chatId == id) problem = modelProblem(e)
            stopped = true
        } finally {
            withContext(NonCancellable) {
                val text = written.value.trim()
                val seconds = ((SystemClock.elapsedRealtime() - started) / 1_000).toInt().coerceAtLeast(1)
                if (text.isNotEmpty()) io { app.store.addMessage(id, fromUser = false, text = text, model = model.name, stopped = stopped, seconds = seconds) }
                refresh(id)
                draft = null
            }
        }
    }

    private suspend fun refresh(id: Long) {
        val loaded = io { app.store.messages(id) }
        if (chatId == id) messages = loaded
    }

    fun choose(model: PhoneModel) {
        chosen = model
        prefs.edit { putString("model", model.id) }
    }

    fun download(model: PhoneModel) {
        modelStates[model.id] = app.files.start(model)
        watchDownloads()
    }

    fun cancelDownload(model: PhoneModel) {
        app.files.cancel(model)
        modelStates[model.id] = ModelState.Missing
    }

    fun deleteModel(model: PhoneModel) {
        viewModelScope.launch {
            if (chosen == model) {
                answering?.cancel()
                answering?.join()
                app.model.unload()
            }
            io { app.files.delete(model) }
            modelStates[model.id] = ModelState.Missing
            if (chosen == model) chosen = MODELS.find(app.files::isReady)
        }
    }

    private fun watchDownloads() {
        if (watching?.isActive == true) return
        watching = viewModelScope.launch {
            while (true) {
                val open = MODELS.filter { modelStates[it.id] is ModelState.Downloading || modelStates[it.id] == ModelState.Checking }
                if (open.isEmpty()) break
                for (m in open) {
                    var state = io { app.files.state(m) }
                    if (state == ModelState.Checking) {
                        modelStates[m.id] = state
                        state = io { app.files.verify(m) }
                        if (state == ModelState.Ready && chosen == null) choose(m)
                    }
                    modelStates[m.id] = state
                }
                delay(1_000)
            }
        }
    }

    private suspend fun <T> io(block: () -> T): T = withContext(Dispatchers.IO) { block() }
}
