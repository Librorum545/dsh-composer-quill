// --- config.js — concatenated into client.js by dev/tools/build-client.mjs ---
    const CONFIG_KEY = 'dsh.composer-quill.config'
    const LEGACY_KEY = 'dsh.composer-quill.enabled'
    const DEFAULT_CONFIG = Object.freeze({
      nextEnabled: true,     // prediction for an empty composer
      composeEnabled: true,  // completion while typing
      mode: 'auto',        // 'auto' | 'manual'
      language: 'auto',  // 'auto' (follow the system) | 'zh' | 'en'
      debounceMs: COMPOSE_DEBOUNCE_MS,
      timeoutMs: 20000,
      modelRoute: null,   // { provider, model } or null: follow the session
      reasoning: 'off',   // 'off' | 'low' | 'high' | 'max'
      // Whole-draft rewrites pause after this many ignored suggestions in a row.
      // 0 (off) | 1 (measured default) | 2.
      ignoreLimit: 1,
      // Opt-in capture (#14): write the suggestion tail and a hash of the draft to the
      // local log. Off by default; the draft itself is never written.
      capture: false,
      // Accept, dismiss and manual chords. Defaults are the documented contract;
      // a custom value is accepted but warned about (see dock.js).
      keys: DEFAULT_KEYS,
    })

    /** Coerce anything we find in storage into a usable configuration. */
    function normalizeConfig(raw) {
      const clamp = (value, min, max, fallback) => {
        const number = Number(value)
        if (!Number.isFinite(number)) return fallback
        return Math.min(max, Math.max(min, Math.round(number)))
      }
      const source = raw !== null && typeof raw === 'object' ? raw : {}
      // Migration: older builds stored a single flag. It meant "both were on".
      const legacyOn = source.enabled !== false
      return {
        nextEnabled: source.nextEnabled !== undefined ? source.nextEnabled !== false : legacyOn,
        composeEnabled: source.composeEnabled !== undefined ? source.composeEnabled !== false : legacyOn,
        mode: source.mode === 'manual' ? 'manual' : 'auto',
      language: source.language === 'zh' || source.language === 'en' ? source.language : 'auto',
        debounceMs: clamp(source.debounceMs, 80, 2000, DEFAULT_CONFIG.debounceMs),
        timeoutMs: clamp(source.timeoutMs, 3000, 60000, DEFAULT_CONFIG.timeoutMs),
        modelRoute: normalizeModelRoute(source.modelRoute),
        reasoning: normalizeReasoning(source.reasoning),
        ignoreLimit: normalizeIgnoreLimit(source),
        capture: source.capture === true,
        keys: normalizeKeys(source.keys),
      }
    }

    /**
     * Off, one ignore or two. Older builds stored a boolean `suppressRewrites`;
     * `false` migrates to off and everything else to the measured default of one.
     */
    function normalizeIgnoreLimit(source) {
      const raw = source?.ignoreLimit
      if (raw !== undefined && raw !== null && raw !== '') {
        const value = Number(raw)
        if (Number.isFinite(value)) return value <= 0 ? 0 : value >= 2 ? 2 : 1
      }
      return source?.suppressRewrites === false ? 0 : 1
    }

    /**
     * Three chords, each falling back to its default on its own. A hand-edited or
     * half-written record must not take the whole keyboard configuration down.
     */
    function normalizeKeys(raw) {
      const source = raw !== null && typeof raw === 'object' ? raw : {}
      const pick = (field) => {
        const chord = normalizeHotkey(source[field])
        // A chord that would swallow ordinary typing is not a preference: fall back.
        return chord !== null && isSafeHotkey(chord) ? chord : DEFAULT_KEYS[field]
      }
      return { accept: pick('accept'), dismiss: pick('dismiss'), manual: pick('manual') }
    }

    /**
     * A stored model route, or null to follow the session. Anything malformed is
     * dropped rather than repaired: a bad value must not break completion.
     */
    function normalizeModelRoute(value) {
      if (value === null || typeof value !== 'object') return null
      const provider = typeof value.provider === 'string' ? value.provider.trim() : ''
      const model = typeof value.model === 'string' ? value.model.trim() : ''
      return provider !== '' && model !== '' ? { provider, model } : null
    }

    /** A thinking intensity this plugin can ask for; anything else means off. */
    function normalizeReasoning(value) {
      const effort = typeof value === 'string' ? value.trim().toLowerCase() : ''
      return ['off', 'low', 'high', 'max'].includes(effort) ? effort : 'off'
    }

    /** The configuration in force right now (storage is the source of truth). */
    function currentConfig() {
      try {
        return readConfig()
      } catch {
        return { ...DEFAULT_CONFIG }
      }
    }

    function readConfig() {
      try {
        const stored = window.localStorage.getItem(CONFIG_KEY)
        if (stored !== null && stored !== '') return normalizeConfig(JSON.parse(stored))
        const legacy = window.localStorage.getItem(LEGACY_KEY)
        if (legacy === '0') return { ...DEFAULT_CONFIG, nextEnabled: false, composeEnabled: false }
      } catch {
        // Corrupt or unavailable storage: defaults.
      }
      return { ...DEFAULT_CONFIG }
    }

    /**
     * Suggestions survive a reload: the last answer for a Session is kept in
     * localStorage, so entering the Session shows it immediately instead of
     * re-asking the model for something it already produced.
     */
    const SUGGEST_KEY = 'dsh.composer-quill.suggestions'
    // The key carries the Session and the turn counter, so "unchanged" is decidable
    // without a clock. Expiry only guards storage; the 40-entry cap bounds it.
    const SUGGEST_TTL_MS = 24 * 60 * 60_000
    // A rolling list of the most recent results: three kinds per draft (a tail, a
    // rewrite, a next message) across a handful of drafts.
    const SUGGEST_MAX = 60
    /** Records are only meaningful while the same build is writing and reading them. */
    const BUILD_TAG = typeof BUILD === 'string' ? BUILD : ''

    // Parsing this map on every keystroke was measurable; comparing the raw
    // string keeps the parse rare while still noticing another tab's writes.
    let suggestionRaw = null
    let suggestionMemo = {}

    function readSuggestions() {
      try {
        const raw = window.localStorage.getItem(SUGGEST_KEY)
        if (raw === suggestionRaw) return suggestionMemo
        suggestionRaw = raw
        if (raw === null || raw === '') {
          suggestionMemo = {}
          return suggestionMemo
        }
        const parsed = JSON.parse(raw)
        suggestionMemo = parsed !== null && typeof parsed === 'object' ? parsed : {}
        return suggestionMemo
      } catch {
        suggestionRaw = null
        suggestionMemo = {}
        return suggestionMemo
      }
    }

    function writeSuggestions(map) {
      try {
        const raw = JSON.stringify(map)
        window.localStorage.setItem(SUGGEST_KEY, raw)
        suggestionRaw = raw
        suggestionMemo = map
      } catch {
        // Storage full or unavailable: suggestions just become ephemeral.
      }
    }

    /**
     * A suggestion is only reusable while the conversation it was computed from is
     * unchanged: a message count plus the last sequence number is enough.
     */
    function transcriptVersion(events) {
      if (!Array.isArray(events) || events.length === 0) return '0'
      const last = events[events.length - 1]
      const seq = Number(last?.seq ?? events.length)
      return `${events.length}:${Number.isFinite(seq) ? seq : ''}`
    }

    /**
     * A stored suggestion belongs to one conversation state: the turn it was
     * computed in. Bumping the epoch on every finished turn means nothing survives
     * a turn, so an answer about an older topic can never come back.
     */
    /**
     * Everything outside the conversation that changes what a suggestion means.
     * The Host already keys its own cache on the route, the language and the
     * thinking effort; the browser-side store did not, so after switching model a
     * 24-hour-old answer kept being replayed as if the new model had said it.
     */
    function configScope() {
      /** @type {Record<string, any>} */
      let config = DEFAULT_CONFIG
      try {
        config = currentConfig()
      } catch {
        // Storage unavailable: a stored suggestion is not worth failing a render for.
      }
      const route = config.modelRoute
      const model = route === null || route === undefined ? 'follow' : `${route.provider}/${route.model}`
      return `${model}|${config.language}|${config.reasoning}`
    }

    /**
     * A 32-bit FNV-1a hash, plus the length: the draft ends up inside a
     * localStorage *key*, and a key is the wrong place for the user's text — any
     * other script on the page can read it, and it outlives the draft itself.
     */
    function draftHash(draft) {
      const value = String(draft ?? '')
      let hash = 0x811c9dc5
      for (let index = 0; index < value.length; index += 1) {
        hash ^= value.charCodeAt(index)
        hash = Math.imul(hash, 0x01000193) >>> 0
      }
      return `${value.length.toString(36)}.${hash.toString(36)}`
    }

    /**
     * The id a suggestion restored from the local cache carries. It never reached
     * the Host, so the Host never gave it one; a local id keeps a later accept or
     * dismissal pairable while staying outside the Host's `<draftHash>-<seq>`
     * namespace (which always starts with a digit).
     */
    function restoredSuggestionId(draft, seq) {
      return `restored-${draftHash(draft)}-${seq}`
    }

    function suggestionKey(sessionId, kind, draft, epoch = 0) {
      return `${sessionId ?? ''}|${kind}|#${draftHash(draft)}|${epoch}|${configScope()}`
    }

    function saveSuggestion(sessionId, kind, draft, items, version = '', mode = '') {
      if (sessionId === null || !Array.isArray(items) || items.length === 0) return
      const map = readSuggestions()
      delete map[suggestionKey(sessionId, `none-${kind}`, draft, syncEpoch(sessionId))]
      map[suggestionKey(sessionId, kind, draft, syncEpoch(sessionId))] = {
        items,
        at: Date.now(),
        version: String(version ?? ''),
        // 'append' for a tail, 'full' for a rewrite or a next message: the display
        // derives it anyway, but storing it keeps the record self-describing.
        mode: mode === 'append' || mode === 'full' ? mode : '',
        build: BUILD_TAG,
        scope: configScope(),
      }
      const keys = Object.keys(map)
      if (keys.length > SUGGEST_MAX) {
        keys
          .sort((left, right) => (map[left]?.at ?? 0) - (map[right]?.at ?? 0))
          .slice(0, keys.length - SUGGEST_MAX)
          .forEach((stale) => { delete map[stale] })
      }
      writeSuggestions(map)
    }

    /**
     * "Nothing to suggest" is an answer, and it outranks anything stored earlier:
     * the record is kept under the current turn so the next turn can still be
     * asked afresh, and a real answer clears it again (see saveSuggestion).
     */
    function markNoSuggestion(sessionId, kind, draft) {
      if (sessionId === null) return
      const map = readSuggestions()
      map[suggestionKey(sessionId, `none-${kind}`, draft, syncEpoch(sessionId))] = {
        items: [],
        at: Date.now(),
        version: '',
        mode: '',
        build: BUILD_TAG,
      }
      writeSuggestions(map)
    }

    function saidNothing(sessionId, kind, draft) {
      if (sessionId === null) return false
      const map = readSuggestions()
      const entry = map[suggestionKey(sessionId, `none-${kind}`, draft, syncEpoch(sessionId))]
      return entry !== undefined && entry.build === BUILD_TAG
    }

    function loadSuggestion(sessionId, kind, draft) {
      if (sessionId === null) return null
      const entry = readSuggestions()[suggestionKey(sessionId, kind, draft, syncEpoch(sessionId))]
      if (entry === null || typeof entry !== 'object' || !Array.isArray(entry.items)) return null
      // A suggestion written by another build was written by other rules: the
      // prompt, the trimming and the shape of a candidate all change between
      // releases, so replaying one is replaying a stranger's answer. Records
      // without a build predate this check and are treated the same way.
      if (entry.build !== BUILD_TAG) return null
      if (Date.now() - Number(entry.at ?? 0) > SUGGEST_TTL_MS) return null
      // The key already carries the Session and the turn counter, so "the
      // conversation has not advanced" is decided there. Comparing the raw message
      // count as well refused perfectly good results right after a Session switch
      // (that count is fetched asynchronously and lags), which is what made
      // switching Sessions re-sample everything.
      return entry.items.filter((item) => typeof item === 'string' && item !== '')
    }

    /** A finished turn makes every stored suggestion for that Session stale. */
    function clearSessionSuggestions(sessionId) {
      if (sessionId === null) return
      const map = readSuggestions()
      let changed = false
      for (const key of Object.keys(map)) {
        if (key.startsWith(`${sessionId}|`)) {
          delete map[key]
          changed = true
        }
      }
      if (changed) writeSuggestions(map)
    }

    function createConfigStore() {
      const store = createSnapshotStore(readConfig())
      return {
        getSnapshot: store.getSnapshot,
        subscribe: store.subscribe,
        set: (patch) => {
          const current = store.getSnapshot()
          // Keys are one object: a patch naming one chord must not reset the other two.
          const merged = patch !== null && typeof patch === 'object' && patch.keys !== undefined
            ? { ...patch, keys: { ...current.keys, ...patch.keys } }
            : patch
          const next = normalizeConfig({ ...current, ...merged })
          try {
            window.localStorage.setItem(CONFIG_KEY, JSON.stringify(next))
          } catch {
            // Best-effort.
          }
          store.set(next)
        },
      }
    }

    /** Tail of `full` the user has not typed yet, or '' when it diverged. */
    function followRemainder(full, draft) {
      if (typeof full !== 'string' || full === '') return ''
      if (typeof draft !== 'string' || draft === '') return ''
      return full.toLowerCase().startsWith(draft.toLowerCase()) ? full.slice(draft.length) : ''
    }

    /**
     * Acceptance learning. Every suggestion that reached the screen is described
     * by a few cheap features; each explicit accept (Tab / click) or reject (Esc,
     * or sending the message without accepting) updates that feature's counters.
     * The counters only reorder candidates — they never invent one.
     */
    const LEARN_KEY = 'dsh.composer-quill.learning'
    const LEARN_MAX_KEYS = 400

    function scriptOfClient(text) {
      const value = String(text ?? '')
      const cjk = value.match(/[\u3000-\u9fff]/g)?.length ?? 0
      const latin = value.match(/[A-Za-z]/g)?.length ?? 0
      if (cjk === 0 && latin === 0) return 'none'
      if (cjk > latin * 2) return 'zh'
      if (latin > cjk * 2) return 'en'
      return 'mixed'
    }

    function featuresOf(text, kind) {
      const value = String(text ?? '')
      const length = Array.from(value).length
      return {
        kind: `kind:${kind}`,
        length: `len:${length < 8 ? 'xs' : length < 24 ? 's' : length < 48 ? 'm' : 'l'}`,
        opener: `open:${/^[，。、,.!?！？;；:]/.test(value) ? 'punct' : 'word'}`,
        greeting: `greet:${/^(好的|好[，,！!]|嗯|收到|没问题|ok|okay|sure|thanks)(?:[，,。.!！?：:\s]|$)/i.test(value) ? 'yes' : 'no'}`,
        ending: `end:${/[。.!?！？]$/.test(value) ? 'period' : 'open'}`,
        script: `script:${scriptOfClient(value)}`,
      }
    }

    /**
     * The number of turns the conversation has seen. It is the decidable part of
     * "exactly the same situation": a stored result may only be reused while this
     * number is unchanged, so it is persisted per Session and only ever grows.
     */
    const EPOCH_KEY = 'dsh.composer-quill.epoch'
    /** How many Sessions keep a turn counter before the smallest ones are dropped. */
    const EPOCH_MAX = 40
    const turnEpoch = { sessionId: null, current: 0 }

    function readEpochMap() {
      try {
        const raw = window.localStorage.getItem(EPOCH_KEY)
        const parsed = raw === null || raw === '' ? {} : JSON.parse(raw)
        return parsed !== null && typeof parsed === 'object' ? parsed : {}
      } catch {
        return {}
      }
    }

    function epochOf(sessionId) {
      if (sessionId === null || sessionId === undefined) return 0
      const value = Number(readEpochMap()[sessionId] ?? 0)
      return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0
    }

    function bumpEpoch(sessionId) {
      if (sessionId === null || sessionId === undefined) return 0
      const map = readEpochMap()
      const next = epochOf(sessionId) + 1
      map[sessionId] = next
      // The map only ever grew: every Session the user ever opened kept a counter
      // forever. Drop the smallest counters once it is larger than we need — a
      // Session that comes back starts at zero, which costs one cache miss.
      const sessions = Object.keys(map)
      if (sessions.length > EPOCH_MAX) {
        sessions
          .sort((left, right) => (Number(map[left]) || 0) - (Number(map[right]) || 0))
          .slice(0, sessions.length - EPOCH_MAX)
          .forEach((stale) => { delete map[stale] })
      }
      try {
        window.localStorage.setItem(EPOCH_KEY, JSON.stringify(map))
      } catch {
        // Storage unavailable: the in-memory value still invalidates this session.
      }
      turnEpoch.sessionId = sessionId
      turnEpoch.current = next
      return next
    }

    /** Adopt the stored counter when the Session changes. */
    function syncEpoch(sessionId) {
      if (turnEpoch.sessionId === sessionId) return turnEpoch.current
      turnEpoch.sessionId = sessionId
      turnEpoch.current = epochOf(sessionId)
      return turnEpoch.current
    }

    /** @type {{ raw: string | null, data: Record<string, any> }} */
    let learnMemo = { raw: null, data: {} }

    function readLearning() {
      try {
        const raw = window.localStorage.getItem(LEARN_KEY)
        if (raw === learnMemo.raw) return learnMemo.data
        learnMemo = { raw, data: raw === null || raw === '' ? {} : JSON.parse(raw) }
        return learnMemo.data
      } catch {
        learnMemo = { raw: null, data: {} }
        return learnMemo.data
      }
    }

    function writeLearning(data) {
      const keys = Object.keys(data)
      for (const key of keys.slice(0, Math.max(0, keys.length - LEARN_MAX_KEYS))) delete data[key]
      try {
        const raw = JSON.stringify(data)
        window.localStorage.setItem(LEARN_KEY, raw)
        learnMemo = { raw, data }
      } catch {
        // Storage full: learning degrades to in-memory for this session.
        learnMemo = { raw: null, data }
      }
    }

    /** Laplace-smoothed acceptance rate for one feature value. */
    function rateOf(entry) {
      const shown = Number(entry?.shown ?? 0)
      const accepted = Number(entry?.accepted ?? 0)
      return (accepted + 1) / (shown + 2)
    }

    function recordOutcome(features, accepted) {
      const data = readLearning()
      for (const value of Object.values(features ?? {})) {
        const entry = data[value] ?? { shown: 0, accepted: 0 }
        entry.shown += 1
        if (accepted) entry.accepted += 1
        data[value] = entry
      }
      writeLearning(data)
    }

    /** Reorder candidates by learned preference; stable for equal scores. */
    function rankByLearning(items, kind) {
      if (!Array.isArray(items) || items.length < 2) return items
      const data = readLearning()
      const scored = items.map((text, index) => {
        const features = featuresOf(text, kind)
        let score = 0
        for (const value of Object.values(features)) score += rateOf(data[value]) - 0.5
        return { text, index, score }
      })
      scored.sort((left, right) => (right.score - left.score) || (left.index - right.index))
      return scored.map((entry) => entry.text)
    }

    /** One line for the settings card: how much has been learned. */
    function learningSummary() {
      const data = readLearning()
      let shown = 0
      let accepted = 0
      for (const [key, entry] of Object.entries(data)) {
        if (!key.startsWith('kind:')) continue
        shown += Number(entry?.shown ?? 0)
        accepted += Number(entry?.accepted ?? 0)
      }
      return { shown, accepted, rate: shown === 0 ? null : accepted / shown }
    }

    /**
     * A proposal that already sits in the editor is stale. Right after Tab the
     * tracked draft lags a frame, so the dock used to show the just-inserted text
     * again as if it were a suggestion.
     */
