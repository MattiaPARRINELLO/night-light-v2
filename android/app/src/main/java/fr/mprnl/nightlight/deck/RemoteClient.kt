package fr.mprnl.nightlight.deck

import android.os.Handler
import android.os.Looper
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit
import kotlin.math.min

/**
 * Liaison WebSocket avec la télécommande du serveur.
 *
 * Reconnexion automatique avec backoff, battement `hello` pour garder le show
 * en mode piloté. Le jeton ne sort jamais d'ici : il n'est ni loggé, ni inclus
 * dans un message d'erreur affiché.
 */
class RemoteClient(private val listener: Listener) {

    interface Listener {
        fun onConnection(connection: Connection, detail: String)
        fun onRemoteUpdate(update: RemoteUpdate)
    }

    data class Config(val url: String, val token: String)

    private val main = Handler(Looper.getMainLooper())
    private val client = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private var socket: WebSocket? = null
    private var config: Config? = null
    private var generation = 0
    private var retry = 0
    private var active = false

    private val heartbeat = object : Runnable {
        override fun run() {
            if (!active) return
            sendHello()
            main.postDelayed(this, HEARTBEAT_MS)
        }
    }

    private val reconnect = Runnable {
        if (active) open()
    }

    fun connect(config: Config) {
        this.config = config
        active = true
        retry = 0
        cancelPending()
        closeSocket()
        open()
    }

    fun stop() {
        active = false
        cancelPending()
        closeSocket()
    }

    fun isOpen(): Boolean = socket != null

    fun sendHello() {
        send(RemoteProtocol.command("hello"))
    }

    fun send(command: String): Boolean {
        val current = socket ?: return false
        return runCatching { current.send(command) }.getOrDefault(false)
    }

    private fun open() {
        val config = config ?: return
        if (!active) return
        val currentGeneration = ++generation
        listener.onConnection(Connection.Connecting, "")
        val request = runCatching {
            Request.Builder()
                .url(config.url)
                .header("Authorization", "Bearer ${config.token}")
                .build()
        }.getOrNull()
        if (request == null) {
            listener.onConnection(Connection.Offline, "Adresse invalide")
            return
        }
        val newSocket = client.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (currentGeneration != generation) {
                    webSocket.close(1000, null)
                    return
                }
                retry = 0
                main.post {
                    if (currentGeneration != generation) return@post
                    socket = webSocket
                    listener.onConnection(Connection.Connected, "")
                    main.removeCallbacks(heartbeat)
                    main.post(heartbeat)
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val update = RemoteProtocol.parse(text) ?: return
                main.post {
                    if (currentGeneration != generation) return@post
                    listener.onRemoteUpdate(update)
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (currentGeneration != generation) return
                main.post {
                    if (currentGeneration != generation) return@post
                    socket = null
                    main.removeCallbacks(heartbeat)
                    listener.onConnection(Connection.Offline, "")
                    scheduleReconnect()
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (currentGeneration != generation) return
                val code = response?.code ?: 0
                val authFailure = code == 401 || code == 403 ||
                    t.message?.contains("401") == true ||
                    t.message?.contains("403") == true ||
                    t.message?.contains("Unauthorized", ignoreCase = true) == true ||
                    t.message?.contains("Forbidden", ignoreCase = true) == true
                main.post {
                    if (currentGeneration != generation) return@post
                    socket = null
                    main.removeCallbacks(heartbeat)
                    if (authFailure) {
                        active = false
                        listener.onConnection(Connection.AuthError, "")
                    } else {
                        listener.onConnection(Connection.Offline, "")
                        scheduleReconnect()
                    }
                }
            }
        })
        if (currentGeneration == generation) {
            socket = newSocket
        } else {
            newSocket.close(1000, null)
        }
    }

    private fun scheduleReconnect() {
        if (!active) return
        main.removeCallbacks(reconnect)
        val base = min(MAX_BACKOFF_MS, 500L * (1L shl min(retry, 5)))
        val jitter = (retry * 173L) % 400L
        retry += 1
        main.postDelayed(reconnect, base + jitter)
    }

    private fun cancelPending() {
        main.removeCallbacks(reconnect)
        main.removeCallbacks(heartbeat)
    }

    private fun closeSocket() {
        generation += 1
        val current = socket
        socket = null
        runCatching { current?.close(1000, null) }
    }

    private companion object {
        const val HEARTBEAT_MS = 2_000L
        const val MAX_BACKOFF_MS = 15_000L
    }
}
