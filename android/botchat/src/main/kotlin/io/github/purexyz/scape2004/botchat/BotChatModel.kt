// The bots' chat model, native side (docs/ARCHITECTURE.md §7.1): the page hands over a reply the engine wants written
// (`{type:'lm', id, mode, local, online, maxChars, timeoutMs}`), and this answers it through `LostCityHost.bots.lmReply`
// with a line or with null and why. The engine decides everything else (whether a bot replies, when, and its fallback: the
// rules' line); a line here is only words. The Kotlin port of the iOS app's ios/LostCity/BotChatModel.swift:
// the same constants, the same order of checks, the same reply shapes, the same log lines.
//
// - The mode is the player's (Settings › Bot chat), sent with each request: `online` uses Claude when a key is saved and
//   falls back to the on-device model, then to nothing; `local` uses the on-device model, else nothing. A request that says
//   `fallback: false` (the page's Test button) gets Claude's answer or its error, never the on-device model's.
// - `think` (Settings › Bot chat › Think first; absent: false): the on-device model writes its short note before the reply,
//   when it is a model that offers the choice ([ThinkSupport]); also on Claude's fallback to it. Claude online ignores it.
// - At most 3 requests at a time; more are answered 'busy' at once. Each has the page's `timeoutMs` (9 s) in all. (Bots
//   ideas, round 4 fixes) A line of the bots' own talk is not counted toward the replies' 3 (`ambientInFlight`).
// - (bots ideas, round 4: I model) `ambient: true` (Settings › Bot chat › Bots' own talk: a line of the bots' talk near the
//   player, the engine's port/BotModelAmbient): always the on-device model, never the note, and refused at once ('hot' at
//   thermal FAIR or above, where a reply's gate is SERIOUS; 'unavailable' while the model rests for memory; 'busy' while a
//   reply to the player waits or runs on the model). It may load the model. The model's queue serves the replies first
//   ([LocalModel.generate]'s `ambient`); (round 4 fixes) one running when a reply comes is stopped and answered 'busy'.
// - Memory: after a memory warning (onTrimMemory), the system low on memory, or a load refused for memory, the on-device
//   model rests ([MEMORY_REST_MS], 10 min, then until the system is not low on memory): requests get 'unavailable' at
//   once and the status says `local.rest: 'memory'`, so the page tells the engine there is no on-device model meanwhile,
//   and the player in the chat.
// - The status (`LostCityHost.bots.lmStatus`, and `window.LostCityNative.lm` at document start): the on-device model (in
//   this build at all, its name and size, whether it is loaded, whether it writes the note: `think` 'never', 'always' or
//   'option', how long its last load took: `lastLoadMs`, [ModelLoadRecord]) and the Claude key (set, its last four
//   characters, refused by the API, the last problem).
//
// Main thread only, as the Swift class is @MainActor: every method, and every completion (LocalModel and OnlineModel post
// theirs to the main thread). Messages and replies are plain maps in the Swift shapes (JsonBridge converts at the edge).
package io.github.purexyz.scape2004.botchat

import kotlin.math.max
import kotlin.math.min

class BotChatModel(
    val local: LocalModel,
    val online: OnlineModel,
    private val keyStore: ModelKeyStore,
    private val log: LogSink,
) {
    companion object {
        const val MAX_IN_FLIGHT = 3
        const val DEFAULT_TIMEOUT_MS = 9000

        /**
         * After the phone ran short of memory the on-device model is freed and rests this long, and after that until the
         * system is not low on memory (the engine says the bots' own lines meanwhile; the page tells the player in the
         * chat). Measured on an iPhone 13 mini with 1000 bots (2026-10-27): the model loaded again 12 s after a memory
         * warning, the next warning came 26 s later, and iOS ended the game's WebContent process 0.2 s after it.
         */
        const val MEMORY_REST_MS = 10 * 60 * 1000L

        /** Past the rest's time, while the system is still low on memory: looked at again this often. */
        const val REST_RECHECK_MS = 60 * 1000L

        fun pressureName(level: Int): String = if (level >= 4) "critical" else if (level >= 2) "warning" else "normal"
    }

    /**
     * [Android] A phone with little memory (android/llm DeviceStats.lowRamDevice: 4 GB or less): the status says
     * `local.lowRam`, and the page's Bot chat then starts on Rules instead of On-device (web/host/host.js's default; a
     * choice the player made stays). iOS has no such flag.
     */
    var lowRamDevice: Boolean = false

    /** The Claude key, when a request needs it (the key store; a test's stand-in). */
    var readKey: () -> String? = { keyStore.read() }

    /** The on-device model's last load time, kept across launches (the status's `lastLoadMs`; the app's, or in memory). */
    var loadRecord: ModelLoadRecord = MemoryLoadRecord()

    /** A reply for the page (`LostCityHost.bots.lmReply`). */
    var onReply: ((Map<String, Any?>) -> Unit)? = null

    /** The status changed (`LostCityHost.bots.lmStatus`). */
    var onStatus: ((Map<String, Any?>) -> Unit)? = null

    /**
     * How hot the phone is. Hot (iOS's serious or critical; Android's SEVERE and up: android/llm ThermalGate.kt): the
     * on-device model does not run until it cools down (the engine says the bots' own lines meanwhile); Claude online is not
     * affected. Measured on an iPhone 13 mini: a reply every 5 s for 14 minutes, on USB power with 500 bots, reaches serious.
     */
    var thermal: ThermalProvider = ThermalProvider.NOMINAL

    private val tooHot: Boolean get() = thermal.level() >= ThermalLevel.SERIOUS

    // (bots ideas, round 4: I model)
    /** The phone is warm for the bots' own talk (thermal FAIR or above): the heat's headroom stays the player's replies'. */
    private val warmForAmbient: Boolean get() = thermal.level() >= ThermalLevel.FAIR

    /** Why a line of the bots' own talk is not written now (the page's error, and the log's words), or null. */
    private fun ambientRefusal(): Pair<String, String>? = when {
        warmForAmbient -> "hot" to thermal.describe()
        restingUntilMs != null -> "unavailable" to "the model rests for memory"
        local.queuedReplies > 0 -> "busy" to "a reply to the player is on the model"
        else -> null
    }

    /** The clock of the rest, monotonic ms (a test's stand-in). */
    var nowMs: () -> Long = { System.nanoTime() / 1_000_000 }

    /**
     * The whole phone's memory pressure as iOS words it (1 normal, 2 warning, 4 critical), or null: unknown. [Android
     * differs] the app gives ActivityManager's lowMemory (2 when the system counts memory as low, else 1).
     */
    var phonePressure: () -> Int? = { null }

    /** The rest's timer (the app gives the main looper's). */
    var timer: MainTimer = MainTimer.NONE

    /** For a log line, the system's memory ("; phone: ..."), or "" (the app gives ActivityManager's). */
    var memorySummary: () -> String = { "" }

    /** Until when (monotonic ms) the on-device model rests; null: it does not. */
    var restingUntilMs: Long? = null
        private set
    private var cancelRestEnd: (() -> Unit)? = null

    private var inFlight = 0

    /** (bots ideas, round 4 fixes) of them, lines of the bots' own talk: not counted toward the replies' [MAX_IN_FLIGHT] */
    private var ambientInFlight = 0

    /** bumped when the page goes away ([pageReset]): a reply asked by an older page is dropped */
    private var generation = 0

    /** null until Claude answered or refused the key; false after a 401. */
    private var keyValid: Boolean? = null
    private var onlineProblem: String? = null

    private class Stats {
        var requests = 0
        var local = 0
        var online = 0
        var failed = 0
        var busy = 0
        var hot = 0
        var memory = 0
        var ambient = 0
        var ambientRefused = 0
        var ambientStopped = 0
    }

    private val stats = Stats()

    init {
        local.onLoadedChange = { loaded -> loadedChanged(loaded) }
    }

    // --------------------------------------------------------------------------------------------------------- status

    val status: Map<String, Any?>
        get() {
            val localStatus = linkedMapOf<String, Any?>("available" to local.available, "loaded" to local.isLoaded, "think" to local.thinkSupport.raw)
            local.info?.let {
                localStatus["name"] = it.name
                localStatus["bytes"] = it.bytes
            }
            local.unavailableReason?.let { localStatus["reason"] = it }
            loadRecord.lastLoadMs?.let { localStatus["lastLoadMs"] = Math.round(it).toDouble() }
            if (restingUntilMs != null) localStatus["rest"] = "memory"
            if (lowRamDevice) localStatus["lowRam"] = true
            val hint = ModelKeyStore.hint(readKey())
            val onlineStatus = linkedMapOf<String, Any?>("keySet" to (hint != null), "model" to OnlineModel.MODEL)
            hint?.let { onlineStatus["hint"] = it }
            keyValid?.let { onlineStatus["valid"] = it }
            onlineProblem?.let { onlineStatus["problem"] = it }
            return linkedMapOf("local" to localStatus, "online" to onlineStatus)
        }

    private fun statusChanged() {
        onStatus?.invoke(status)
    }

    private fun loadedChanged(loaded: Boolean) {
        if (loaded) local.lastLoad?.firstOrNull()?.let { loadRecord.record(it) }
        // (what the phone had then: the memory rest's thresholds are the system's, this line shows where they stand)
        log.info("lm", "memory with the model ${if (loaded) "in" else "out"}${memorySummary()}")
        statusChanged()
    }

    // ------------------------------------------------------------------------------------- the key (Settings › Bot chat)

    /** Saves a key typed into the native secure box. False if it cannot be a key or the store refused it. */
    fun setKey(typed: String): Boolean {
        val key = ModelKeyStore.normalized(typed) ?: return false
        if (!keyStore.save(key)) return false
        keyValid = null
        onlineProblem = null
        log.info("lm", "Claude key saved (${ModelKeyStore.hint(keyStore.read()) ?: "?"})")
        statusChanged()
        return true
    }

    /** Something about the key to show on the Bot chat page ("not a key": what was typed cannot be one). */
    fun keyProblem(problem: String) {
        onlineProblem = problem
        statusChanged()
    }

    fun removeKey() {
        keyStore.remove()
        keyValid = null
        onlineProblem = null
        log.info("lm", "Claude key removed")
        statusChanged()
    }

    // ------------------------------------------------------------------------------------------------------ app events

    /**
     * The player entered the world with a model chosen (the page's `{type:'lm-warm'}`): the model loads now, in the
     * background, so that the first reply does not wait for it. The idle unload still applies.
     */
    fun warm() {
        if (!local.available || tooHot || memoryRefusal() != null) return
        local.warmUp()
    }

    /** The phone is short of memory (onTrimMemory): the reply being written stops, the model is freed at once, and it rests. */
    fun memoryWarning(why: String = "memory warning") {
        local.release(why)
        rest(why)
    }

    /**
     * Why the on-device model may not load or run now, or null: it rests, or it is not loaded and the system is low on
     * memory (which starts a rest: the page tells the player once).
     */
    private fun memoryRefusal(): String? {
        if (restingUntilMs != null) return "resting"
        val level = phonePressure()
        if (!local.isLoaded && level != null && level >= 2) {
            rest("not loaded: the phone's memory pressure is ${pressureName(level)}")
            return "pressure"
        }
        return null
    }

    private fun rest(why: String) {
        val first = restingUntilMs == null
        restingUntilMs = nowMs() + MEMORY_REST_MS
        log.info("lm", "${if (first) "the on-device model rests" else "its rest starts again"} for ${MEMORY_REST_MS / 60_000} min ($why)${memorySummary()}")
        scheduleRestEnd(MEMORY_REST_MS)
        if (first) statusChanged()
    }

    private fun scheduleRestEnd(delayMs: Long) {
        cancelRestEnd?.invoke()
        cancelRestEnd = timer.after(delayMs) { endRestIfRoom() }
    }

    /**
     * The rest's time is up: the model may load again once the system is not low on memory (looked at again every minute
     * until then). The page hears it in the status.
     */
    fun endRestIfRoom() {
        val until = restingUntilMs ?: return
        val left = until - nowMs()
        if (left > 0) {
            scheduleRestEnd(left)
            return
        }
        val level = phonePressure()
        if (level != null && level >= 2) {
            scheduleRestEnd(REST_RECHECK_MS)
            return
        }
        cancelRestEnd?.invoke()
        cancelRestEnd = null
        restingUntilMs = null
        log.info("lm", "the on-device model may load again${memorySummary()}")
        statusChanged()
    }

    /** The app is inactive for a moment: the reply being written stops; the model stays loaded. */
    fun pause() {
        local.pause()
    }

    /** The app is in the background: the model is freed too. */
    fun suspend() {
        local.suspend()
    }

    /**
     * The page went away (a reload, a new document): answers still being written were asked by the old page, whose ids the
     * new one counts again from 1, so they are dropped.
     */
    fun pageReset() {
        generation += 1
    }

    fun resume() {
        local.resume()
    }

    // -------------------------------------------------------------------------------------------------------- requests

    fun handle(message: Map<String, Any?>) {
        val id = SwiftCast.intValue(message["id"])
        if (id == null) {
            log.info("lm", "ignored a request without an id")
            return
        }
        val started = System.nanoTime()
        val gen = generation
        // (bots ideas, round 4: I model: the bots' own talk, the on-device model's alone and never with the note)
        val ambient = SwiftCast.bool(message["ambient"]) ?: false
        val mode = if (ambient) "local" else message["mode"] as? String ?: "local"
        val localPrompt = SwiftCast.map(message["local"]) ?: emptyMap()
        val onlinePrompt = SwiftCast.map(message["online"]) ?: emptyMap()
        val fallback = SwiftCast.bool(message["fallback"]) ?: true
        val think = !ambient && (SwiftCast.bool(message["think"]) ?: false)  // (the on-device model's note: Settings › Bot chat › Think first)
        val timeoutMs = min(30_000, max(1000, SwiftCast.intValue(message["timeoutMs"]) ?: DEFAULT_TIMEOUT_MS))
        val deadline = started + timeoutMs * 1_000_000L
        stats.requests += 1

        fun reply(text: String?, source: String?, error: String?, extra: Map<String, Any?> = emptyMap()) {
            if (gen != generation) {
                log.info("lm", "#$id answered after the page reloaded: dropped")
                return
            }
            val out = linkedMapOf<String, Any?>("id" to id, "text" to text, "source" to source, "ms" to round1(msSince(started)))
            if (error != null) out["error"] = error
            for ((key, value) in extra) {
                if (!out.containsKey(key)) out[key] = value  // (merged without overriding, as Swift's { a, _ in a })
            }
            onReply?.invoke(out)
        }

        if (mode != "local" && mode != "online") {
            reply(null, null, "unavailable")  // ('rules': the page answers those itself)
            return
        }
        // (bots ideas, round 4 fixes: a reply's cap counts the replies; a line of the bots' own talk, all, as before)
        if ((if (ambient) inFlight else inFlight - ambientInFlight) >= MAX_IN_FLIGHT) {
            stats.busy += 1
            reply(null, null, "busy")
            return
        }
        // (bots ideas, round 4: I model) the bots' own talk: refused when warm, while resting, behind a reply
        if (ambient) {
            stats.ambient += 1
            val refusal = ambientRefusal()
            if (refusal != null) {
                stats.ambientRefused += 1
                log.info("lm", "#$id ambient refused (${refusal.second}): ${refusal.first}")
                reply(null, null, refusal.first)
                return
            }
        }
        inFlight += 1
        if (ambient) ambientInFlight += 1

        /** the request answered (or given up): out of the counts (bots ideas, round 4 fixes: the bots' own talk's too) */
        fun finished() {
            inFlight -= 1
            if (ambient) ambientInFlight -= 1
        }

        val runLocal: (String?) -> Unit = runLocal@{ onlineError ->
            if (!(fallback || mode == "local") || !local.available) {
                finished()
                stats.failed += 1
                reply(null, null, onlineError ?: "unavailable")
                return@runLocal
            }
            if (tooHot) {
                finished()
                stats.hot += 1
                log.info("lm", "#$id the phone is hot (${thermal.describe()}): no on-device reply")
                reply(null, null, onlineError ?: "busy")
                return@runLocal
            }
            val refusal = memoryRefusal()
            if (refusal != null) {
                finished()
                stats.memory += 1
                log.info("lm", "#$id the phone is short of memory ($refusal): no on-device reply")
                reply(null, null, onlineError ?: "unavailable")
                return@runLocal
            }
            local.generate(localPrompt["system"] as? String ?: "", localPrompt["user"] as? String ?: "", think, deadline, ambient) { result ->
                finished()
                val output = result.getOrNull()
                if (output != null) {
                    stats.local += 1
                    val t = output.timings
                    // (the mode the model ran in: the request's think, as the model allows it)
                    val asked = if (t.think != think) " (asked ${if (think) "on" else "off"})" else ""
                    val load = t.loadMs?.let { " (load ${it.toInt()} ms)" } ?: ""
                    val note = if (t.think) ", note ${t.noteTokens} tokens in ${t.noteMs.toInt()} ms" else ""
                    log.info("lm", "#$id local${if (ambient) " (ambient)" else ""}, think ${if (t.think) "on" else "off"}$asked, in ${t.totalMs.toInt()} ms$load: " +
                        "prompt ${t.promptTokens} tokens at ${t.promptTokensPerSecond.toInt()}/s$note, ${t.generatedTokens} tokens at ${t.generateTokensPerSecond.toInt()}/s")
                    val empty = output.text.isEmpty()
                    reply(if (empty) null else output.text, if (empty) null else "local", if (empty) "failed: empty" else null,
                        mapOf("timings" to t.dictionary))
                } else if (result.exceptionOrNull() is LocalModel.Failure.Preempted) {
                    // (bots ideas, round 4 fixes: a line of the bots' own talk stopped for a reply to the player)
                    stats.ambientStopped += 1
                    log.info("lm", "#$id local (ambient): stopped for a reply to the player: busy")
                    reply(null, null, LocalModel.Failure.Preempted.description)
                } else {
                    val failure = result.exceptionOrNull() as? LocalModel.Failure ?: LocalModel.Failure.Failed(result.exceptionOrNull().toString())
                    stats.failed += 1
                    val after = onlineError?.let { " (after Claude: $it)" } ?: ""
                    log.info("lm", "#$id local${if (ambient) " (ambient)" else ""}, think ${if (local.thinkSupport.writesNote(think)) "on" else "off"}, failed: ${failure.description}$after")
                    if (failure is LocalModel.Failure.Unavailable && failure.why == "memory") rest("not loaded: too little free memory")
                    reply(null, null, failure.description)  // (the last try's reason; Claude's is in the status)
                }
            }
        }

        val key = if (mode == "online") readKey() else null
        if (key == null) {
            if (mode == "online" && !fallback) {
                finished()
                reply(null, null, "unavailable")
                return
            }
            runLocal(null)
            return
        }
        // (signed: the key's read on this thread may have run past the deadline)
        val remaining = (deadline - System.nanoTime()) / 1e9
        if (remaining <= 0.5) {
            finished()
            reply(null, null, "timeout")
            return
        }
        online.generate(key, onlinePrompt["system"] as? String ?: "", onlinePrompt["context"] as? String ?: "",
            onlinePrompt["user"] as? String ?: "", min(8.0, remaining)) { result ->
            val output = result.getOrNull()
            if (output != null) {
                finished()
                stats.online += 1
                val u = output.usage
                log.info("lm", "#$id Claude in ${output.ms.toInt()} ms (input ${u.input}, cache read ${u.cacheRead}, write ${u.cacheWrite}, output ${u.output} tokens)")
                if (keyValid != true || onlineProblem != null) {
                    keyValid = true
                    onlineProblem = null
                    statusChanged()
                }
                reply(output.text, "online", null, mapOf("usage" to u.dictionary))
            } else {
                val failure = result.exceptionOrNull() as? OnlineModel.Failure ?: OnlineModel.Failure.Network(result.exceptionOrNull().toString())
                val answers = if (fallback && local.available) "; the on-device model answers" else ""
                log.info("lm", "#$id Claude failed: ${failure.description}$answers")
                val valid: Boolean? = if (failure is OnlineModel.Failure.KeyRefused) false else keyValid
                if (valid != keyValid || onlineProblem != failure.problem) {
                    keyValid = valid
                    onlineProblem = failure.problem
                    statusChanged()
                }
                if (fallback) {
                    runLocal(failure.reason)
                } else {
                    finished()
                    stats.failed += 1
                    reply(null, null, failure.reason)
                }
            }
        }
    }

    /** For the bench's log. */
    val counters: Map<String, Any?>
        get() = linkedMapOf(
            "requests" to stats.requests, "local" to stats.local, "online" to stats.online, "failed" to stats.failed,
            "busy" to stats.busy, "hot" to stats.hot, "memory" to stats.memory, "ambient" to stats.ambient, "ambientRefused" to stats.ambientRefused,
            "ambientStopped" to stats.ambientStopped, "inFlight" to inFlight,
        )
}

/**
 * The on-device model's last load time on this phone (the status's `local.lastLoadMs`), kept across launches with the
 * versions of the app and of Android it was measured under (android/llm AndroidLoadRecord): after an install, an app
 * update or a system update there is none until the next load. The page loads the model on entering the world only
 * until a load has been quick; after that, when the player starts to chat (host.js lm.warm). The iOS app's
 * ModelLoadRecord, whose first load after an install is the slow one (Metal prepares the shaders, about 15 s); here
 * the CPU's loads all take about as long (1.2-1.8 s on the emulator), so the first is quick already.
 */
interface ModelLoadRecord {
    /** The last load's time (ms), when it was measured under these versions; null: none. */
    val lastLoadMs: Double?

    fun record(ms: Double)
}

/** A record in memory, for one launch (the unit tests and the Mac harness). */
class MemoryLoadRecord(lastLoadMs: Double? = null) : ModelLoadRecord {
    @Volatile
    override var lastLoadMs: Double? = lastLoadMs
        private set

    override fun record(ms: Double) {
        lastLoadMs = ms
    }
}
