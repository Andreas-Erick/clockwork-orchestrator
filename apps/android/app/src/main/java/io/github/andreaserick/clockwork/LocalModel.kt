package io.github.andreaserick.clockwork

import android.content.Context
import android.util.Log
import androidx.core.content.edit
import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.Conversation
import com.google.ai.edge.litertlm.ConversationConfig
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.Message
import com.google.ai.edge.litertlm.MessageCallback
import com.google.ai.edge.litertlm.SamplerConfig
import com.google.ai.edge.litertlm.ThinkingConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File

/** Runs one model on this phone. Calls wait for each other, so there is never more than one model in memory. */
class LocalModel(context: Context) {
    private val prefs = context.getSharedPreferences("engine", Context.MODE_PRIVATE)
    private val cacheDir = context.cacheDir.path
    private val lock = Mutex()
    private var engine: Engine? = null
    private var loaded: PhoneModel? = null

    // The open conversation still holds what was said, so the next message doesn't have to be read from the start.
    private var conversation: Conversation? = null
    private var openChat = -1L
    private var openTurns = 0

    /**
     * Answers [prompt]. [history] is what was said before in this chat. Cancelling stops the model.
     * [onLoaded] is called when the model is in memory, [onText] with each new piece of the answer.
     */
    suspend fun reply(model: PhoneModel, file: File, chatId: Long, history: List<Turn>, prompt: String, onLoaded: () -> Unit, onText: (String) -> Unit) =
        withContext(Dispatchers.IO) {
            lock.withLock {
                val ready = load(model, file)
                onLoaded()
                val conv = conversationFor(ready, model, chatId, history, prompt)
                val finished = CompletableDeferred<Throwable?>()
                conv.sendMessageStream(prompt, object : MessageCallback {
                    override fun onMessage(message: Message) = onText(message.contents.toString())
                    override fun onDone() { finished.complete(null) }
                    override fun onError(throwable: Throwable) { finished.complete(throwable) }
                })
                try {
                    finished.await()?.let { throw it }
                    openTurns = history.size + 2
                } catch (e: Throwable) {
                    if (!finished.isCompleted) {
                        conv.cancelProcess()
                        // Closing a conversation the model is still writing to would crash the app.
                        withContext(NonCancellable) { finished.await() }
                    }
                    closeConversation()
                    throw e
                }
            }
        }

    /** Gives the memory back. */
    suspend fun unload() = withContext(NonCancellable + Dispatchers.IO) { lock.withLock { release() } }

    /** As [unload], unless the model is busy. */
    suspend fun unloadIfIdle() = withContext(Dispatchers.IO) {
        if (lock.tryLock()) try { release() } finally { lock.unlock() }
    }

    private fun release() {
        closeConversation()
        engine?.close()
        engine = null
        loaded = null
    }

    private fun closeConversation() {
        conversation?.close()
        conversation = null
        openChat = -1
    }

    private fun load(model: PhoneModel, file: File): Engine {
        engine?.let { if (loaded == model) return it }
        release()
        // Some graphics drivers crash the whole app instead of reporting an error. Attempts are counted before they
        // start and cleared after they return, so two left over means the app died twice in a row: use the processor.
        // One can also mean that the app was closed while loading.
        val key = "gpu-attempts-${model.id}"
        val attempts = prefs.getInt(key, 0)
        val started = if (attempts >= 2) null else {
            prefs.edit(commit = true) { putInt(key, attempts + 1) }
            try {
                start(model, file, Backend.GPU())
            } catch (e: Exception) {
                Log.w(TAG, "graphics chip not usable, using the processor", e)
                null
            } finally {
                prefs.edit(commit = true) { remove(key) }
            }
        }
        return (started ?: start(model, file, Backend.CPU())).also {
            engine = it
            loaded = model
        }
    }

    private fun start(model: PhoneModel, file: File, backend: Backend): Engine {
        val e = Engine(EngineConfig(modelPath = file.path, backend = backend, maxNumTokens = model.contextTokens, cacheDir = cacheDir))
        try {
            e.initialize()
        } catch (failure: Throwable) {
            if (e.isInitialized()) e.close()
            throw failure
        }
        Log.i(TAG, "loaded ${model.id} on ${backend.name}")
        return e
    }

    private fun conversationFor(engine: Engine, model: PhoneModel, chatId: Long, history: List<Turn>, prompt: String): Conversation {
        conversation?.let {
            val room = model.contextTokens - answerTokens(model.contextTokens) - it.getTokenCount()
            if (openChat == chatId && openTurns == history.size && estimateTokens(prompt) <= room) return it
        }
        closeConversation()
        val config = ConversationConfig(
            systemInstruction = Contents.of(SYSTEM_PROMPT),
            initialMessages = fitHistory(history, prompt, model.contextTokens).map { if (it.fromUser) Message.user(it.text) else Message.model(it.text) },
            samplerConfig = SamplerConfig(topK = 40, topP = 0.95, temperature = 0.7),
            maxOutputToken = answerTokens(model.contextTokens),
            // Thinking first made even short answers take many seconds, and it costs battery.
            thinkingConfig = ThinkingConfig(enableThinking = false),
        )
        return engine.createConversation(config).also {
            conversation = it
            openChat = chatId
            openTurns = history.size
        }
    }

    companion object {
        private const val TAG = "Clockwork"
    }
}

/** What to tell the user when the model fails. */
fun modelProblem(e: Throwable): String {
    if (e is CancellationException) throw e
    return "The model couldn't answer. Close other apps to free memory and try again, or choose a smaller model."
}
