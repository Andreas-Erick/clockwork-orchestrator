package io.github.andreaserick.clockwork

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper

data class Chat(val id: Long, val title: String)

data class ChatMessage(val id: Long, val fromUser: Boolean, val text: String, val model: String?, val stopped: Boolean, val seconds: Int?)

/** Chats in the app's private database on this phone. */
class ChatStore(context: Context) : SQLiteOpenHelper(context, "chats.db", null, 2) {
    override fun onConfigure(db: SQLiteDatabase) = db.setForeignKeyConstraintsEnabled(true)

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE chats (id INTEGER PRIMARY KEY, title TEXT NOT NULL, updated_at INTEGER NOT NULL)")
        db.execSQL(
            """CREATE TABLE messages (
                id INTEGER PRIMARY KEY,
                chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
                from_user INTEGER NOT NULL,
                text TEXT NOT NULL,
                model TEXT,
                stopped INTEGER NOT NULL DEFAULT 0,
                seconds INTEGER
            )""",
        )
        db.execSQL("CREATE INDEX messages_chat ON messages(chat_id, id)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) db.execSQL("ALTER TABLE messages ADD COLUMN seconds INTEGER")
    }

    fun chats(): List<Chat> = readableDatabase.rawQuery("SELECT id, title FROM chats ORDER BY updated_at DESC, id DESC", null).use { c ->
        buildList { while (c.moveToNext()) add(Chat(c.getLong(0), c.getString(1))) }
    }

    fun messages(chatId: Long): List<ChatMessage> =
        readableDatabase.rawQuery("SELECT id, from_user, text, model, stopped, seconds FROM messages WHERE chat_id = ? ORDER BY id", arrayOf("$chatId")).use { c ->
            buildList {
                while (c.moveToNext()) add(
                    ChatMessage(c.getLong(0), c.getInt(1) == 1, c.getString(2), c.getString(3), c.getInt(4) == 1, if (c.isNull(5)) null else c.getInt(5)),
                )
            }
        }

    fun createChat(title: String): Long = writableDatabase.insertOrThrow("chats", null, ContentValues().apply {
        put("title", title)
        put("updated_at", System.currentTimeMillis())
    })

    fun addMessage(chatId: Long, fromUser: Boolean, text: String, model: String? = null, stopped: Boolean = false, seconds: Int? = null) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.insertOrThrow("messages", null, ContentValues().apply {
                put("chat_id", chatId)
                put("from_user", if (fromUser) 1 else 0)
                put("text", text)
                put("model", model)
                put("stopped", if (stopped) 1 else 0)
                put("seconds", seconds)
            })
            db.update("chats", ContentValues().apply { put("updated_at", System.currentTimeMillis()) }, "id = ?", arrayOf("$chatId"))
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun deleteChat(chatId: Long) {
        writableDatabase.delete("chats", "id = ?", arrayOf("$chatId"))
    }
}
