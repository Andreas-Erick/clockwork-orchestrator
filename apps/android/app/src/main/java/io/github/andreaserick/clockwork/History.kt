package io.github.andreaserick.clockwork

data class Turn(val fromUser: Boolean, val text: String)

/**
 * A careful guess, on the high side: about three characters per token in Latin text, and one token for each digit and
 * for each character of scripts from Hindi and Thai to Chinese and Japanese.
 */
fun estimateTokens(text: String): Int {
    val dense = text.count { it.isDigit() || it.code >= 0x0900 }
    return dense + (text.length - dense + 2) / 3 + 4
}

/** A quarter of the model's room is kept for the answer. */
fun answerTokens(contextTokens: Int): Int = contextTokens / 4

fun fitsAlone(prompt: String, contextTokens: Int): Boolean =
    estimateTokens(prompt) + estimateTokens(SYSTEM_PROMPT) <= contextTokens - answerTokens(contextTokens)

/** The newest part of the chat that fits beside [prompt], starting with a message from the user. */
fun fitHistory(history: List<Turn>, prompt: String, contextTokens: Int): List<Turn> {
    var room = contextTokens - answerTokens(contextTokens) - estimateTokens(SYSTEM_PROMPT) - estimateTokens(prompt)
    val kept = history.takeLastWhile { turn ->
        room -= estimateTokens(turn.text)
        room >= 0
    }
    return kept.dropWhile { !it.fromUser }
}

const val SYSTEM_PROMPT =
    "You are a helpful assistant running entirely on the user's phone, without internet access. " +
        "Answer in the user's language. Be clear and brief. If you don't know something, say so."

fun duration(seconds: Int): String = if (seconds < 60) "$seconds s" else "${seconds / 60} min ${seconds % 60} s"

fun titleFor(message: String): String {
    val line = message.trim().lineSequence().first().trim()
    if (line.length <= 48) return line
    val cut = line.take(48)
    // Not in the middle of a word, nor of an emoji.
    val space = cut.lastIndexOf(' ')
    return (if (space > 20) cut.take(space) else cut.trimEnd { it.isHighSurrogate() }) + "…"
}
