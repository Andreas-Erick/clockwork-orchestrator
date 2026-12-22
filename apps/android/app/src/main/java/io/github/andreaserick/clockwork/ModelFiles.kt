package io.github.andreaserick.clockwork

import android.app.DownloadManager
import android.content.Context
import androidx.core.content.edit
import androidx.core.net.toUri
import java.io.File
import java.security.MessageDigest

sealed interface ModelState {
    data object Missing : ModelState
    data class Downloading(val bytes: Long, val waitingFor: String? = null) : ModelState
    data object Checking : ModelState
    data object Ready : ModelState
    data class Failed(val reason: String) : ModelState
}

/**
 * Model files on the phone. Android's own download service fetches them: it carries on when the app is closed, waits
 * for Wi-Fi, and picks up where it left off.
 */
class ModelFiles(private val context: Context) {
    private val downloads = context.getSystemService(DownloadManager::class.java)
    private val prefs = context.getSharedPreferences("downloads", Context.MODE_PRIVATE)
    private val folder: File? get() = context.getExternalFilesDir("models")

    fun file(model: PhoneModel): File? = folder?.let { File(it, model.fileName) }

    fun isReady(model: PhoneModel): Boolean = file(model)?.length() == model.bytes

    fun start(model: PhoneModel): ModelState {
        val dir = folder ?: return ModelState.Failed("The phone's storage can't be reached right now.")
        cancel(model)
        val missing = model.bytes + SPARE_BYTES - dir.usableSpace
        if (missing > 0) return ModelState.Failed("Not enough space. Free up ${gigabytes(missing)} and try again.")
        val request = DownloadManager.Request(model.url.toUri())
            .setTitle(model.name)
            .setDescription("AI model for Clockwork")
            .setAllowedOverMetered(false)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
            .setDestinationInExternalFilesDir(context, "models", "${model.fileName}.part")
        prefs.edit { putLong(model.id, downloads.enqueue(request)) }
        return ModelState.Downloading(0)
    }

    fun cancel(model: PhoneModel) {
        val id = prefs.getLong(model.id, -1)
        if (id >= 0) downloads.remove(id)
        prefs.edit { remove(model.id) }
        part(model)?.delete()
    }

    fun delete(model: PhoneModel) {
        cancel(model)
        file(model)?.delete()
    }

    /** Where a model stands. [ModelState.Checking] means the download is complete and [verify] is due. */
    fun state(model: PhoneModel): ModelState {
        if (isReady(model)) return ModelState.Ready
        val id = prefs.getLong(model.id, -1)
        if (id < 0) return ModelState.Missing
        downloads.query(DownloadManager.Query().setFilterById(id)).use { c ->
            if (!c.moveToFirst()) {
                // Removed from the system's download list.
                prefs.edit { remove(model.id) }
                return ModelState.Missing
            }
            fun number(column: String) = c.getLong(c.getColumnIndexOrThrow(column))
            val bytes = number(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)
            val reason = number(DownloadManager.COLUMN_REASON).toInt()
            return when (number(DownloadManager.COLUMN_STATUS).toInt()) {
                DownloadManager.STATUS_SUCCESSFUL -> ModelState.Checking
                DownloadManager.STATUS_FAILED -> ModelState.Failed(failure(reason))
                DownloadManager.STATUS_PAUSED -> ModelState.Downloading(
                    bytes,
                    when (reason) {
                        DownloadManager.PAUSED_QUEUED_FOR_WIFI -> "Waiting for Wi-Fi"
                        DownloadManager.PAUSED_WAITING_FOR_NETWORK -> "Waiting for a connection"
                        else -> "Trying again soon"
                    },
                )
                // Accepted, but Android has no Wi-Fi with internet to start it on.
                DownloadManager.STATUS_PENDING -> ModelState.Downloading(bytes, "Waiting for Wi-Fi")
                else -> ModelState.Downloading(bytes)
            }
        }
    }

    /** Compares the finished download with the published checksum before it can be used. */
    fun verify(model: PhoneModel): ModelState {
        val part = part(model)
        val target = file(model)
        if (part == null || target == null || !part.exists()) {
            cancel(model)
            return ModelState.Failed("The downloaded file is gone. Please download it again.")
        }
        if (part.length() != model.bytes || sha256(part) != model.sha256) {
            cancel(model)
            return ModelState.Failed("The download was damaged. Please try again.")
        }
        if (!part.renameTo(target)) return ModelState.Failed("The model couldn't be saved. Please try again.")
        // The file has its final name now, so this only clears the entry from the system's list.
        cancel(model)
        return ModelState.Ready
    }

    private fun part(model: PhoneModel): File? = folder?.let { File(it, "${model.fileName}.part") }

    private fun failure(reason: Int): String = when (reason) {
        DownloadManager.ERROR_INSUFFICIENT_SPACE -> "The phone ran out of space."
        in 400..599 -> "The download site refused the request (error $reason). Please try again later."
        else -> "The download stopped. Please try again."
    }
}

fun sha256(file: File): String {
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { input ->
        val buffer = ByteArray(1 shl 20)
        while (true) {
            val n = input.read(buffer)
            if (n < 0) break
            digest.update(buffer, 0, n)
        }
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
}
