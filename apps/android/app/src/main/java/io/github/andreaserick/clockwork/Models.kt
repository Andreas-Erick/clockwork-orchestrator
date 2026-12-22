package io.github.andreaserick.clockwork

/** A model the app offers. The address names an exact version, and the download is checked against [sha256]. */
data class PhoneModel(
    val id: String,
    val name: String,
    val summary: String,
    val url: String,
    val bytes: Long,
    val sha256: String,
    /** Memory the phone needs in total. Phones report a little less than the number on the box. */
    val minRamBytes: Long,
    val contextTokens: Int,
    /** What [minRamBytes] is called on the box. */
    val memoryGb: Int,
) {
    val fileName: String get() = "$id.litertlm"
}

private const val HUB = "https://huggingface.co/litert-community"

/** Strongest first. All are free to download under Apache 2.0, without an account. */
val MODELS = listOf(
    PhoneModel(
        id = "gemma-4-e4b",
        name = "Gemma 4 E4B",
        summary = "The best answers of the three.",
        url = "$HUB/gemma-4-E4B-it-litert-lm/resolve/b36a48015f01c40eb6f973fc4dd3b7e67d1f734e/gemma-4-E4B-it.litertlm",
        bytes = 3_486_040_064,
        sha256 = "5fe10535721076d52470ace26f54952b1648fbbaf5e56f707e5432a74dc5bd1d",
        minRamBytes = 10_500_000_000,
        contextTokens = 8192,
        memoryGb = 12,
    ),
    PhoneModel(
        id = "gemma-4-e2b",
        name = "Gemma 4 E2B",
        summary = "Good answers, quicker and lighter.",
        url = "$HUB/gemma-4-E2B-it-litert-lm/resolve/c6a1202a829ddd234650c1adaebfa7215c935c8b/gemma-4-E2B-it.litertlm",
        bytes = 2_481_831_936,
        sha256 = "3bbd6af6e175fec302cf1a0ebbbf13a0dd15a446215e20abec980042d9f27415",
        minRamBytes = 7_000_000_000,
        contextTokens = 8192,
        memoryGb = 8,
    ),
    PhoneModel(
        id = "qwen3-0.6b",
        name = "Qwen3 0.6B",
        summary = "A small download that runs almost anywhere. Often wrong, so only for trying the app out.",
        url = "$HUB/Qwen3-0.6B/resolve/8d42ab5f1db14cad987fac57aeb17d070f9e180d/Qwen3-0.6B.litertlm",
        bytes = 613_722_264,
        sha256 = "c5f39b4191926786c3e6668b62af4d6eb15248dfc7a5348252a9b406f33f2108",
        minRamBytes = 0,
        contextTokens = 4096,
        memoryGb = 0,
    ),
)

fun modelById(id: String?): PhoneModel? = MODELS.find { it.id == id }

fun recommendedModel(totalRamBytes: Long): PhoneModel = MODELS.first { totalRamBytes >= it.minRamBytes }

/** Space to leave free on the phone after a download. */
const val SPARE_BYTES = 1_000_000_000L

fun gigabytes(bytes: Long): String =
    if (bytes < 1_000_000_000) "${bytes / 1_000_000} MB" else "%.1f GB".format(java.util.Locale.ROOT, bytes / 1e9)
