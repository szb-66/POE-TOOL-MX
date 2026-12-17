import { setWindowVisibilityImmediately } from '../window/transitions.js'

export class PriceCheckOverlayPresentation {
  constructor(window, { commandLine = null } = {}) {
    this.window = window
    this.commandLine = commandLine
    this.generation = 0
    this.primed = false
    this.visible = false
    this.interactive = false
    this.destroyed = false
  }

  prime() {
    if (this.destroyed || this.primed) return false
    this.window.setOpacity(0)
    this.window.setIgnoreMouseEvents(true)
    this.window.setFocusable(false)
    setWindowVisibilityImmediately(this.window, true, this.commandLine)
    this.primed = true
    this.visible = true
    return true
  }

  finishPrime() {
    if (this.destroyed || !this.primed || this.interactive || !this.visible) return false
    this.window.setOpacity(0)
    this.window.setIgnoreMouseEvents(true)
    this.window.setFocusable(false)
    setWindowVisibilityImmediately(this.window, false, this.commandLine)
    this.visible = false
    return true
  }

  isNativeVisible() {
    if (this.destroyed) return false
    if (typeof this.window?.isVisible === 'function') {
      return Boolean(this.window.isVisible())
    }
    return this.visible
  }

  syncHidden() {
    if (this.destroyed) return false
    this.visible = false
    this.interactive = false
    return true
  }

  beginDisplay({ focus = true } = {}) {
    if (this.visible && !this.isNativeVisible()) {
      this.visible = false
      this.interactive = false
    }
    if (!focus) {
      this.window.setFocusable(false)
      this.window.setIgnoreMouseEvents(true)
      this.interactive = false
    }
    this.generation += 1
    return {
      generation: this.generation,
      needsReveal: !(this.interactive && this.visible && this.isNativeVisible())
    }
  }

  reveal(generation, { focus = true } = {}) {
    if (this.destroyed || generation !== this.generation) return false
    const nativelyVisible = this.isNativeVisible()
    if (!nativelyVisible) {
      this.visible = false
    }
    if (this.interactive && focus && this.visible && nativelyVisible) {
      this.window.setAlwaysOnTop?.(true, 'screen-saver')
      return true
    }
    this.window.setFocusable(focus)
    this.window.setIgnoreMouseEvents(!focus)
    this.window.setOpacity(1)
    this.window.setAlwaysOnTop?.(true, 'screen-saver')
    if (!this.visible || !nativelyVisible) {
      setWindowVisibilityImmediately(this.window, true, this.commandLine)
      this.visible = true
    }
    if (focus) this.window.focus()
    this.interactive = focus
    return true
  }

  park() {
    if (this.destroyed) return false
    this.generation += 1
    this.interactive = false
    this.window.setOpacity(0)
    this.window.setIgnoreMouseEvents(true)
    this.window.setFocusable(false)
    if (this.visible || this.window.isVisible?.()) {
      setWindowVisibilityImmediately(this.window, false, this.commandLine)
      this.visible = false
    }
    return true
  }

  isInteractive() {
    return this.interactive && !this.destroyed
  }

  isVisible() {
    return this.visible && this.isNativeVisible() && !this.destroyed
  }

  destroy() {
    if (this.destroyed) return false
    this.generation += 1
    this.destroyed = true
    this.visible = false
    this.interactive = false
    this.window.destroy()
    return true
  }
}
