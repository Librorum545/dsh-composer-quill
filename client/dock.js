// --- dock.js — concatenated into client.js by dev/tools/build-client.mjs ---
    function GhostDock(props) {
      const { session, input, inputActions, t, attachments } = props
      const ghost = props.ghost ?? idleGhost()
      const config = props.config ?? defaultConfig()
      const settings = React.useSyncExternalStore(config.subscribe, config.getSnapshot)
      const nextEnabled = settings.nextEnabled === true
      const composeEnabled = settings.composeEnabled === true
      const enabled = nextEnabled || composeEnabled
      const state = React.useSyncExternalStore(ghost.subscribe, ghost.getSnapshot)

      const sessionId = typeof session?.sessionId === 'string'
        ? session.sessionId
        : (typeof session?.id === 'string' ? session.id : null)
      const running = session?.running === true
      // The composer can hold invisible characters (Lexical inserts zero-width
      // spaces around widgets): they must not make an empty composer look
      // non-empty, or the next-message prediction is suppressed forever.
      const draft = (typeof input?.draft === 'string' ? input.draft : '').replace(/\u200b/g, '')
      const draftEmpty = draft.trim() === ''

      /**
       * Reuse a suggestion produced earlier (before a reload) instead of asking
       * the model the same question again.
       */
      const hydratedFor = React.useRef('')
      // A suggestion restored from storage never reached the host, so it has no id of
      // its own. Mint a local one so a later accept or dismissal can still be paired:
      // the `restored-` prefix keeps it out of the host's `<hash>-<seq>` namespace.
      const restoredSeq = React.useRef(0)
      const hydrateStored = (kind, forDraft) => {
        if (!enabled || sessionId === null) return false
        // A saved suggestion was written without the composer's attachments: with
        // something attached it would answer an older question.
        if (kind === 'next' && (latest.current.attachmentKey ?? '') !== '') return false
        // The Host has the last word: once it says this Session has nothing to
        // open with, storage must not hand an older line back.
        if (kind === 'next' && forDraft === '' && saidNothing(sessionId, kind, forDraft)) return false
        const marker = `${kind}|${forDraft}`
        if (hydratedFor.current === marker) return false
        const items = loadSuggestion(sessionId, kind, forDraft)
        if (items === null || items.length === 0) return false
        const shown = ghost.hydrate(ghost.newRequest(sessionId, forDraft, ''), kind, items)
        // Only a suggestion that reached the screen may claim the marker: a
        // rejected hydrate (live result, in-flight request) must stay retryable.
        if (shown) {
          restoredSeq.current += 1
          ghost.noteSuggestionId(restoredSuggestionId(forDraft, restoredSeq.current), forDraft, items[0] ?? '')
          hydratedFor.current = marker
            // The store answered this exact question: a request for it would be pure
            // waste, so the request path consults this before spending a call.
            // The key carries the Session and the attachments: the same draft in
            // another Session, or with a picture added, is a different question.
            servedFromStore.current = {
              key: `${sessionId}|${kind}|${forDraft}|${latest.current.attachmentKey ?? ''}`,
              at: Date.now(),
            }
          report('hydrated', { sessionId, draftLength: forDraft.length, detail: kind })
        }
        return shown
      }
      const previous = React.useRef(null)
      const timer = React.useRef(null)
      const composing = React.useRef(false)
      const beaconSent = React.useRef(false)
      const lastRequested = React.useRef(null)
      // The draft an accept produced, waiting for the undo chip to close before it is
      // asked about (issue #12). Cleared as soon as the composer holds something else.
      const pendingRecompute = React.useRef(null)
      const retriedFor = React.useRef(null)
      const { booking: dockBooking, send: sendDock } = useDockBooking()
      const latest = React.useRef({})
      // Described once per render, from the composer's own attachment list: the
      // request path must not read a store that may have moved on since.
      const attached = typeof attachments?.describe === 'function' ? attachments.describe(input) : []
      // Attachments are part of the question, not decoration: swapping a picture
      // must reach the same request path a keystroke does.
      const attachmentTotal = typeof attachments?.total === 'function' ? attachments.total() : attached.length
      const attachmentKey = typeof attachments?.key === 'function' ? attachments.key(attached, attachmentTotal) : ''
      latest.current = { sessionId, running, enabled, nextEnabled, composeEnabled, draft, draftEmpty, attachments: attached, attachmentTotal, attachmentKey, capture: settings.capture === true, debounceMs: settings.debounceMs, timeoutMs: settings.timeoutMs, manual: settings.mode === 'manual' }
      const layer = React.useRef(null)
      if (layer.current === null) layer.current = createGhostLayer(sessionId ?? '')
      /**
     * The text of a composer element. `textarea`/`input` carry `.value`; the
     * contenteditable the Host uses carries text nodes instead.
     */
    function composerText(node) {
      const field = /** @type {any} */ (node)
      return typeof field.value === 'string' ? field.value : String(field.textContent ?? '')
    }

    const ghostLayer = layer.current
      const { history, historyRef, bumpHistoryEpoch } = useComposerHistory(sessionId)
      // The ignore limit is a preference; the streak is the store's own count.
      const ignoreLimit = settings.ignoreLimit ?? 1
      React.useEffect(() => {
        ghost.setIgnoreLimit?.(ignoreLimit)
      }, [ghost, ignoreLimit])

      useMountBeacon({ beaconSent, sessionId, session, report, running, draft, props, inputActions, input })

      const stopTimer = React.useCallback(() => {
        if (timer.current !== null) {
          clearTimeout(timer.current)
          timer.current = null
        }
      }, [])

      /**
       * "Followed" is the third outcome: the suggestion was on screen, nobody pressed
       * Tab, and the user typed the rest of it themselves. It is decided locally and
       * reported once — the text itself never leaves the browser.
       */
      React.useEffect(() => {
        if (latest.current.capture !== true || typeof report !== 'function') return
        const shown = learnedShown.current
        if (shown !== null && shown.consumed === true) return
        if (ghost.followed?.(draft) !== true) return
        report('followed', { sessionId: latest.current.sessionId ?? sessionId, id: ghost.suggestionId() })
      }, [draft])

      /**
       * Stop the suggestion on screen and throw away whatever is in flight.
       * `anySession` is for a Session switch: the request was made for the Session this
       * dock used to be, and its frames must not land on the new one.
       */
      const dismissAll = React.useCallback((options) => {
        const shown = learnedShown.current
        if (shown !== null && shown.consumed !== true) {
          shown.consumed = true
          // `silent` is for a dismissal we took while the user was looking somewhere
          // else (the dismiss chord works from any focus): their intent was not about
          // this suggestion, so it must not become a "not accepted" in the learning
          // counters. It still counts as consumed — a later dismissal must not score it.
          if (options?.silent !== true) {
            recordOutcome(shown.features, false)
            ghost.noteIgnored()
            if (latest.current.capture === true && typeof report === 'function') {
              report('ignored', { sessionId: latest.current.sessionId ?? sessionId, id: ghost.suggestionId(), reason: options?.reason ?? 'dismissed' })
            }
          }
        }
        stopTimer()
        ghost.cancel(options?.anySession === true ? undefined : (sessionId ?? undefined))
        ghost.clear(sessionId ?? undefined)
        ghostLayer.clear()
        // Only this Session's residue: sweeping the document used to clear a suggestion
        // another pane was still looking at.
        if (typeof ghostLayer.sweepOwn === 'function') ghostLayer.sweepOwn(sessionId ?? undefined)
      }, [stopTimer, ghost, ghostLayer, sessionId])

      /**
       * A Session that the Host has not loaded yet answers 409 ("not live"). That
       * is the normal state right after opening DSH or an old conversation, not a
       * failure: back off quietly and let the safety net retry, instead of firing
       * a request on every keystroke.
       */
      // Shared with the hook: it reads and writes these, the component resets them
      // on a Session switch, so exactly one copy exists.
      const notLive = React.useRef({ until: 0, attempts: 0, timer: null })
      const lastCall = React.useRef({ key: '', at: 0 })
      const servedFromStore = React.useRef({ key: '', at: 0 })
      const learnedShown = React.useRef(null)
      const dockRefs = { timer, lastRequested, retriedFor, composing, notLive, servedFromStore, lastCall, historyRef }
      const { request } = useGhostRequests({
        ghost, ghostLayer, latest, state, draft, enabled, composeEnabled, running, sessionId,
        dockBooking, sendDock, report, stopTimer, domDraft, refs: dockRefs,
      })

      // Turn boundary and Session switch drive the next-message prediction.
      useSessionBoundary({
        sessionId, running, nextEnabled, draftEmpty, settings, request, dismissAll, latest,
        ghost, ghostLayer, sendDock, hydrateStored, bumpHistoryEpoch, stopTimer,
        refs: { previous, composing, hydratedFor, lastRequested, lastCall, retriedFor, notLive, learnedShown },
      })

      // Typing drives the compose request (debounced on the settled draft).
      useTypingRequest({
        draft, enabled, sessionId, running, settings, state, dockBooking, sendDock, attachmentKey, latest,
        ghost, hydrateStored, report, request, composing, composeEnabled, refs: { lastRequested },
      })

      /**
       * Safety net: read the draft straight from the composer DOM on a slow
       * interval. The dock can be remounted or skip a prop update while the host
       * streams a turn, and a suggestion feature must not depend on that.
       */

      /**
       * One retry per draft after a failed request. A dropped model call should
       * not leave the composer waiting forever on a chip that never resolves.
       */

      const items = state.sessionId === sessionId ? state.items : []
      // Learning only reorders: the candidate set itself still comes from the Host.
      const ordered = state.kind === 'next' ? rankByLearning(items, 'next') : items
      const current = ordered[state.index] ?? ''
      const composed = state.kind === 'compose' ? current : ''
      // The Host trims trailing whitespace when it joins a tail, so a draft that
      // ends with a newline (caret on an empty line) must be compared trimmed —
      // otherwise the tail looks like a full rewrite and no inline ghost paints.
      const draftBase = draft.replace(/\s+$/, '')
      // A proposal that is already sitting in the editor is stale: this happens
      // right after Tab inserted it, while the tracked draft still lags a frame.
      const liveText = (() => {
        try {
          // This dock's composer, not the focused one: reading the focused field
          // made a suggestion built from another pane's draft look publishable here.
          const node = composerForDock(sessionId)
          if (node === null || node === undefined) return draftBase
          return composerText(node)
        } catch {
          return draftBase
        }
      })()
      // The ghost trims at paint time, the row can only trim at render time, and the
      // draft this render was handed can still be a keystroke behind the editor. A
      // keystroke therefore has to re-render the row itself, or the two disagree for
      // as long as the prop takes to arrive.
      const seenEditor = React.useRef(liveText)
      const [, bumpEditorText] = React.useReducer((n) => n + 1, 0)
      React.useEffect(() => {
        seenEditor.current = liveText
      }, [liveText])
      React.useEffect(() => {
        // Only this dock's composer: another pane's keystrokes must not repaint here.
        const node = composerForDock(sessionId)
        if (node === null || node === undefined) return undefined
        const onInput = () => {
          const now = composerText(node)
          if (now === seenEditor.current) return
          // Same task as the keystroke: repaint the ghost now, then let the row
          // re-render behind it, so the two never describe different tails.
          paintData.paintNow?.()
          bumpEditorText()
        }
        node.addEventListener('input', onInput)
        return () => node.removeEventListener('input', onInput)
      }, [])
      // Trim against what is actually in the editor, not against the draft state
      // that this render was handed. Between a keystroke and the state that
      // follows it the two disagree for a frame, and trimming against the older
      // one paints the character the user just typed a second time.
      const remainder = followRemainder(composed, liveText.replace(/\s+$/, ''))
      // The draft these candidates answer is the one that produced them — not the
      // request currently in flight. While a longer draft is being answered the
      // store keeps the older candidates, and they belong to the older draft.
      const itemsFrom = state.itemsRequest !== null && state.itemsRequest !== undefined
        ? state.itemsRequest
        : (state.request !== null && state.request !== undefined ? state.request : null)
      const forDraft = itemsFrom !== null ? itemsFrom.draft : ''
      const fresh = forDraft === draft || forDraft === draftBase
      const alreadyInEditor = proposalIsStale(current, liveText)
      // The candidates belong to the Session that asked for them: after a switch the
      // store still holds the previous one's, and an empty composer makes every other
      // condition true (issue #10).
      const nextActive = nextVisible({
        nextEnabled, running, draftEmpty, kind: state.kind, sessionId,
        storeSessionId: state.sessionId, current, alreadyInEditor, editorText: liveText,
      })
      const composeActive = composeVisible({
        composeEnabled,
        running,
        kind: state.kind,
        sessionId,
        storeSessionId: state.sessionId,
        composed,
        editorText: liveText,
        tail: remainder,
        fresh,
        draftBase,
      })
      // Model proposal first; while it is missing, the user's own history fills
      // the gap instantly (no request, no debounce).
      const historyMatch = enabled && !running && !nextActive && !composeActive
        && history.sessionId === sessionId
        && dockBooking.current.dismissed !== draft && dockBooking.current.dismissed !== draftBase
        ? /** @type {{ tail: string } | null} */ (bestHistoryMatch(history.items, draftBase))
        : null
      const historyActive = historyMatch !== null
      const visible = nextActive || composeActive || historyActive

      const proposal = nextActive
        ? current
        : composeActive
          ? (remainder !== '' ? remainder : composed)
          : historyMatch !== null ? historyMatch.tail : ''
      const proposalIsTail = nextActive ? false : composeActive ? remainder !== '' : historyActive
      const hintKey = nextActive
        ? 'hint.accept'
        : historyActive ? 'hint.history' : proposalIsTail ? 'hint.complete' : 'hint.replace'

      /**
       * Apply the visible proposal — always in full: the whole tail, or the whole
       * draft for a rewrite. Tab and a chip click behave the same.
       */

      const accept = React.useCallback(() => {
        const live = latest.current
        // Accept inserts what the editor shows, trimmed at the moment of the keypress.
        // A keystroke reaches the editor one frame before React sees it, so trimming
        // against the draft this render was handed would put the character the user
        // just typed on screen a second time.
        const editorNow = (() => {
          const editor = editorEl()
          if (editor === null) return ''
          return typeof editor.value === 'string' ? editor.value : (editor.textContent ?? '')
        })()
        const editorBase = editorNow === '' ? live.draft : editorNow.replace(/\s+$/, '')
        const insert = (text) => typeof inputActions?.insertText === 'function'
          && inputActions.insertText(text, inputActions.captureInsertion?.()) !== false
        const afterInsert = (applied, path) => {
          const shown = learnedShown.current
          if (shown !== null && shown.consumed !== true) {
            shown.consumed = true
            // Scoring is by text: a record that no longer matches what was accepted
            // would credit a candidate the user never took. Earning rewrites back is
            // not scoring — the user accepted something, so suppression ends either way.
            if (learningMatches(shown, latest.current)) recordOutcome(shown.features, true)
            ghost.noteAccepted()
            // The join key for capture: the Host wrote (sessionId, draftHash) when it
            // offered this suggestion, so an accepted row is the same pair coming
            // back. Only when capture is on — otherwise it is a log line nobody asked
            // for.
            if (live.capture === true && typeof report === 'function' && typeof live.sessionId === 'string' && live.sessionId !== '') {
              report('accepted', { sessionId: live.sessionId, id: ghost.suggestionId(), draftHash: draftHash(live.draft), path })
            }
            // Acceptance is a product metric, not a capture record: it is reported on
            // every accept, capture or not, because a rate you can only see with capture
            // switched on is a rate nobody measures (issue #18 follow-up).
            if (typeof report === 'function' && typeof live.sessionId === 'string' && live.sessionId !== '') {
              report('adopted', { sessionId: live.sessionId, id: ghost.suggestionId(), path })
            }
          }
          sendDock({ type: 'undismissed' })
          // Clear the "already asked" marker instead of claiming the applied draft was
          // asked. It was not: the Host answered the draft *before* the insert, so
          // asking about the text now in the composer is a new question — and the chip
          // would otherwise stay empty until the next keystroke (issue #12). The
          // request is fire-and-forget: the keystroke has already been consumed, and a
          // late answer only becomes a candidate on the chip, never an insertion.
          // Claim the applied draft so the typing effect does not fire while the undo
          // chip is up: the chip has one slot, and a request would put "补写中…" there
          // (issue #12). The question is asked when the window closes — see the undo
          // timer, which clears this mark and asks for the draft that was applied.
          lastRequested.current = requestSignature(applied, latest.current.attachmentKey)
          pendingRecompute.current = applied
          ghost.clear(live.sessionId ?? undefined)
          ghostLayer.clear()
          // Keep what it took to get here: the chip offers undo for a few seconds, and the
          // native undo stack only covers the insertText path.
          setUndoOffer({ before: live.draft, after: applied, at: Date.now(), sessionId: live.sessionId, path, attachmentKey })
          editorEl()?.focus()
          return true
        }

        if (nextActive) {
          // Re-check the editor: the render this callback closes over was built before
          // the first keystroke reached the DOM, and a next sentence belongs in an
          // empty composer.
          if (editorNow.trim() !== '') return false
          return insert(current) ? afterInsert(current, 'insert') : false
        }
        if (!composeActive) {
          if (historyActive && historyMatch !== null) {
            const chunk = followRemainder(`${live.draft}${historyMatch.tail}`, editorBase)
            if (chunk === '') return false
            // The tail was measured against the end of the draft. With the caret parked
            // mid-sentence, inserting it would split the user's own words: replace the draft
            // with the whole suggestion instead.
            if (caretPlacement() === 'inside' && typeof inputActions?.setDraft === 'function') {
              const whole = `${editorBase}${chunk}`
              return inputActions.setDraft(whole) !== false ? afterInsert(whole, 'setDraft') : false
            }
            return insert(chunk) ? afterInsert(editorBase + chunk, 'insert') : false
          }
          return false
        }
        if (!proposalIsTail) {
          // A rewrite replaces the whole draft.
          const done = typeof inputActions?.setDraft === 'function' && (inputActions.setDraft(proposal), true)
          return done ? afterInsert(proposal, 'setDraft') : false
        }
        // Tab inserts exactly what the ghost shows: the remainder measured against the
        // editor text at this instant. When that is empty nothing is on screen, so
        // nothing is inserted.
        const chunk = followRemainder(current, editorBase)
        if (chunk === '') return false
        // The tail was measured against the end of the draft. With the caret parked
        // mid-sentence, inserting it would split the user's own words: replace the draft
        // with the whole suggestion instead.
        if (caretPlacement() === 'inside' && typeof inputActions?.setDraft === 'function') {
          const whole = `${editorBase}${chunk}`
          return inputActions.setDraft(whole) !== false ? afterInsert(whole, 'setDraft') : false
        }
        return insert(chunk) ? afterInsert(editorBase + chunk, 'insert') : false
      }, [nextActive, composeActive, historyActive, historyMatch, proposal, proposalIsTail, current, inputActions, ghost, ghostLayer])

        const [undoOffer, setUndoOffer] = React.useState(null)

        // "补写完成 · 没有需要改的地方" used to be invisible: the store recorded it and the
        // row fell through to the key hints. Show it once, briefly.
        const [showEmpty, setShowEmpty] = React.useState(false)
        React.useEffect(() => {
          if (state.phase !== 'empty' || state.sessionId !== sessionId) { setShowEmpty(false); return undefined }
          if (forDraft !== draftBase && forDraft !== draft) { setShowEmpty(false); return undefined }
          setShowEmpty(true)
          const timer = setTimeout(() => setShowEmpty(false), 2500)
          return () => clearTimeout(timer)
        }, [state.phase, state.sessionId, forDraft, sessionId, draft, draftBase])

        // The offer is short-lived: eight seconds, or until the draft moves on.
        React.useEffect(() => {
          if (undoOffer === null) return undefined
          if (undoOffer.sessionId !== sessionId) { setUndoOffer(null); return undefined }
          if (!undoStillValid(undoOffer, { domText: domDraft(composerForDock(sessionId)), draft, attachmentKey })) {
            setUndoOffer(null)
            return undefined
          }
          const timer = setTimeout(() => {
            setUndoOffer(null)
            // The undo window is over and the composer still holds what the accept
            // produced: ask about it now, so the chip comes back with a candidate
            // instead of staying empty until the next keystroke (issue #12).
            const waiting = pendingRecompute.current
            pendingRecompute.current = null
            if (waiting !== null && waiting === latest.current.draft && latest.current.composeEnabled !== false) {
              lastRequested.current = null
              request('compose', waiting, false, 0)
            }
          }, 8000)
          return () => clearTimeout(timer)
        }, [undoOffer, sessionId, draft, attachmentKey])

        /**
         * Undo an accept. The native stack already holds the entry when the text went in
         * through insertText; setDraft writes are not on it, so restore the draft instead.
         */
        const undo = React.useCallback(() => {
          const offer = undoOffer
          if (offer === null) return false
          // The chip may still be on screen for a render after the draft moved (a Host
          // that reports late, an attachment that changed). Refuse rather than write
          // `before` over text this offer never described.
          if (!undoStillValid(offer, { domText: domDraft(composerForDock(sessionId)), draft, attachmentKey })) {
            setUndoOffer(null)
            return false
          }
          const finish = () => {
            setUndoOffer(null)
            lastRequested.current = null
            ghost.clear(sessionId ?? undefined)
            ghostLayer.clear()
            editorEl()?.focus()
            return true
          }
          if (offer.path === 'insert') {
            try { document.execCommand('undo') } catch { /* older engines */ }
            // Read this dock's composer, never the focused one.
            if (domDraft(composerForDock(sessionId)) === offer.before) return finish()
          }
          if (typeof inputActions?.setDraft === "function" && inputActions.setDraft(offer.before) !== false) return finish()
          // Neither path worked: keep the offer so the user can try again.
          return false
        }, [undoOffer, sessionId, inputActions, ghost, ghostLayer, draft, attachmentKey])

        /**
         * Ask again for this draft. force=true skips the dedupe window and the "store
         * already answered" gate: the user is explicitly overriding both. The retry
         * budget is reset so the automatic retry is re-armed once per click.
         */
        const retry = React.useCallback(() => {
          const live = latest.current
          if (!live.enabled || live.sessionId === null || live.running === true) return false
          retriedFor.current = null
          request('compose', live.draft, true)
          return true
        }, [request])

      const acceptRef = React.useRef(accept)
      acceptRef.current = accept

      // The values the painter needs, read at paint time. Keeping them in a ref
      // lets the effect below depend on `visible` alone: a rebuild of two
      // observers on every streamed delta is real main-thread work.
      const paintData = React.useRef({})
      paintData.current = {
        nextActive,
        composeActive,
        historyActive,
        proposalIsTail,
        proposal,
        current,
        kind: state.kind,
        forDraft,
        fullText: composed,
        draftLength: draft.length,
        sessionId,
      }

      useGhostPaint({ visible, ghost, ghostLayer, paintData, dockBooking, sendDock, report, sessionId })

      useComposerKeys({
        visible, nextActive, items, ghost, ghostLayer, dismissAll, acceptRef,
        composing, latest, lastRequested, request, sendDock, report,
        keys: settings.keys ?? DEFAULT_KEYS,
      })

      // A permanently visible row: a proposal, a pending note, or the key hints.
      // It keeps a fixed height so the composer never jumps as states change.
      const statusText = nextActive ? current : (composeActive || historyActive) ? proposal : ''
      // A failure used to be invisible: the store recorded it and nothing rendered it.
      const failureText = state.phase === 'error' && typeof state.error === 'string' && state.error !== ''
        && (forDraft === draftBase || forDraft === draft)
        ? state.error
        : ''
      // "Composing…" covers the whole wait for a usable proposal — including the
      // debounce window and a request that was answered for a slightly older
      // draft. It stops as soon as this exact draft has a settled answer
      // (a proposal, "nothing to add", or a failure).
      const answeredForThisDraft = (state.phase === 'empty' || state.phase === 'error' || state.phase === 'ready')
        && (forDraft === draftBase || forDraft === draft)
      const pendingCompose = composeEnabled && !running && statusText === ''
        && sessionId !== null
        && state.sessionId === sessionId
        && draft.trim().length >= MIN_DRAFT_CHARS
        && !answeredForThisDraft
      // An empty composer is waiting on the next-message prediction, which is a
      // model call too: say so instead of looking idle.
      const pendingNext = nextEnabled && !running && statusText === ''
        && sessionId !== null
        && state.sessionId === sessionId
        && settings.mode !== 'manual'
        && draftEmpty
        && state.phase === 'loading'
      const pendingAny = pendingCompose || pendingNext
      // A screen reader should hear the outcome once, not every streamed delta.
      // Announced once the text settles; see useDockAnnouncement.
      const announcement = useDockAnnouncement({ t, status: statusText, failure: failureText, busy: pendingAny || running })
      // An already generated suggestion survives the next request. Keeping it in
      // the row means the user never sees their completion simply disappear.
      const heldText = state.sessionId === sessionId
        && state.phase === 'loading'
        && state.items.length > 0
        && typeof state.items[0] === 'string'
        ? state.items[0]
        : ''
      // The row is always mounted: right after DSH starts the Session identity
      // can still be missing, and a plugin that hides itself looks broken.
      // Why is nothing on screen? One line per decided state, so a silent UI has
      // a record of the exact inputs that produced it.
      // Suppression is invisible otherwise: a rewrite that never appears looks exactly
      // like a rewrite that never arrived, and only one of those is a bug.
      const suppress = ghost.suppressState?.() ?? { on: false, streak: 0, allow: true }
      // state.index belongs here: cycling candidates changes what is on screen, so it is
      // a new decided state — without it the learned record kept naming the previous one.
      // history belongs here too: when the read lands, what Tab can complete changes —
      // a state that never showed up in the log looked exactly like a read that failed.
      const decisionKey = `${state.phase}|${state.kind}|${state.index}|${state.items.length}|${nextActive}|${composeActive}|`
        + `${historyActive}|${history.sessionId === sessionId ? 'own' : 'other'}:${history.items.length}|${draftEmpty}|${running}|`
        + `${suppress.on ? 'suppressed' : 'live'}:${suppress.streak}`
      useDockStateReport({
        t, decisionKey, sessionId, session, running, draft, state, history, enabled, suppress,
        droppedFrames: typeof ghost.streamDropped === 'function' ? ghost.streamDropped() : 0,
        nextActive, composeActive, historyActive, pendingCompose, pendingNext, statusText, draftEmpty,
        shown: nextActive ? current : proposal, learnedShown, report,
        // An empty attachment list is only meaningful next to why it is empty.
        attachmentCount: attached.length,
        attachmentIds: Array.isArray(input?.attachmentIds) ? input.attachmentIds.length : -1,
        attachmentNote: typeof attachments?.probe === 'function' ? attachments.probe() : 'no-port',
      })

      if (!enabled) return null
      const position = nextActive && items.length > 1
        ? `${t('glue.dot')}${t('hint.position').replace('{index}', String(state.index + 1)).replace('{total}', String(items.length))}`
        : ''
      // The idle hint names the chords actually in force, not the factory defaults.
      const activeKeys = settings.keys ?? DEFAULT_KEYS
      const keysHint = t('hint.keys')
        .replace('{accept}', () => activeKeys.accept)
        .replace('{dismiss}', () => activeKeys.dismiss)
        .replace('{manual}', () => activeKeys.manual)
      const chipStyle = {
        display: 'inline-flex',
        alignItems: 'center',
        maxWidth: '78%',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        border: '1px dashed var(--dsw-alias-border-l2, #c4c7cc)',
        background: 'transparent',
        color: 'var(--dsw-alias-label-secondary)',
        borderRadius: '999px',
        padding: '2px 8px',
        font: '11px/16px var(--dsw-font-sans, system-ui, sans-serif)',
      }
      return h(React.Fragment, null,
        h('div', {
          'data-composer-quill': 'dock',
          // Which Session this dock speaks for. The layer uses it to find the
          // composer it belongs to instead of the first one in the document.
          'data-session': sessionId === null || sessionId === undefined ? '' : String(sessionId),
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            padding: '0 2px 4px',
            minHeight: '22px',
          },
        }, renderStatusChip({ t, hintKey, statusText, failureText, position, running, chipStyle, pendingAny, acceptKey: activeKeys.accept, keysHint, onAccept: () => acceptRef.current(true), onUndo: () => undo(), onRetry: () => retry(), undoReady: undoOffer !== null, emptyReady: showEmpty })),
        h('span', {
          role: 'status',
          'aria-live': 'polite',
          style: {
            position: 'absolute',
            width: '1px',
            height: '1px',
            overflow: 'hidden',
            clipPath: 'inset(50%)',
            whiteSpace: 'nowrap',
          },
        }, announcement))
    }

    /** Settings → General: on/off, automatic or manual, pause and timeout. */
    /** The 消耗 group: today, lifetime, and a reset. */
    /**
     * A bounded number input that survives being cleared. `type="number"` reports ""
     * for every intermediate state (empty, "-", "1e"), and clamping that on each
     * keystroke made the field impossible to retype: delete the value and it jumped
     * straight to the minimum.
     */
    function NumberField({ name, label, value, min, max, step, onCommit, style }) {
      const [draft, setDraft] = React.useState(String(value))
      React.useEffect(() => { setDraft(String(value)) }, [value])
      // Leaving the page with the keyboard never fires blur, so an unmount commits the
      // draft itself; the final write cannot touch a dead component because it never
      // calls setDraft.
      const latest = React.useRef({ draft, value, min, max, onCommit })
      latest.current = { draft, value, min, max, onCommit }
      const commit = (options) => {
        const current = latest.current
        const bounded = boundedNumber(current.draft, current.value, current.min, current.max)
        if (options?.final !== true) setDraft(String(bounded))
        if (bounded !== current.value) current.onCommit(bounded)
      }
      React.useEffect(() => () => { commit({ final: true }) }, [])
      return h('input', {
        'data-composer-quill': name,
        'aria-label': label,
        type: 'number',
        min,
        max,
        step,
        value: draft,
        style,
        onChange: (event) => setDraft(event.target.value),
        onBlur: commit,
        onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); commit() } },
      })
    }

    function UsagePanel(props) {
      const { t } = props
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      const [snap, setSnap] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [failed, setFailed] = React.useState(null)
      const reload = React.useCallback(() => {
        const controller = new AbortController()
        fetchUsage(sessionId, controller.signal)
          .then((body) => { setSnap(body); setFailed(body === null ? 'empty body' : null) })
          .catch((error) => setFailed(String(error?.message ?? error).slice(0, 120)))
        return () => controller.abort()
      }, [sessionId])

      React.useEffect(() => reload(), [reload])

      const rate = snap?.price?.cnyPerUsd ?? 7.1
      const line = (label, bucket) => h('div', {
        style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '16px', minHeight: '26px' },
      },
      h('span', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' } }, label),
      h('span', { style: { color: 'var(--dsw-alias-label-primary)', fontSize: '12px', fontVariantNumeric: 'tabular-nums' } },
        bucket === null || bucket === undefined
          ? '—'
          : t('usage.line')
            .replace('{calls}', String(bucket.calls))
            .replace('{input}', formatTokens(bucket.input))
            .replace('{output}', formatTokens(bucket.output))
            .replace('{cost}', formatCost(bucket.costMicro, rate))))

      if (snap === null) {
        return h('div', {
          'data-composer-quill': 'usage-panel',
          style: { color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px' },
        }, failed === null ? t('usage.loading') : t('usage.failedDetail').replace('{detail}', String(failed)))
      }

      const uncosted = snap.lifetime?.uncosted ?? 0
      // Per-session adoption: the ledger counts accepts per session (and separates the
      // ones that arrived without a session id). A rate you cannot see per conversation
      // tells you nothing about which kind of conversation the plugin is good at.
      const sessions = Array.isArray(snap.sessions) ? snap.sessions.slice(0, 5) : []
      const sessionRows = sessions.map((row) => {
        const calls = Number(row?.calls ?? 0)
        const adopted = Number(row?.adopted ?? 0)
        const share = calls > 0 ? `${Math.round((adopted / calls) * 100)}%` : '—'
        const id = String(row?.sessionId ?? '')
        const short = id.length > 12 ? `${id.slice(0, 6)}…${id.slice(-4)}` : (id === '' ? '—' : id)
        return h('div', {
          key: `session-${id}`,
          'data-composer-quill': 'usage-session',
          style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '16px', minHeight: '22px' },
        },
        h('span', { style: { color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px' } }, `${short}${t('glue.dot')}`),
        h('span', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '11px', fontVariantNumeric: 'tabular-nums' } },
          // A suggestion restored from the local cache is accepted without a model call,
          // so the row can read 1 adopted / 0 calls. Saying so beats printing "1/0 · —",
          // which looks like a bug in the count.
          calls === 0
            ? t('usage.sessionNoCalls').replace('{adopted}', String(adopted))
            : `${adopted}/${calls}${t('glue.dot')}${share}`))
      })
      const unknown = Number(snap.adoptedUnknown ?? 0)
      const rows = [
        line(t('usage.today'), snap.today),
        sessionId === '' ? null : line(t('usage.session'), snap.session),
        line(t('usage.lifetime'), snap.lifetime),
      ].filter(Boolean)

      return h('div', {
        'data-composer-quill': 'usage-panel',
        style: { display: 'flex', flexDirection: 'column' },
      },
      ...rows,
      sessionRows.length === 0 ? null : h('div', {
        style: { color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px', marginTop: '6px' },
      }, t('usage.sessions')),
      ...sessionRows,
      unknown > 0
        ? h('div', {
          'data-composer-quill': 'usage-session-unknown',
          style: { color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px', marginTop: '2px' },
        }, `${t('usage.adoptedUnknown')}${unknown}`)
        : null,
      uncosted > 0
        ? h('div', { style: { color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px', marginTop: '2px' } },
          labelLine(t, t('usage.uncosted'), uncosted))
        : null,
      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px', marginTop: '6px' } },
        h('span', { style: { color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px' } },
          `${t('usage.price')} ${snap.price?.asOf ?? ''}${t('glue.dot')}${t('usage.holidayNote')}`),
        h('button', {
          type: 'button',
          'data-composer-quill': 'usage-reset',
          disabled: busy,
          onClick: () => {
            setBusy(true)
            resetUsageTotals()
              .then((body) => { if (body !== null) setSnap(body) })
              .catch((error) => setFailed(String(error?.message ?? error).slice(0, 120)))
              .finally(() => setBusy(false))
          },
          style: {
            flex: 'none',
            height: '24px',
            padding: '0 10px',
            borderRadius: '6px',
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'transparent',
            color: 'var(--dsw-alias-label-secondary)',
            font: '12px/16px var(--dsw-font-sans, system-ui, sans-serif)',
            cursor: busy ? 'default' : 'pointer',
          },
        }, t('usage.reset'))))
    }

    /**
     * Settings → 续笔 → 模型. The list comes from the Host, so it only offers routes
     * this installation can actually reach. Selecting nothing keeps the old
     * behaviour: suggestions use whatever the session uses.
     */
    function ModelPicker(props) {
      const { t } = props
      const config = props.config ?? defaultConfig()
      // GhostSettingsRow defines these inside its own body; this component renders
      // before it, so it carries its own copies rather than reaching across.
      const hintStyle = { color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px', lineHeight: '16px' }
      const fieldStyle = {
        background: 'var(--dsw-alias-bg-overlay)',
        color: 'var(--dsw-alias-label-primary)',
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: '6px',
        height: '28px',
        padding: '0 8px',
        boxSizing: 'border-box',
        fontSize: '12px',
        lineHeight: '18px',
      }
      const [providers, setProviders] = React.useState(null)
      const [failed, setFailed] = React.useState(false)
      const [value, setValue] = React.useState(() => currentConfig().modelRoute)

      React.useEffect(() => {
        const controller = new AbortController()
        fetchModels(controller.signal)
          .then((list) => setProviders(list))
          .catch(() => setFailed(true))
        return () => controller.abort()
      }, [])

      const key = value === null ? '' : `${value.provider}::${value.model}`
      const options = [h('option', { key: '', value: '' }, t('settings.model.follow'))]
      for (const provider of providers ?? []) {
        for (const model of provider.models) {
          options.push(h('option', {
            key: `${provider.id}::${model.id}`,
            value: `${provider.id}::${model.id}`,
          }, `${provider.name}${t('glue.dot')}${model.name}`))
        }
      }

      const hint = failed
        ? t('settings.model.failed')
        : providers === null
          ? t('settings.model.loading')
          : providers.length === 0
            ? t('settings.model.empty')
            : ''
      const disabled = providers === null || (providers.length === 0 && !failed)

      return h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px', width: '100%' } },
        h('select', {
          'data-composer-quill': 'settings-model',
          'aria-label': t('settings.model'),
          value: key,
          disabled,
          onChange: (event) => {
            const next = event.target.value
            if (next === '') {
              setValue(null)
              config.set({ modelRoute: null })
              return
            }
            const [provider, model] = next.split('::')
            const route = normalizeModelRoute({ provider, model })
            setValue(route)
            config.set({ modelRoute: route })
          },
          style: { ...fieldStyle, width: '100%' },
        }, options),
        hint === '' ? null : h('div', { style: { ...hintStyle, width: '100%', textAlign: 'left' } }, hint),
      )
    }

    const KEY_FIELDS = ['accept', 'dismiss', 'manual']

    /**
     * One shortcut row: the current chord is itself the button. Clicking it starts
     * recording, the next complete chord is captured, and anything that is not the
     * default goes through the warning dialog instead of being saved silently.
     */
    function KeyRecorder(props) {
      const { t, config, field, value, keys, onWarn } = props
      const [recording, setRecording] = React.useState(false)
      const [error, setError] = React.useState('')
      const buttonRef = React.useRef(null)
      const label = t(`settings.keys.${field}`)

      React.useEffect(() => {
        if (!recording) return undefined
        const onKeyDown = (event) => {
          // Recording owns the keyboard: the host must not act on the chord we are
          // about to store (Escape closing the panel, Tab moving focus, and so on).
          event.preventDefault()
          event.stopPropagation()
          // A modifier alone is not a chord: wait for the key it modifies.
          if (/^(Control|Shift|Alt|Meta)$/.test(event.key)) return
          const chord = hotkeyFromEvent(event)
          if (chord === null) {
            setError(t('settings.keys.needKey'))
            return
          }
          if (!isSafeHotkey(chord)) {
            setError(t('settings.keys.unsafe'))
            return
          }
          const clash = KEY_FIELDS.find((name) => name !== field && keys[name] === chord)
          if (clash !== undefined) {
            setError(t('settings.keys.duplicate').replace('{name}', () => t(`settings.keys.${clash}`)))
            return
          }
          setRecording(false)
          setError('')
          if (chord === value) return
          // Returning to the default is the recommended direction: no warning.
          if (chord === DEFAULT_KEYS[field]) {
            config.set({ keys: { ...keys, [field]: chord } })
            return
          }
          onWarn(field, chord)
        }
        window.addEventListener('keydown', onKeyDown, true)
        return () => window.removeEventListener('keydown', onKeyDown, true)
      }, [recording, value, keys, field, config, onWarn, t])

      const start = () => {
        setError('')
        setRecording(true)
        // Focus stays on the button so the captured keydown has one obvious target.
        if (buttonRef.current !== null && typeof buttonRef.current.focus === 'function') buttonRef.current.focus()
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px', width: '100%' } },
        h('button', {
          ref: buttonRef,
          type: 'button',
          'data-composer-quill': `settings-key-${field}`,
          'aria-label': labelLine(t, label, recording ? t('settings.keys.listening') : value),
          title: recording ? t('settings.keys.listening') : t('settings.keys.recordHint'),
          onClick: () => {
            if (recording) {
              setRecording(false)
              setError('')
              return
            }
            start()
          },
          style: {
            width: '100%',
            height: '28px',
            padding: '0 8px',
            boxSizing: 'border-box',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            borderRadius: '6px',
            border: `1px solid ${recording ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l2)'}`,
            background: 'var(--dsw-alias-bg-overlay)',
            color: 'var(--dsw-alias-label-primary)',
            font: '12px/16px var(--dsw-font-sans, system-ui, sans-serif)',
            cursor: 'pointer',
            textAlign: 'left',
          },
        },
          h('span', {
            style: { fontFamily: 'var(--dsw-font-mono, ui-monospace, SFMono-Regular, Consolas, monospace)', fontSize: '12px' },
          }, recording ? t('settings.keys.listening') : value),
          h('span', {
            style: { color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px', whiteSpace: 'nowrap' },
          }, recording ? t('settings.keys.cancel') : t('settings.keys.record'))),
        error === ''
          ? null
          : h('div', { style: { width: '100%', color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px', lineHeight: '16px', textAlign: 'left' } }, error))
    }

    /**
     * A one-shot warning before a non-default shortcut is saved. It lives for the
     * length of the decision instead of sitting in the panel as permanent copy.
     */
    function KeyWarningDialog(props) {
      const { t, chord, onCancel, onConfirm } = props
      React.useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          onCancel()
        }
        window.addEventListener('keydown', onKeyDown, true)
        return () => window.removeEventListener('keydown', onKeyDown, true)
      }, [onCancel])
      const buttonStyle = (primary) => ({
        height: '28px',
        padding: '0 12px',
        borderRadius: '6px',
        border: primary ? '1px solid var(--dsw-alias-brand-primary)' : '1px solid var(--dsw-alias-border-l2)',
        background: primary ? 'var(--dsw-alias-brand-primary)' : 'transparent',
        color: primary ? 'var(--dsw-alias-bg-overlay, #fff)' : 'var(--dsw-alias-label-secondary)',
        font: '12px/16px var(--dsw-font-sans, system-ui, sans-serif)',
        cursor: 'pointer',
      })
      return h('div', {
        role: 'presentation',
        style: {
          position: 'fixed',
          inset: 0,
          zIndex: 2147483000,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'rgba(0, 0, 0, 0.32)',
        },
        onMouseDown: (event) => { if (event.target === event.currentTarget) onCancel() },
      },
        h('div', {
          role: 'alertdialog',
          'aria-modal': 'true',
          'aria-label': t('settings.keys.warnTitle'),
          'data-composer-quill': 'key-warning',
          style: {
            width: '340px',
            maxWidth: 'calc(100vw - 48px)',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
            padding: '16px',
            borderRadius: '10px',
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-overlay, #fff)',
            boxShadow: '0 12px 32px rgba(0, 0, 0, 0.18)',
          },
        },
          h('div', {
            style: { fontSize: '14px', lineHeight: '20px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
          }, t('settings.keys.warnTitle')),
          h('div', {
            style: { fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' },
          }, t('settings.keys.warnBody').replace('{key}', () => chord)),
          h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '2px' } },
            h('button', {
              type: 'button',
              'data-composer-quill': 'key-warning-cancel',
              autoFocus: true,
              onClick: onCancel,
              style: buttonStyle(false),
            }, t('settings.keys.warnCancel')),
            h('button', {
              type: 'button',
              'data-composer-quill': 'key-warning-confirm',
              onClick: onConfirm,
              style: buttonStyle(true),
            }, t('settings.keys.warnConfirm')))))
    }

    function GhostSettingsRow(props) {
      const { t } = props
      const config = props.config ?? defaultConfig()
      const settings = React.useSyncExternalStore(config.subscribe, config.getSnapshot)
      const nextEnabled = settings.nextEnabled === true
      const composeEnabled = settings.composeEnabled === true
      const ignoreLimit = settings.ignoreLimit ?? 1
      const keys = settings.keys ?? DEFAULT_KEYS
      const [pendingKey, setPendingKey] = React.useState(null)
      const requestKeySave = React.useCallback((field, chord) => setPendingKey({ field, chord }), [])
      const cancelKeySave = React.useCallback(() => setPendingKey(null), [])
      const confirmKeySave = React.useCallback(() => {
        if (pendingKey === null) return
        config.set({ keys: { ...keys, [pendingKey.field]: pendingKey.chord } })
        setPendingKey(null)
      }, [config, keys, pendingKey])

      // One visual language: a quiet label left, one fixed-width control column
      // right. Every field shares that width, so the right edges line up.
      const labelStyle = { color: 'var(--dsw-alias-label-secondary)', fontSize: '13px', lineHeight: '20px' }
      const hintStyle = { color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px', lineHeight: '16px' }
      const sectionStyle = { color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px', lineHeight: '16px', letterSpacing: '0.02em', padding: '16px 0 2px' }
      const fieldStyle = {
        height: '28px',
        width: '100%',
        padding: '0 8px',
        boxSizing: 'border-box',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-overlay)',
        color: 'var(--dsw-alias-label-primary)',
        font: '12px/16px var(--dsw-font-sans, system-ui, sans-serif)',
      }
      const gridStyle = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 260px', alignItems: 'center', columnGap: '16px', minHeight: '34px', padding: '2px 0' }
      const controlStyle = { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '6px', width: '260px', boxSizing: 'border-box' }
      const section = (text) => h('div', { style: sectionStyle }, text)
      /** Label left, control right, optional explanation under the control. */
      const row = (label, control, hint) => {
        const hasHint = !(hint === undefined || hint === null || hint === '')
        return h('div', { style: gridStyle },
          h('span', {
            // With a hint the right cell is taller than the control: keep the label
            // level with the control itself instead of centring against the hint.
            style: hasHint ? { ...labelStyle, alignSelf: 'start', paddingTop: '4px' } : labelStyle,
          }, label),
          h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '1px', width: '260px', boxSizing: 'border-box' } },
            h('div', { style: { ...controlStyle, width: '100%' } }, control),
            hasHint
              ? h('div', {
                style: { ...hintStyle, width: '100%', textAlign: 'left', whiteSpace: 'pre-line' },
              }, hint)
              : null))
      }
      /** Label and its explanation on the left, control right. */
      const rowWithHint = (label, hint, control) => h('div', { style: gridStyle },
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '1px', minWidth: 0 } },
          h('span', { style: labelStyle }, label),
          h('div', { style: hintStyle }, hint)),
        h('div', { style: controlStyle }, control))
      const switchButton = (on, label, onToggle, key) => h('button', {
        type: 'button',
        role: 'switch',
        'data-composer-quill': key,
        'aria-checked': on,
        'aria-label': label,
        title: label,
        onClick: onToggle,
        style: {
          flex: 'none',
          width: '36px',
          height: '20px',
          borderRadius: '999px',
          border: 'none',
          padding: '2px',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: on ? 'flex-end' : 'flex-start',
          background: on ? 'var(--dsw-alias-brand-primary, #4d6bfe)' : 'var(--dsw-alias-border-l2, #d0d3d9)',
          transition: 'background 120ms ease',
        },
      }, h('span', {
        style: { width: '16px', height: '16px', borderRadius: '50%', background: 'var(--dsw-alias-bg-overlay, #fff)' },
      }))
      // Same layout the PR gave the pacing rows, but the input keeps its own draft and
      // only commits on blur/Enter: clamping every keystroke made the field impossible
      // to retype (type "1" on the way to "120" and it snapped to the minimum).
      const numberField = (key, label, value, min, max, step, onValue) => h('div', {
        style: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '6px', width: '100%' },
      },
        h(NumberField, {
          // The tree test looks controls up by this marker, so it belongs on the
          // element the settings row builds, not only on the input it renders.
          'data-composer-quill': key,
          name: key,
          label,
          min,
          max,
          step,
          value,
          onCommit: onValue,
          style: { ...fieldStyle, width: '96px' },
        }),
        h('span', { style: { ...hintStyle, whiteSpace: 'nowrap' } }, t('settings.unitMs')))

      const learning = learningSummary()
      const learningText = learning.shown === 0
        ? t('settings.learningEmpty')
        : `${learning.accepted}/${learning.shown}（${Math.round((learning.rate ?? 0) * 100)}%）`

      return h(React.Fragment, null,
        h('div', {
          'data-composer-quill': 'settings-row',
          style: { display: 'flex', flexDirection: 'column', maxWidth: '520px', padding: '4px 0 8px' },
        },
          h('div', {
            style: { color: 'var(--dsw-alias-label-primary)', fontSize: '15px', lineHeight: '22px', fontWeight: 600 },
          }, t('settings.title')),

          section(t('settings.section.keys')),
          row(t('settings.keys.accept'), h(KeyRecorder, { t, config, field: 'accept', value: keys.accept, keys, onWarn: requestKeySave })),
          row(t('settings.keys.dismiss'), h(KeyRecorder, { t, config, field: 'dismiss', value: keys.dismiss, keys, onWarn: requestKeySave })),
          row(t('settings.keys.manual'), h(KeyRecorder, { t, config, field: 'manual', value: keys.manual, keys, onWarn: requestKeySave })),

          section(t('settings.section.capability')),
          rowWithHint(t('settings.next'), t('settings.next.hint'),
            switchButton(nextEnabled, t('settings.next'), () => config.set({ nextEnabled: !nextEnabled }), 'settings-next')),
          rowWithHint(t('settings.compose'), t('settings.compose.hint'),
            switchButton(composeEnabled, t('settings.compose'), () => config.set({ composeEnabled: !composeEnabled }), 'settings-compose')),

          section(t('settings.section.behaviour')),
          row(t('settings.mode'), h('select', {
            'data-composer-quill': 'settings-mode',
            'aria-label': t('settings.mode'),
            value: settings.mode,
            onChange: (event) => config.set({ mode: event.target.value }),
            style: fieldStyle,
          },
            h('option', { value: 'auto' }, t('settings.mode.auto')),
            h('option', { value: 'manual' }, t('settings.mode.manual')))),
          row(t('settings.ignoreLimit'), h('select', {
            'data-composer-quill': 'settings-ignore-limit',
            'aria-label': t('settings.ignoreLimit'),
            value: ignoreLimit,
            onChange: (event) => config.set({ ignoreLimit: Number(event.target.value) }),
            style: fieldStyle,
          },
            h('option', { value: 0 }, t('settings.ignoreLimit.off')),
            h('option', { value: 1 }, t('settings.ignoreLimit.one')),
            h('option', { value: 2 }, t('settings.ignoreLimit.two'))),
            t('settings.ignoreLimit.hint')),
          row(t('settings.capture'), h('select', {
            'data-composer-quill': 'settings-capture',
            'aria-label': t('settings.capture'),
            value: settings.capture === true ? 'on' : 'off',
            onChange: (event) => config.set({ capture: event.target.value === 'on' }),
            style: fieldStyle,
          },
            h('option', { value: 'off' }, t('settings.capture.off')),
            h('option', { value: 'on' }, t('settings.capture.on'))),
            t('settings.capture.hint')),
          row(t('settings.language'), h('select', {
            'data-composer-quill': 'settings-language',
            'aria-label': t('settings.language'),
            value: settings.language,
            onChange: (event) => config.set({ language: event.target.value }),
            style: fieldStyle,
          },
            h('option', { value: 'auto' }, t('settings.language.autoWith').replace('{locale}', browserLocale() || 'zh')),
            h('option', { value: 'zh' }, '中文'),
            h('option', { value: 'en' }, 'English'))),

          section(t('settings.section.model')),
          row(t('settings.model'), h(ModelPicker, { t, config })),
          row(t('settings.reasoning'), h('select', {
            'data-composer-quill': 'settings-reasoning',
            'aria-label': t('settings.reasoning'),
            value: settings.reasoning,
            onChange: (event) => config.set({ reasoning: event.target.value }),
            style: fieldStyle,
          },
            h('option', { value: 'off' }, t('settings.reasoning.off')),
            h('option', { value: 'low' }, t('settings.reasoning.low')),
            h('option', { value: 'high' }, t('settings.reasoning.high')),
            h('option', { value: 'max' }, t('settings.reasoning.max'))),
            t('settings.reasoning.hint')),

          section(t('settings.section.pace')),
          row(t('settings.debounce'), numberField(
            'settings-debounce', t('settings.debounce'), settings.debounceMs, 80, 2000, 50,
            (next) => config.set({ debounceMs: next }))),
          row(t('settings.timeout'), numberField(
            'settings-timeout', t('settings.timeout'), settings.timeoutMs, 3000, 60000, 1000,
            (next) => config.set({ timeoutMs: next }))),

          section(t('settings.section.usage')),
          h(UsagePanel, { t, sessionId: props.sessionId }),

          section(t('settings.section.learning')),
          row(t('settings.learning'), h('span', {
            style: { ...labelStyle, textAlign: 'right', fontVariantNumeric: 'tabular-nums' },
          }, learningText))),
        pendingKey === null
          ? null
          : h(KeyWarningDialog, {
            t,
            chord: pendingKey.chord,
            onCancel: cancelKeySave,
            onConfirm: confirmKeySave,
          }))
    }

    
    /**
     * Navigation glyph for this plugin's settings section. The shell wraps it in a
     * 16px box and paints it in the row's colour, so the paths carry no fill of
     * their own and use currentColor.
     */
    function GhostSettingsIcon(props) {
      const size = props?.size ?? 16
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.3,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
      h('path', { d: 'M12.6 3.4C9.1 3.5 5.4 6.1 3.6 12.4c6.3-1.8 8.9-5.5 9-9Z' }),
      h('path', { d: 'M3.6 12.4 8.6 7.4' }))
    }
/**
     * Keeps a render failure inside this plugin: the composer must never break
     * because of a suggestion feature.
     */
    class GhostBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { failed: false }
      }

      static getDerivedStateFromError() {
        return { failed: true }
      }

      componentDidCatch(error) {
        report('render-error', { detail: String(error && error.message ? error.message : error).slice(0, 400) })
      }

      render() {
        return this.state.failed ? null : this.props.children
      }
    }

