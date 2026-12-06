// --- hooks.js — concatenated into client.js by dev/tools/build-client.mjs ---
    let idleGhostStore = null
    let defaultConfigStore = null
    const idleGhost = () => (idleGhostStore ??= {
      getSnapshot: () => IDLE,
      subscribe: () => () => {},
      cancel: () => {},
      clear: () => {},
      cycle: () => {},
      begin: () => new AbortController(),
      streamStart: () => new AbortController(),
      streamModeSet: () => {},
      streamRetract: () => {},
      streamDelta: () => {},
      streamFinal: () => {},
      streamDone: () => {},
      streamFail: () => {},
      settle: () => {},
      fail: () => {},
    })
    const defaultConfig = () => (defaultConfigStore ??= createConfigStore())

    /** Composer-dock entry. */
      /**
       * The one-line status row: pending, failure, a suggestion, or the key hints.
       * Pure, so the dock render stays a layout description.
       */
      function renderStatusChip(input) {
        const { t, hintKey, statusText, failureText, position, running, chipStyle } = input
        const acceptKey = typeof input.acceptKey === 'string' ? input.acceptKey : DEFAULT_KEYS.accept
        // The label names the key that is actually bound, not the factory default.
        const hintFor = (key) => t(key).replace('{key}', () => acceptKey)
        const kind = statusChipKind({ pending: input.pendingAny, failure: failureText, empty: input.emptyReady === true, undo: input.undoReady === true, suggestion: statusText })
        if (kind === 'pending') {
          return h('span', {
            'data-composer-quill': 'dock-pending',
            style: { ...chipStyle, borderStyle: 'dotted', opacity: 0.7 },
          }, t('hint.pending'))
        }
        if (kind === 'error') {
          return h('button', {
            type: 'button',
            'data-composer-quill': 'dock-error',
            title: failureText,
            disabled: running,
            onClick: () => input.onRetry(),
            style: { ...chipStyle, borderStyle: 'dashed', opacity: running ? 0.6 : 0.85, cursor: running ? 'default' : 'pointer' },
          }, `${labelLine(t, t('hint.error'), failureText.length > 60 ? `${failureText.slice(0, 60)}…` : failureText)}${t('glue.dot')}${t(running ? 'hint.retrying' : 'hint.retry')}`)
        }
        if (kind === 'empty') {
          return h('span', {
            'data-composer-quill': 'dock-empty',
            style: { ...chipStyle, borderStyle: 'none', opacity: 0.8 },
          }, t('hint.empty'))
        }
        if (kind === 'undo') {
          return h('button', {
            type: 'button',
            'data-composer-quill': 'dock-undo',
            title: t('hint.undo'),
            onClick: () => input.onUndo(),
            style: { ...chipStyle, cursor: 'pointer' },
          }, `${t('hint.accepted')}${t('glue.dot')}${t('hint.undo')}`)
        }
        if (kind === 'suggestion') {
          return h('button', {
            type: 'button',
            'data-composer-quill': 'dock-suggestion',
            title: hintFor(hintKey),
            onClick: () => input.onAccept(),
            style: { ...chipStyle, cursor: 'pointer' },
          }, `${labelLine(t, hintFor(hintKey), statusText.length > 72 ? `${statusText.slice(0, 72)}…` : statusText)}${position}`)
        }
        return h('span', {
          'data-composer-quill': 'dock-hint',
          style: { ...chipStyle, borderStyle: 'none', color: 'var(--dsw-alias-label-tertiary, #8a8f98)', opacity: 0.75 },
        }, running ? t('hint.busy') : (input.keysHint ?? t('hint.keys')))
      }

    /** The dock's booking, kept in a ref: it drives effects, not layout. */
    function useDockBooking() {
      const [booking, send] = React.useReducer(dockReducer, undefined, createDockBooking)
      const current = React.useRef(booking)
      current.current = booking
      // Apply locally as well: a caller reads the booking immediately after sending,
      // and the next render is too late for that.
      const dispatch = React.useCallback((action) => {
        current.current = dockReducer(current.current, action)
        send(action)
      }, [send])
      return { booking: current, send: dispatch }
    }

    /**
     * What a screen reader hears, and when. A 500ms tail means the text has settled
     * before it is announced: a streamed delta must not interrupt the last sentence.
     */
    function useDockAnnouncement(input) {
      const [announcement, setAnnouncement] = React.useState('')
      const timer = React.useRef(null)
      React.useEffect(() => {
        if (timer.current !== null) clearTimeout(timer.current)
        timer.current = setTimeout(() => {
          timer.current = null
          setAnnouncement(describeAnnouncement({
            t: input.t,
            status: input.status,
            failure: input.failure,
            busy: input.busy,
          }))
        }, 500)
        return () => {
          if (timer.current !== null) {
            clearTimeout(timer.current)
            timer.current = null
          }
        }
      }, [input.status, input.failure, input.busy])
      return announcement
    }

    /**
     * One trace line per decided state, so a silent row has a record of the exact
     * inputs that produced it. Also remembers what reached the screen, so a later
     * accept or reject can be attributed to it.
     */
    function useDockStateReport(input) {
      const last = React.useRef('')
      React.useEffect(() => {
        if (last.current === input.decisionKey) return
        last.current = input.decisionKey
        input.report('dock-state', {
          sessionId: input.sessionId,
          hasSession: input.session !== undefined && input.session !== null,
          running: input.running,
          draftLength: input.draft.length,
          detail: JSON.stringify({
            phase: input.state.phase,
            kind: input.state.kind,
            items: input.state.items.length,
            index: input.state.index,
            forDraftLength: input.state.request !== null && input.state.request !== undefined ? input.state.request.draft.length : null,
            nextActive: input.nextActive,
            composeActive: input.composeActive,
            pendingCompose: input.pendingCompose,
            pendingNext: input.pendingNext,
            statusLength: input.statusText.length,
          attachments: input.attachmentCount,
          attachmentIds: input.attachmentIds,
          attachmentNote: input.attachmentNote,
            // A frame whose session had moved on is dropped; if this is ever
            // non-zero the race is real and worth chasing in the log.
            droppedFrames: input.droppedFrames ?? 0,
            suppressRewrites: input.suppress?.on === true,
            ignoredStreak: input.suppress?.streak ?? 0,
            historyActive: input.historyActive,
            historyItems: input.history.items.length,
            // Which Session the history belongs to: without it a stale read from the
            // previous Session looks exactly like a fresh one.
            historySession: input.history.sessionId ?? null,
            draftEmpty: input.draftEmpty,
            sameSession: input.state.sessionId === input.sessionId,
            layers: layerStats().layers,
            enabled: input.enabled,
          }),
        })
        // Remember what reached the screen so an accept/reject can be attributed.
        if (input.shown !== '') {
          input.learnedShown.current = {
            features: featuresOf(input.shown, input.nextActive ? 'next' : 'compose'),
            text: input.shown,
            at: Date.now(),
            consumed: false,
          }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [input.decisionKey])
    }

    /**
     * Local history is what makes the composer feel instant: one cheap read per
     * Session, then every keystroke is matched without a model in the loop. A Session
     * the Host has not loaded yet answers 409, so the read retries quietly.
     */
    function useComposerHistory(sessionId) {
      const [history, setHistory] = React.useState({ sessionId: null, items: [] })
      const historyRef = React.useRef(history)
      historyRef.current = history
      // Bumped when a turn finishes, so the history matrix picks up new messages.
      const [epoch, setEpoch] = React.useState(0)
      React.useEffect(() => {
        if (sessionId === null) return undefined
        const controller = new AbortController()
        let cancelled = false
        let attempt = 0
        let retry = null
        const load = () => {
          fetchHistory(sessionId, controller.signal)
            .then((items) => {
              if (cancelled) return
              setHistory({ sessionId, items })
            })
            .catch((error) => {
              if (cancelled || controller.signal.aborted) return
              if (error?.status !== 409) return
              const delay = historyRetryDelay(attempt)
              if (delay === null) return
              attempt += 1
              retry = setTimeout(load, delay)
            })
        }
        load()
        return () => {
          cancelled = true
          if (retry !== null) clearTimeout(retry)
          controller.abort()
        }
      }, [sessionId, epoch])
      return { history, historyRef, bumpHistoryEpoch: () => setEpoch((value) => value + 1) }
    }

    /**
     * Paints the inline ghost and keeps it in sync with the composer: streamed text,
     * resizes, caret moves, and dialogs that cover it.
     */
    function useGhostPaint(input) {
      const { visible, ghost, ghostLayer, paintData, dockBooking, sendDock, report, sessionId } = input
    // Paint the inline ghost while something is visible.
    // Painting belongs to one Session: a switch must not leave the previous ghost on
    // screen while the new composer is being filled in.
    const paintedSession = React.useRef(sessionId)
    // A dock that has just mounted is the one on screen: it takes the layer from any
    // dock the host left alive behind it, so a stale Session cannot paint here.
    React.useEffect(() => {
      if (typeof ghostLayer.claim === 'function') ghostLayer.claim()
      return () => { if (typeof ghostLayer.release === 'function') ghostLayer.release() }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ghostLayer])
    React.useEffect(() => {
      if (paintedSession.current !== sessionId) {
        paintedSession.current = sessionId
        // The pane showing this Session is now the one on screen: take the layer
        // ownership away from whichever dock was drawing before it (issue #10).
        if (typeof ghostLayer.claim === 'function') ghostLayer.claim()
        ghostLayer.clear()
        return undefined
      }
      if (!visible) {
        ghostLayer.clear()
        return undefined
      }
    const overlayBlocking = () => {
      // The layer is fixed with a high z-index: without this it painted grey text
      // over dialogs opened from the sidebar. A dialog that contains the composer
      // itself (some hosts nest it) must not count.
      const editor = editorEl()
      const dialogs = typeof document.querySelectorAll === 'function'
  ? document.querySelectorAll('[aria-modal="true"], [role="dialog"], [role="alertdialog"]')
  : []
      for (const node of dialogs) {
        if (editor !== null && node.contains(editor)) continue
        const rect = node.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) return true
      }
      return false
    }
      // Not a hook: this lives in an effect closure, where hooks are illegal.
      let skippedFor = null
      // Which composer this dock last bound to. The host rebuilds the pane on a
      // Session switch, so the node can be replaced under us; the observer below
      // repaints only when the answer to "where do I paint" really changed.
      const paint = () => {
        if (overlayBlocking()) {
          ghostLayer.clear()
          return
        }
        const data = paintData.current
        // Only the composer holding this dock's own chip may receive a ghost. The host
        // keeps a replaced dock mounted, and `editorEl()` would hand it whatever
        // composer is first in the document — that is how one Session's tail showed up
        // in another Session's empty field.
        const mine = composerForDock(data.sessionId)
        if (typeof ghostLayer.bind === 'function' && !ghostLayer.bind(mine)) {
          ghostLayer.clear()
          // Say so once per Session instead of going quiet: a dock that cannot find
          // its composer would otherwise look exactly like "no suggestion right now".
          if (skippedFor !== data.sessionId) {
            skippedFor = data.sessionId
            report('paint-skip', { sessionId: data.sessionId, reason: 'no-composer' })
          }
          return
        }
        skippedFor = null
        let anchor = 'none'
        // The host reports the draft from its own state, and the editor keeps the
        // previous Session's text until the swap lands: believing the prop alone paints
        // the ghost over text that is still there. Read the editor too.
        const editorText = (() => {
          const editor = mine ?? editorEl()
          if (editor === null) return ''
          return typeof editor.value === 'string' ? editor.value : (editor.textContent ?? '')
        })()
        const editorEmpty = editorText.trim() === ''
        if (data.nextActive && editorEmpty) {
          anchor = 'box'
          ghostLayer.render({ inlineText: data.current, anchor: 'box' })
        } else if (data.composeActive && data.proposalIsTail && caretAtEnd()) {
          // Trim at paint time against the text that is really in the editor.
          // Between a keystroke and the render that follows it this data is one
          // draft behind, and painting it would put the character the user just
          // typed on screen a second time.
          anchor = 'caret'
          ghostLayer.render({ inlineText: followRemainder(data.fullText, editorText.replace(/\s+$/, '')), anchor: 'caret' })
        } else if (data.historyActive && caretAtEnd()) {
          anchor = 'caret'
          ghostLayer.render({ inlineText: data.proposal, anchor: 'caret' })
        } else {
          // A rewrite of existing text has no single insertion point: it is
          // previewed in the dock row and applied as a whole draft.
          ghostLayer.render({ inlineText: '' })
        }
        // Structural only: the proposal text changes on every streamed delta.
        // Keying on the text meant one POST and one log line per frame.
        const paintKey = `${data.kind}|${data.forDraft}|${anchor}`
        if (dockBooking.current.painted !== paintKey) {
          sendDock({ type: 'painted', key: paintKey })
          report('paint', {
            sessionId: data.sessionId,
            draftLength: data.draftLength,
            // The proposal is the user's own text; a length cannot leak a draft.
            detail: JSON.stringify({
              anchor,
              proposalChars: String(data.proposal).length,
              layers: layerStats().layers,
              layerSessions: layerStats().sessions.join(','),
              ...ghostLayer.debug(),
            }),
          })
        }
      }
      // A keystroke has to reach the screen in the same task that changes the row,
      // or the row and the ghost disagree for a frame about which tail they describe.
      paintData.paintNow = paint
      paint()
    const onFocusChange = () => {
      if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(paint)
      else paint()
    }
    document.addEventListener('focusin', onFocusChange, true)
    document.addEventListener('focusout', onFocusChange, true)
      if (typeof ResizeObserver !== 'function' || typeof MutationObserver !== 'function') return undefined
      let frame = null
      const schedulePaint = () => {
        if (frame !== null) return
        frame = window.requestAnimationFrame(() => {
          frame = null
          paint()
        })
      }
      // Streamed text changes the proposal without changing visibility: without
      // this subscription the ghost stopped at its first delta.
      const unsubscribe = typeof ghost.subscribe === 'function' ? ghost.subscribe(schedulePaint) : () => {}
      const resize = new ResizeObserver(schedulePaint)
      const editor = editorEl()
      if (editor !== null) {
        resize.observe(editor)
        if (editor.parentElement !== null) resize.observe(editor.parentElement)
      }
      // Only the composer can move the caret: watching the whole document woke
      // this up for every streamed token elsewhere on the page.
      const mutations = new MutationObserver(schedulePaint)
      if (editor !== null) mutations.observe(editor, { childList: true, subtree: true, characterData: true })
      // No tree observer here on purpose: the slow DOM poll below already notices a
      // rebuilt field and re-queues the request, so a second mechanism would only
      // add mutations to react to without a case of its own to prove it.
      window.addEventListener('resize', schedulePaint)
      window.addEventListener('scroll', schedulePaint, true)
      document.addEventListener('selectionchange', schedulePaint)
      return () => {
        unsubscribe()
        mutations.disconnect()
        resize.disconnect()
        window.removeEventListener('resize', schedulePaint)
        window.removeEventListener('scroll', schedulePaint, true)
        document.removeEventListener('selectionchange', schedulePaint)
        document.removeEventListener('focusin', onFocusChange, true)
        document.removeEventListener('focusout', onFocusChange, true)
        if (frame !== null) window.cancelAnimationFrame(frame)
        if (paintData.paintNow === paint) paintData.paintNow = null
        // The layer lives exactly as long as this effect: when the Session pane goes
        // away the dock is unmounted, and a layer left behind keeps painting the old
        // suggestion into whatever composer takes its place (issue #10, third report).
        ghostLayer.clear()
      }
    }, [visible, ghost, ghostLayer, sessionId])
    }

    /**
     * Shortcuts and edit events, restricted to the composer: Tab accepts, Esc dismisses,
     * arrows cycle, Ctrl+Shift+Space asks by hand. IME composition suppresses all of it.
     */
    function useComposerKeys(input) {
      const { visible, nextActive, items, ghost, ghostLayer, dismissAll, acceptRef, composing, latest, lastRequested, request, sendDock, report } = input
      const keys = input.keys ?? DEFAULT_KEYS
      const acceptKey = keys.accept ?? DEFAULT_KEYS.accept
      const dismissKey = keys.dismiss ?? DEFAULT_KEYS.dismiss
      const manualKey = keys.manual ?? DEFAULT_KEYS.manual
    // Shortcuts and edit events, restricted to the composer.
    React.useEffect(() => {
      // "The editor" used to mean whichever composer had focus. With two composers on
      // screen that made Tab in one pane accept the other pane's suggestion, and Esc
      // abort the other pane's request.
      const ownComposer = () => {
        const id = latest.current?.sessionId
        const own = id === null || id === undefined ? null : composerForDock(id)
        return own ?? editorEl()
      }
      const inOwnEditor = (node) => {
        const root = ownComposer()
        return root !== null && node !== null && node !== undefined && (root === node || root.contains(node))
      }
      // A field or dialog that is neither ours nor another pane's: the rename box, the
      // sidebar search, a dialog's buttons. Keys pressed there belong to the host —
      // treating "not in any composer" as "in ours" stole them (issue #19). Another
      // pane's composer is deliberately *not* foreign: Esc still closes this dock's
      // layer from there (issue #11).
      const inForeignControl = (node) => {
        if (node === null || node === undefined || typeof node.closest !== 'function') return false
        const field = node.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
        if (field !== null && field.closest('[data-composer-input]') === null) return true
        const dialog = node.closest('[aria-modal="true"], [role="dialog"], [role="alertdialog"]')
        if (dialog === null) return false
        const own = ownComposer()
        return own === null || !dialog.contains(own)
      }
      const onEdit = (event) => {
        // Only the composer's own IME session may suppress Tab: a composition
        // anywhere else on the page must not disarm this plugin.
        if (!inOwnEditor(event.target)) return
        if (event.type === 'compositionstart') {
          composing.current = true
          ghostLayer.clear()
        }
      }
      const onCompositionEnd = () => { composing.current = false }
      const onKeyDown = (event) => {
        if (event.defaultPrevented || composing.current || event.isComposing || event.keyCode === 229) return
        // The dismiss chord works wherever the focus is (issue #11): it only closes this
        // dock's layer, so it cannot disturb another pane or swallow that pane's keys.
        // It does yield to someone else's field or dialog (issue #19) — the user is
        // looking at that dialog, not at our grey text.
        // Every other shortcut acts only inside our own composer: a wider gate let the
        // rename box's arrows cycle our candidates and Tab accept our suggestion.
        const active = document.activeElement
        if (!inOwnEditor(active)) {
          if (!eventMatchesHotkey(event, dismissKey) || inForeignControl(active)) return
        }
        // Manual trigger: works even when automatic suggestions are off, and is the
        // only way back after Esc closed this draft (the request is explicit).
        if (eventMatchesHotkey(event, manualKey)) {
          const live = latest.current
          if (!live.enabled || live.sessionId === null) return
          event.preventDefault()
          event.stopPropagation()
          const ask = manualAsk(live.draft)
          if (ask.mode === 'compose') {
            // Claim this draft: leaving it null lets the 3000 ms safety net
            // cancel and restart the request we just started.
            lastRequested.current = requestSignature(live.draft, live.attachmentKey)
          }
          // force: the ask overrides dedupe and a stored answer; explicit: it also
          // overrides the Esc dismissal for this exact draft.
          request(ask.mode, ask.draft, true, 0, true)
          return
        }
        if (event.key === 'Enter') { dismissAll(); return }
        if (eventMatchesHotkey(event, dismissKey)) {
          // Residue is this Session's layer plus anything a dead dock left behind; a
          // live layer in another pane is that pane's, and the dismiss chord stays out
          // of its way.
          const mineSession = latest.current?.sessionId
          const residue = typeof ghostLayer.hasResidue === 'function'
            ? ghostLayer.hasResidue(mineSession ?? undefined)
            : false
          const phase = typeof ghost.getSnapshot === 'function' ? ghost.getSnapshot().phase : 'idle'
          if (closeOnEscape({ visible, residue, phase })) {
            event.preventDefault()
            event.stopPropagation()
            if (visible && latest.current.draft.trim() !== '') sendDock({ type: 'dismissed', draft: latest.current.draft })
            // With the focus outside this dock the user was not looking here; closing
            // the ghost is housekeeping, not a verdict on the suggestion.
            dismissAll({ silent: !inOwnEditor(document.activeElement) })
          }
          return
        }
        if (eventMatchesHotkey(event, acceptKey)) {
          // A Tab with nothing on screen is the browser's Tab: the focus moves and the
          // plugin did nothing. Recorded because "I pressed Tab and nothing happened"
          // is otherwise invisible in the logs (issue #12), and the count is what tells
          // us whether capture-on-accept is worth its cost.
          if (!visible) {
            report('tab-empty', { sessionId: latest.current.sessionId ?? undefined, phase: ghost.snapshot?.()?.phase ?? null })
            return
          }
          const took = acceptRef.current(true)
          if (took) {
            event.preventDefault()
            event.stopPropagation()
          } else {
            report('tab-empty', { sessionId: latest.current.sessionId ?? undefined, phase: ghost.snapshot?.()?.phase ?? null })
          }
          return
        }
        if (!visible) return
        if (nextActive && items.length > 1 && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
          event.preventDefault()
          event.stopPropagation()
          ghost.cycle(event.key === 'ArrowRight' ? 1 : -1)
        }
      }
      const editEvents = ['beforeinput', 'input', 'paste', 'drop', 'compositionstart']
      for (const type of editEvents) window.addEventListener(type, onEdit, true)
      window.addEventListener('compositionend', onCompositionEnd, true)
      window.addEventListener('keydown', onKeyDown, true)
      return () => {
        for (const type of editEvents) window.removeEventListener(type, onEdit, true)
        window.removeEventListener('compositionend', onCompositionEnd, true)
        window.removeEventListener('keydown', onKeyDown, true)
      }
    }, [visible, nextActive, items.length, ghost, ghostLayer, dismissAll, acceptKey, dismissKey, manualKey])
    }

    /**
     * The request machinery: who may ask the Host for a prediction, and how. Owns the
     * timers, the 409 backoff, the one-retry-per-draft budget and the unmount cleanup;
     * the bookkeeping refs stay with the caller, so nothing is created twice.
     */
    function useGhostRequests(input) {
      const {
        ghost, ghostLayer, latest, state, draft, enabled, composeEnabled, running, sessionId,
        dockBooking, sendDock, report, stopTimer, domDraft, refs,
      } = input
      // The caller owns every one of these: the Session effect, the typing effect and
      // the keys hook read and write them too. One object, one owner, no second copy.
      const {
        timer, lastRequested, retriedFor, composing, notLive, servedFromStore, lastCall, historyRef,
      } = refs
      const requestRef = React.useRef(null)
      const liveBlocked = () => Date.now() < notLive.current.until
      const markNotLive = () => {
        const state = notLive.current
        state.attempts = Math.min(state.attempts + 1, 6)
        const delay = Math.min(15000, 700 * 2 ** (state.attempts - 1))
        state.until = Date.now() + delay
        if (state.timer !== null) clearTimeout(state.timer)
        // Clear the claim so the safety net re-asks once the backoff expires.
        state.timer = setTimeout(() => {
          state.timer = null
          lastRequested.current = null
          const live = latest.current
          if (!live.enabled || live.running || live.manual || live.sessionId === null) return
          // The safety net only asks about non-empty drafts, so an empty composer
          // would never recover without this explicit retry.
          if (live.draftEmpty) requestRef.current?.('next', '', true)
        }, delay + 50)
      }
      const markLive = () => {
        const state = notLive.current
        if (state.timer !== null) clearTimeout(state.timer)
        state.timer = null
        state.until = 0
        state.attempts = 0
      }
  
      // A request that was just answered for the same draft is reused instead of
      // repeated, and two triggers aimed at the same draft within a moment share
      // one network call.
        // Set when the store answered: nothing may be re-sampled for that key.
      // Compose streams: deltas land as they arrive and are repainted once per frame,
      // so the ghost starts growing immediately. Split out of request().
      const composeStream = React.useCallback((live, draftNow) => {
          lastRequested.current = requestSignature(draftNow, live.attachmentKey)
          const request = ghost.newRequest(live.sessionId, draftNow, live.attachmentKey)
          const active = ghost.streamStart(request, 'compose')
          let idle = null
          let buffer = ''
          let frame = null
          const flush = () => {
            if (frame !== null) {
              if (typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(frame)
              else clearTimeout(frame)
              frame = null
            }
            if (buffer !== '') {
              const text = buffer
              buffer = ''
              ghost.streamDelta(text, request)
            }
          }
          const queue = (text) => {
            buffer += text
            if (frame !== null) return
            frame = typeof window.requestAnimationFrame === 'function'
              ? window.requestAnimationFrame(() => { frame = null; flush() })
              : setTimeout(() => { frame = null; flush() }, 16)
          }
          const bump = () => {
            if (idle !== null) clearTimeout(idle)
            idle = setTimeout(() => {
              active.abort()
              ghost.streamFail('timed out', request)
            }, live.timeoutMs || CLIENT_TIMEOUT_MS)
          }
          bump()
          streamRoute(ROUTE, { sessionId: live.sessionId, draft: draftNow, mode: 'compose', attachments: live.attachments ?? [], attachmentTotal: live.attachmentTotal ?? 0, capture: live.capture === true, beacons: beaconTally() }, active.signal, {
            start: (data) => {
              bump()
              // Keep whatever is on screen: the first delta replaces it.
              ghost.streamModeSet?.(data?.mode)
            },
            retract: (data) => {
              bump()
              flush()
              ghost.streamRetract(data?.mode === 'append' ? 'append' : 'full', request)
            },
            delta: (data) => {
              bump()
              if (typeof data?.text === 'string') queue(data.text)
            },
            final: (data) => {
              bump()
              flush()
              if (typeof data?.id !== 'undefined') ghost.noteSuggestionId(data.id, live.draft, data?.text)
              if (typeof data?.text === 'string') ghost.streamFinal(data.text, data?.mode, request)
              if (ghost.takeSuppressed?.() === true) report('suppressed', { sessionId: live.sessionId, detail: 'rewrite' })
            },
            done: (data) => {
              flush()
              markLive()
              ghost.streamDone(data ?? {}, request)
              // Most compose suggestions arrive over SSE: persist them too, or
              // only the JSON fallback would ever be reused.
              const settled = ghost.getSnapshot()
              if (settled.kind === 'compose' && settled.items.length > 0) {
                const settledDraft = settled.request !== null && settled.request !== undefined ? settled.request.draft : ''
                saveSuggestion(settled.sessionId, 'compose', settledDraft, settled.items, `${historyRef.current.items.length}`, settled.mode)
              }
            },
            error: (data) => {
              const message = typeof data?.message === 'string' ? data.message : 'stream failed'
              ghost.streamFail(message, request)
              report('compose-failed', { sessionId: live.sessionId, draftLength: draftNow.length, detail: message.slice(0, 300) })
            },
            json: (body) => {
              const items = rebaseItems(typeof body?.text === 'string' && body.text !== '' ? [body.text] : [], draftNow)
              ghost.settle(request, active, 'compose', items)
              saveSuggestion(live.sessionId, 'compose', draftNow, items, `${historyRef.current.items.length}`, typeof body?.mode === 'string' ? body.mode : '')
            },
          }).catch((error) => {
            if (active.signal.aborted) return
            // The Host has not loaded this Session yet: not a failure.
            if (error?.status === 409) {
              ghost.clear(live.sessionId ?? undefined)
              markNotLive()
              report('not-live', { sessionId: live.sessionId, detail: 'compose' })
              return
            }
            const message = error instanceof Error ? error.message : String(error)
            ghost.streamFail(message, request)
            report('compose-failed', { sessionId: live.sessionId, draftLength: draftNow.length, detail: message.slice(0, 300) })
          }).finally(() => {
            if (idle !== null) clearTimeout(idle)
            if (frame !== null) {
              if (typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(frame)
              else clearTimeout(frame)
              frame = null
            }
          })
          return
      }, [ghost])   // only refs and stable helpers are touched: a first-render capture is safe
  
      // The JSON path: one call, one settled answer. Split out of request().
      const nextJson = React.useCallback((live, draftNow, mode, kind) => {
        const request = ghost.newRequest(live.sessionId, draftNow, live.attachmentKey)
        const active = ghost.begin(request, kind)
        const deadline = setTimeout(() => {
          active.abort()
          ghost.fail(request, active, kind, 'timed out')
        }, live.timeoutMs || CLIENT_TIMEOUT_MS)
        active.signal.addEventListener('abort', () => clearTimeout(deadline), { once: true })
        Promise.resolve()
          .then(() => callRoute(ROUTE, { sessionId: live.sessionId, draft: draftNow, mode, attachments: live.attachments ?? [], attachmentTotal: live.attachmentTotal ?? 0, capture: live.capture === true, beacons: beaconTally() }, active.signal))
          .then((body) => {
            if (active.signal.aborted) return
            markLive()
            const items = mode === 'next'
              ? (Array.isArray(body?.candidates) ? body.candidates : [])
              : rebaseItems(typeof body?.text === 'string' && body.text !== '' ? [body.text] : [], draftNow)
            // "Nothing to suggest" is an answer too: a stored line from an older
            // turn must not outlive it, or the next mount would hand it back.
            if (mode === 'next' && items.length === 0) {
              // Remember that this question has no answer: the next mount must not
              // resurrect an older line from storage.
              clearSessionSuggestions(live.sessionId)
              markNoSuggestion(live.sessionId, kind, draftNow)
            }
            ghost.noteSuggestionId(body?.id, live.draft, body?.text)
            ghost.settle(request, active, kind, items)
            saveSuggestion(live.sessionId, kind, draftNow, items, `${historyRef.current.items.length}`, kind === 'next' ? 'full' : '')
          }, (error) => {
            if (active.signal.aborted) return
            if (error?.status === 409) {
              ghost.clear(live.sessionId ?? undefined)
              markNotLive()
              report('not-live', { sessionId: live.sessionId, detail: mode })
              return
            }
            const message = error instanceof Error ? error.message : String(error)
            ghost.fail(request, active, kind, message)
            report('compose-failed', { sessionId: live.sessionId, draftLength: draftNow.length, detail: `${mode}: ${message}`.slice(0, 300) })
            try { console.warn('[composer-quill] request failed:', mode, message) } catch { /* no console */ }
          })
          .finally(() => clearTimeout(deadline))
      }, [ghost])   // only refs and stable helpers are touched: a first-render capture is safe
  
      /** The draft a scheduled request is about to ask for, and until when. */
      const claim = React.useRef({ key: '', until: 0 })

      const request = React.useCallback((mode, forDraft, force = false, delayOverride = null, explicit = false) => {
        stopTimer()
        // Claim the draft now, not when the call actually starts: the safety net polls
        // on its own clock and must see the pending request even before it fires.
        const claimDraft = mode === 'next' ? '' : (forDraft || latest.current.draft)
        const claimDelay = delayOverride ?? (mode === 'next' ? NEXT_DEBOUNCE_MS : latest.current.debounceMs)
        claim.current = { key: `${mode}|${claimDraft}`, until: Date.now() + claimDelay + 400 }
        timer.current = setTimeout(() => {
          timer.current = null
          claim.current = { key: '', until: 0 }
          const live = latest.current
          // One snapshot, read once: the gates below share it, exactly as the
          // hand-written chain did (two reads could disagree mid-flight).
          const stored = ghost.getSnapshot()
          const now = Date.now()
          const verdict = gateFor({
            mode,
            forDraft,
            force,
            explicit,
            now,
            live: {
              enabled: live.enabled,
              nextEnabled: live.nextEnabled,
              composeEnabled: live.composeEnabled,
              sessionId: live.sessionId,
              running: live.running,
              draftEmpty: live.draftEmpty,
              draft: live.draft,
            },
            blockedUntil: notLive.current.until,
            served: servedFromStore.current,
            lastCall: lastCall.current,
            stored: {
              sessionId: stored.sessionId,
              kind: stored.kind,
              request: stored.request,
              phase: stored.phase,
            },
            dismissed: dockBooking.current.dismissed,
            attachmentKey: live.attachmentKey ?? '',
          })
          const draftNow = verdict.draftNow
          for (const effect of verdict.effects) {
            if (effect.type === 'report') {
              report(effect.name, { sessionId: live.sessionId, draftLength: draftNow.length, detail: effect.detail })
              continue
            }
            if (effect.type === 'mark-last-call') {
              lastCall.current = { key: verdict.key, at: now }
              continue
            }
            if (effect.type === 'reschedule') {
              timer.current = setTimeout(() => {
                timer.current = null
                request(mode, forDraft, force)
              }, effect.wait)
            }
          }
          if (verdict.verdict !== 'send') return
          const kind = mode === 'next' ? 'next' : 'compose'
  
          // Compose streams: deltas land as they arrive and are repainted once
          // per frame, so the ghost starts growing immediately.
          if (mode === 'compose') {
            composeStream(live, draftNow)
            return
          }
  
          nextJson(live, draftNow, mode, kind)
        }, delayOverride ?? (mode === 'next' ? NEXT_DEBOUNCE_MS : latest.current.debounceMs))
      }, [stopTimer, ghost, composeStream, nextJson])
      requestRef.current = request
  
      const retryTimer = React.useRef(null)
      React.useEffect(() => {
        if (!composeEnabled || running || sessionId === null) return undefined
        if (state.phase !== 'error' || state.kind !== 'compose') return undefined
        const failedFor = state.request !== null && state.request !== undefined ? state.request.draft : ''
        if (failedFor !== draft || retriedFor.current === draft) return undefined
        retriedFor.current = draft
        // The timer lives in a ref: a deps change (the store moving, the draft
        // growing) must not silently swallow the one retry this draft gets.
        if (retryTimer.current !== null) clearTimeout(retryTimer.current)
        retryTimer.current = setTimeout(() => {
          retryTimer.current = null
          request('compose', draft)
        }, 1200)
        return () => {
          if (retryTimer.current !== null) {
            clearTimeout(retryTimer.current)
            retryTimer.current = null
          }
        }
      }, [state.phase, state.kind, state.request, draft, enabled, running, sessionId, request])
      React.useEffect(() => () => {
        stopTimer()
        if (retryTimer.current !== null) clearTimeout(retryTimer.current)
        if (notLive.current.timer !== null) clearTimeout(notLive.current.timer)
        ghost.cancel()
        ghost.clear()
        ghostLayer.clear()
      }, [stopTimer, ghost, ghostLayer])
  // Safety net: read the draft straight from the DOM on a slow interval. The dock can
  // be remounted or skip a prop update while the host streams a turn.
        React.useEffect(() => {
          if (typeof window.setInterval !== 'function') return undefined
          const interval = window.setInterval(() => {
            const live = latest.current
            if (!live.composeEnabled || live.running || live.sessionId === null || live.manual) return
            if (composing.current) return
            // This dock's own composer, never "the focused one": the safety net used
            // to pick up another pane's unsent draft and ask about it as this
            // Session's draft.
            const ownComposer = composerForDock(live.sessionId)
            if (ownComposer === null) return
            const text = domDraft(ownComposer)
            if (text.trim().length < MIN_DRAFT_CHARS) return
            if (dockBooking.current.switched !== null) {
              if (text === dockBooking.current.switched) return
              sendDock({ type: 'switch-settled' })
            }
            // A debounced request for this draft is already scheduled: that is a fact,
            // not a heuristic, so the poll must not queue a second one.
            if (claimBlocksRetrigger(claim.current, text, Date.now())) {
              report('retrigger-skipped', { sessionId: live.sessionId, draftLength: text.length, detail: 'claim' })
              return
            }
            if (requestSignature(text, live.attachmentKey) === lastRequested.current) return
            if (dockBooking.current.dismissed === text) return
            const pending = ghost.getSnapshot()
            const pendingDraft = pending.request !== null && pending.request !== undefined ? pending.request.draft : ''
            if (pending.phase !== 'idle' && pendingDraft === text) return
            // The draft still sits inside the proposal on screen: the draft effect has
            // already scheduled a debounced request for it, so the safety net must not
            // fire an immediate second one (S18 measured that as a wasted call).
            if (pending.phase === 'ready' && pending.items.length > 0) {
              const shown = pending.items[pending.index] ?? ''
              if (shown.startsWith(text)) return
            }
            report('retrigger', { sessionId: live.sessionId, draftLength: text.length, detail: 'interval' })
            // request() records the draft once a call actually starts: recording it
            // here marked suppressed drafts as answered and stalled the ghost.
            request('compose', text)
          }, RETRIGGER_INTERVAL_MS)
          return () => window.clearInterval(interval)
        }, [ghost, request])

      return { request }
    }

    /** Turn boundaries and Session switches. */
    function useSessionBoundary(passed) {
      const {
        sessionId, running, nextEnabled, draftEmpty, settings, request, dismissAll, latest,
        ghost, ghostLayer, sendDock, hydrateStored, bumpHistoryEpoch, refs, stopTimer,
      } = passed
      const { previous, composing, hydratedFor, lastRequested, lastCall, retriedFor, notLive, learnedShown } = refs
        React.useEffect(() => {
          const prior = previous.current
          previous.current = { sessionId, running }
          if (prior === null) {
            if (hydrateStored('next', '')) return
            if (!running && sessionId !== null && nextEnabled && draftEmpty && settings.mode !== 'manual') request('next', '', true)
            return
          }
          if (prior.sessionId !== sessionId) {
            ghost.resetStreak()
            composing.current = false
            sendDock({ type: 'undismissed' })
            hydratedFor.current = ''
            // Claims belong to the previous Session: with them in place the first
            // draft here would be skipped as "already requested".
            lastRequested.current = null
            lastCall.current = { key: '', at: 0 }
            // A fresh Session gets a fresh retry budget: a backoff from the previous
            // Session must not silence this one.
            retriedFor.current = null
            notLive.current = { until: 0, attempts: 0, timer: notLive.current.timer }
            sendDock({ type: 'cleared' })
            // The composer still carries the previous Session's draft until the
            // host swaps it: never ask for a proposal on someone else's text.
            sendDock({ type: 'switch-started', draft: latest.current.draft })
            // Hydrate first, while the store is untouched: coming back to a Session
            // whose conversation has not moved is not a new question, and asking the
            // model again would show "补写中…" for something already known.
            const wantNext = !running && sessionId !== null && nextEnabled && draftEmpty && settings.mode !== 'manual'
            const hydrated = wantNext ? hydrateStored('next', '') : false
            report('dock-decision', { sessionId, detail: `switch want=${wantNext} hydrated=${hydrated}` })
            if (wantNext && hydrated) {
              // A stored suggestion answers this Session, but the previous Session's
              // request and debounce timer must still stop: their results would otherwise
              // land on the composer that now shows a different conversation.
              stopTimer()
              ghost.cancel()
              ghostLayer.clear()
              return
            }
            dismissAll({ anySession: true })
            if (!running && sessionId !== null && nextEnabled && draftEmpty && settings.mode !== 'manual') {
              // Nothing stored: this Session genuinely has no answer yet.
              const shown = ghost.getSnapshot()
              const alreadyShown = shown.sessionId === sessionId && shown.items.length > 0
              if (!alreadyShown) request('next', '', true)
            }
            return
          }
          if (prior.running && !running) {
            bumpEpoch(sessionId)
            // A finished turn adds messages this Session's history did not have.
            bumpHistoryEpoch()
            // New turn, new transcript: stored suggestions for it are stale.
            clearSessionSuggestions(sessionId)
            // A retry that was armed for a failed draft is obsolete now.
            retriedFor.current = null
            if (nextEnabled && draftEmpty && settings.mode !== 'manual') {
              if (!hydrateStored('next', '')) request('next', '', true)
            }
          }
          if (running) {
            const shown = learnedShown.current
            if (shown !== null && shown.consumed !== true && Date.now() - shown.at < 120_000) {
              shown.consumed = true
              recordOutcome(shown.features, false)
              ghost.noteIgnored()
              // `ignored` was the missing half of the measurement: an accepted row
              // existed, but a suggestion that was shown and then walked away from
              // left no trace, so the denominator was invisible.
              if (latest.current.capture === true && typeof report === 'function') {
                report('ignored', { sessionId: latest.current.sessionId, id: ghost.suggestionId(), reason: 'turn-started' })
              }
            }
            // A turn started: stop any in-flight request and hide the ghost, but
            // keep the proposal. The row is hidden by `running` anyway, and keeping
            // it means a suggestion is already on screen the instant the turn ends
            // instead of after another model round trip.
            ghost.cancel()
            ghostLayer.clear()
          }
        }, [sessionId, running, nextEnabled, draftEmpty, request, dismissAll])
    }

    /** Typing drives the compose request: debounced on the settled draft. */
    function useTypingRequest(passed) {
      const {
        draft, composeEnabled, sessionId, running, settings, state, dockBooking, sendDock, attachmentKey, latest,
        ghost, hydrateStored, report, request, composing, refs,
      } = passed
      const { lastRequested } = refs
      // The draft alone is not the question: the same sentence with a picture
      // attached asks something else. Every "already asked" test below uses this.
      const signature = requestSignature(draft, attachmentKey)
      // What the composer held when this hook last looked. The Session effect asks
      // on mount; only a later change is a new question.
      const seenAttachmentKey = React.useRef(attachmentKey)
      React.useEffect(() => {
        const prior = seenAttachmentKey.current
        seenAttachmentKey.current = attachmentKey
        if (!nextAskForAttachments({ priorKey: prior, attachmentKey, live: latest.current })) return
        // Candidates on screen were written for the old contents of the composer.
        ghost.clear(latest.current.sessionId ?? undefined)
        request('next', '', true)
      }, [attachmentKey, ghost, request])
      // The attachments the request in flight was sent with. A different set means
      // its answer was written without them, so it can no longer apply.
      const askedKey = signatureAttachmentKey(lastRequested.current)
      const sameAttachments = askedKey === (attachmentKey ?? '')
        React.useEffect(() => {
          if (draft.trim() !== '') sendDock({ type: 'typed' })
          // A suggestion the user typed past never became accepted or dismissed; with
          // no record of it the funnel shows silence, indistinguishable from a closed
          // window. Report it once, and only once the text has left that draft.
          if (latest.current.capture === true && ghost.typedOver(draft)) {
            report('ignored', {
              sessionId: latest.current.sessionId ?? undefined,
              id: ghost.suggestionId(),
              reason: 'typed-over',
            })
          }
          if (!composeEnabled || sessionId === null || running || settings.mode === 'manual') return
          if (draft.trim().length < MIN_DRAFT_CHARS) {
            // Only this Session's compose answer may be dropped here: right after a switch
            // the store still describes the Session we left, and clearing on that view
            // wiped the suggestion that had just been hydrated for this one.
            if (ownsCompose(state, sessionId)) ghost.clear(sessionId)
            // Clearing the composer (after accepting, or by hand) must re-arm the
            // next-message prediction instead of leaving the composer silent.
            if (draft === '' && dockBooking.current.hadDraft) {
              sendDock({ type: 'cleared' })
              sendDock({ type: 'undismissed' })
              lastRequested.current = null
              // Drop the accepted proposal before asking for a fresh prediction.
              ghost.clear(sessionId)
              // This effect runs before the Session-switch effect, so on a switch the
              // "draft became empty" case fires first: consult the store before
              // spending a call, or switching Sessions re-samples everything.
              if (!hydrateStored('next', '')) request('next', '', true)
            }
            return
          }
          if (dockBooking.current.dismissed === draft) return
          // Right after an accept the draft is exactly what was just applied: it was
          // already answered, so do not pay for another model call on it. Any other
          // text is a new draft and must be requested.
          if (lastRequested.current === signature) return
          if (dockBooking.current.switched !== null) {
            if (draft === dockBooking.current.switched) return
            sendDock({ type: 'switch-settled' })
          }
          if (composing.current) return
          // A response for an older draft is already useless: drop it now instead
          // of letting it land after the new request starts.
          // Cancelling is only right when the reply can no longer apply. A draft that
          // merely grew (the usual case while typing) keeps the in-flight request
          // alive: its tail still continues this text, and cancelling meant the user
          // saw no suggestion at all until they stopped typing.
          const inFlightFor = state.requested
          const stillApplies = sameAttachments
            && typeof inFlightFor === 'string' && inFlightFor !== '' && draft.startsWith(inFlightFor)
          if (state.phase === 'loading' && inFlightFor !== null && inFlightFor !== draft && !stillApplies) ghost.cancel()
          // Attachments changed after something was already asked: that answer was
          // written without them, so drop it rather than show a guess. A settled
          // reply has to leave the screen too — cancel() only stops a stream.
          if (!sameAttachments && lastRequested.current !== null) {
            ghost.cancel()
            if (ownsCompose(state, sessionId)) ghost.clear(sessionId)
          }
            // Not claimed here: request() records the draft only when a call really
            // starts. Marking a suppressed draft as answered stalled the ghost — the
            // retrigger then skipped it forever.
          // The draft still lies inside the proposal already on screen: keep using
          // its tail and wait much longer before paying for a new call.
          const stored = ghost.getSnapshot()
          const storedText = stored.sessionId === sessionId && stored.kind === 'compose' && stored.items.length > 0
            ? stored.items[stored.index] ?? ''
            : ''
          // Candidates cover the draft that produced them; a store that has moved
          // on to a longer draft still holds the older ones.
          const itemsFrom = stored.itemsRequest !== null && stored.itemsRequest !== undefined
            ? stored.itemsRequest
            : (stored.request !== null && stored.request !== undefined ? stored.request : null)
          const storedDraft = itemsFrom !== null ? itemsFrom.draft : ''
          const covered = sameAttachments
            && storedText !== ''
            && storedDraft !== draft
            && draft.replace(/\s+$/, '').startsWith(storedDraft.replace(/\s+$/, ''))
            && followRemainder(storedText, draft.replace(/\s+$/, '')) !== ''
          if (covered && dockBooking.current.covered !== draft) {
            sendDock({ type: 'covered', draft })
            report('covered', { sessionId, draftLength: draft.length, detail: 'prefix-extension' })
          }
          if (!covered) sendDock({ type: 'not-covered' })
          // A stored answer for this exact draft is better than a fresh call — but
          // only when nothing is attached: suggestions saved earlier carry no
          // attachment context, and replaying one would hide the picture again.
          if (attachmentKey === '' && hydrateStored('compose', draft)) return
          request('compose', draft, false, covered ? COVERED_DEBOUNCE_MS : undefined)
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [draft, attachmentKey, composeEnabled, sessionId, running])
    }

    /** One diagnostic line at mount: which props arrived, and whether the Session exists. */
    function useMountBeacon(passed) {
      const { beaconSent, sessionId, session, report, running, draft, props, inputActions, input } = passed
          if (beaconSent.current) return
          beaconSent.current = true
          if (sessionId === null) {
            try { console.warn('[composer-quill] composer dock has no Session identity; keys =', Object.keys(session ?? {}).join(',')) } catch { /* no console */ }
          }
          report('dock', {
            sessionId,
            hasSession: session !== undefined && session !== null,
            running,
            draftLength: draft.length,
            keys: Object.keys(session ?? {}).join(','),
            detail: JSON.stringify({
              ghost: props.ghost !== undefined,
              config: props.config !== undefined,
              inputActions: inputActions !== undefined && inputActions !== null,
              input: input !== undefined && input !== null,
            }),
          })
          // eslint-disable-next-line react-hooks/exhaustive-deps
    }

