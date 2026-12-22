package io.github.andreaserick.clockwork

/** The parts of Markdown that chat models use. Anything else is shown as it was written. */
sealed interface Block {
    data class Paragraph(val text: String) : Block
    data class Heading(val text: String) : Block
    data class Item(val marker: String, val depth: Int, val text: String) : Block
    data class Code(val text: String) : Block
}

private val HEADING = Regex("""^#{1,6}\s+(.+?)\s*#*$""")
private val ITEM = Regex("""^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$""")
private val FENCE = Regex("""^\s*```.*$""")

fun parseBlocks(markdown: String): List<Block> {
    val blocks = mutableListOf<Block>()
    val paragraph = mutableListOf<String>()
    var code: MutableList<String>? = null
    fun endParagraph() {
        if (paragraph.isNotEmpty()) blocks += Block.Paragraph(paragraph.joinToString("\n"))
        paragraph.clear()
    }
    for (line in markdown.lines()) {
        val open = code
        if (FENCE.matches(line)) {
            endParagraph()
            if (open != null) blocks += Block.Code(open.joinToString("\n"))
            code = if (open == null) mutableListOf() else null
            continue
        }
        if (open != null) {
            open += line
            continue
        }
        val heading = HEADING.find(line)
        val item = ITEM.find(line)
        when {
            line.isBlank() -> endParagraph()
            heading != null -> {
                endParagraph()
                blocks += Block.Heading(heading.groupValues[1])
            }
            item != null -> {
                endParagraph()
                val (indent, marker, text) = item.destructured
                blocks += Block.Item(if (marker[0].isDigit()) marker else "•", (indent.length / 2).coerceAtMost(3), text)
            }
            else -> paragraph += line.trim()
        }
    }
    // A code block still being written has no closing fence yet.
    code?.let { blocks += Block.Code(it.joinToString("\n")) }
    endParagraph()
    return blocks
}

enum class Style { PLAIN, BOLD, ITALIC, CODE }

data class Span(val text: String, val style: Style)

private val INLINE = Regex("""`([^`\n]+)`|\*\*(\S(?:.*?\S)?)\*\*|(?<![\w*])\*(\S(?:[^*\n]*?\S)?)\*(?![\w*])""")

fun parseSpans(text: String): List<Span> {
    val spans = mutableListOf<Span>()
    var at = 0
    for (m in INLINE.findAll(text)) {
        if (m.range.first > at) spans += Span(text.substring(at, m.range.first), Style.PLAIN)
        val (code, bold, italic) = m.destructured
        spans += when {
            code.isNotEmpty() -> Span(code, Style.CODE)
            bold.isNotEmpty() -> Span(bold, Style.BOLD)
            else -> Span(italic, Style.ITALIC)
        }
        at = m.range.last + 1
    }
    if (at < text.length) spans += Span(text.substring(at), Style.PLAIN)
    return spans
}
