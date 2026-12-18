export const PRICE_CHECK_OVERLAY_CLOSE_REASONS = Object.freeze({
  USER_DISMISS: 'user-dismiss',
  POINTER_LEAVE: 'pointer-leave',
  BLUR: 'blur',
  EXTERNAL_ACTION: 'external-action',
  SYSTEM: 'system'
})

const RESTORE_GAME_FOCUS_REASONS = new Set([
  PRICE_CHECK_OVERLAY_CLOSE_REASONS.USER_DISMISS,
  PRICE_CHECK_OVERLAY_CLOSE_REASONS.POINTER_LEAVE
])

export function shouldRestoreGameFocus(reason) {
  return RESTORE_GAME_FOCUS_REASONS.has(reason)
}

export class PriceCheckOverlayFocusSession {
  constructor() {
    this.reset()
  }

  reset() {
    this.round = null
  }

  begin() {
    this.round = { shown: false, externalAction: false, closed: false }
  }

  markShown() {
    if (this.round && !this.round.closed) this.round.shown = true
  }

  preserveForExternalAction() {
    if (this.round) this.round.externalAction = true
  }

  consumeRestoreRequest(reason) {
    const round = this.round
    if (!round || round.closed) return false
    // 首次关闭即结束本轮，即使该原因不需要归还焦点。
    round.closed = true
    return round.shown && !round.externalAction && shouldRestoreGameFocus(reason)
  }
}
