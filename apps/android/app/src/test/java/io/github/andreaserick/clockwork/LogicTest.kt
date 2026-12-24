package io.github.andreaserick.clockwork

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class ModelsTest {
    @Test
    fun `recommends by what phones report, which is less than on the box`() {
        assertEquals("gemma-4-e4b", recommendedModel(15_600_000_000).id) // sold as 16 GB
        assertEquals("gemma-4-e4b", recommendedModel(11_700_000_000).id) // 12 GB
        assertEquals("gemma-4-e2b", recommendedModel(7_700_000_000).id) // 8 GB
        assertEquals("qwen3-0.6b", recommendedModel(5_700_000_000).id) // 6 GB
        assertEquals("qwen3-0.6b", recommendedModel(0).id)
    }

    @Test
    fun `every model names an exact version and a full checksum`() {
        for (m in MODELS) {
            assertTrue(m.id, Regex("""https://huggingface\.co/litert-community/[^/]+/resolve/[0-9a-f]{40}/[^/]+\.litertlm""").matches(m.url))
            assertTrue(m.id, Regex("[0-9a-f]{64}").matches(m.sha256))
        }
        assertEquals(MODELS.size, MODELS.map { it.fileName }.toSet().size)
    }

    @Test
    fun `sizes read the same in every language`() {
        assertEquals("613 MB", gigabytes(613_722_264))
        assertEquals("3.5 GB", gigabytes(3_486_040_064))
    }

    @Test
    fun `the checksum matches a known one`() {
        val f = File.createTempFile("sum", null).apply { writeText("abc"); deleteOnExit() }
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", sha256(f))
    }
}

class HistoryTest {
    private fun chat(turns: Int, length: Int) = List(turns) { Turn(it % 2 == 0, "x".repeat(length)) }

    @Test
    fun `a short chat is kept whole`() {
        val h = chat(6, 30)
        assertEquals(h, fitHistory(h, "hello", 4096))
    }

    @Test
    fun `a long chat keeps its newest part, starts with the user and leaves room for the answer`() {
        val h = chat(40, 1_000)
        val kept = fitHistory(h, "hello", 4096)
        assertTrue(kept.size in 4..12)
        assertEquals(h.takeLast(kept.size), kept)
        assertTrue(kept.first().fromUser)
        assertTrue(kept.sumOf { estimateTokens(it.text) } + estimateTokens(SYSTEM_PROMPT) + estimateTokens("hello") <= 4096 - answerTokens(4096))
    }

    @Test
    fun `one huge earlier message is left out rather than overflowing`() {
        assertEquals(emptyList<Turn>(), fitHistory(listOf(Turn(true, "x".repeat(50_000)), Turn(false, "ok")), "hello", 4096))
    }

    @Test
    fun `scripts without spaces count one token per character`() {
        assertTrue(estimateTokens("会議".repeat(500)) >= 1_000)
        assertFalse(fitsAlone("会".repeat(4_000), 4096))
        assertTrue(fitsAlone("hello ".repeat(1_000), 4096))
    }

    @Test
    fun `digits and scripts such as Thai count one token per character`() {
        assertFalse(fitsAlone("1234567890 ".repeat(1_400), 8192))
        assertTrue(estimateTokens("สวัสดี".repeat(100)) >= 600)
    }

    @Test
    fun `titles are cut between words and never inside an emoji`() {
        assertEquals("Plan a trip", titleFor("  Plan a trip\nto Oslo"))
        assertEquals("What should I cook tonight with leeks, potatoes…", titleFor("What should I cook tonight with leeks, potatoes and half a cabbage?"))
        assertEquals("x".repeat(47) + "…", titleFor("x".repeat(47) + "😀😀"))
    }
}

class ClockTest {
    @Test
    fun `the hour hand moves between the hours`() {
        assertEquals(0f, hourHandDegrees(0, 0))
        assertEquals(105f, hourHandDegrees(15, 30))
        assertEquals(359.5f, hourHandDegrees(23, 59))
    }

    @Test
    fun `durations read naturally`() {
        assertEquals("7 s", duration(7))
        assertEquals("1 min 5 s", duration(65))
    }
}

class MarkdownTest {
    @Test
    fun `reads headings, lists, code and paragraphs`() {
        assertEquals(
            listOf(
                Block.Heading("Steps"),
                Block.Item("1.", 0, "Boil **water**"),
                Block.Item("•", 1, "salt it"),
                Block.Paragraph("Then wait.\nTen minutes."),
                Block.Code("# not a heading\n- not a list"),
            ),
            parseBlocks("## Steps\n1. Boil **water**\n  - salt it\n\nThen wait.\nTen minutes.\n```python\n# not a heading\n- not a list\n```"),
        )
    }

    @Test
    fun `shows a code block that is still being written`() {
        assertEquals(listOf(Block.Paragraph("Try:"), Block.Code("val x = 1")), parseBlocks("Try:\n```kotlin\nval x = 1"))
    }

    @Test
    fun `styles words and leaves arithmetic and unfinished marks alone`() {
        assertEquals(
            listOf(Span("Use ", Style.PLAIN), Span("val", Style.CODE), Span(" and ", Style.PLAIN), Span("never", Style.BOLD), Span(" ", Style.PLAIN), Span("ever", Style.ITALIC)),
            parseSpans("Use `val` and **never** *ever*"),
        )
        for (plain in listOf("2 * 3 * 4", "a*b*c", "**not closed", "snake_case_name", "")) {
            assertEquals(plain, parseSpans(plain).joinToString("") { it.text })
            assertTrue(plain, parseSpans(plain).all { it.style == Style.PLAIN })
        }
    }
}
