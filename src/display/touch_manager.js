/* Copyright 2024 Mozilla Foundation
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { OutputScale, stopEvent } from "./display_utils.js";

// [minerva] Typed, so that the generated declarations accept the callbacks.
/**
 * @typedef {Object} TouchManagerOptions
 * @property {HTMLElement|Window} container - The element whose two-finger
 *   touches are pinches.
 * @property {function(): boolean} [isPinchingDisabled] - While it returns
 *   `true`, touches are ignored.
 * @property {function(): boolean} [isPinchingStopped] - While it returns
 *   `true`, two-finger touches are swallowed but don't pinch.
 * @property {function(): void} [onPinchStart] - Called when a second finger
 *   touches the container.
 * @property {function(Array<number>, number, number, Array<number>): void}
 *   [onPinching] - Called as the fingers move, with the midpoint between them
 *   in screen coordinates, the previous and the current distance between them
 *   (their ratio is the zoom factor since the previous call), and ([minerva])
 *   the midpoint in client coordinates (`[clientX, clientY]`, the point to
 *   zoom around).
 * @property {function(): void} [onPinchEnd] - Called when fewer than two
 *   fingers are left (or, [minerva], when a new touch starts after the end of
 *   a pinch was lost).
 * @property {AbortSignal} [signal] - Removes the listeners when aborted, as
 *   `destroy()` does. ([minerva] Optional: upstream threw without it.)
 * @property {boolean} [allowTwoFingerPan] - ([minerva] local option.) Leave
 *   two-finger touches to the browser until they're a pinch (past the
 *   threshold), so that it can scroll with them: they're only cancelled from
 *   then on, as far as they still can be (once the browser scrolls, its touch
 *   moves can't be). Only for a page whose own pinch-zoom is off anyway (e.g.
 *   `user-scalable=no`, honoured on mobile), as the browser may start one
 *   too. The default value is `false`: every two-finger touch is cancelled.
 */

class TouchManager {
  #container;

  #isPinching = false;

  #isPinchingStopped = null;

  #isPinchingDisabled;

  #onPinchStart;

  #onPinching;

  #onPinchEnd;

  #pointerDownAC = null;

  #signal;

  #touchInfo = null;

  #touchManagerAC;

  #touchMoveAC = null;

  #allowTwoFingerPan = false; // [minerva] See the `allowTwoFingerPan` option.

  /**
   * @param {TouchManagerOptions} options
   */
  constructor({
    container,
    isPinchingDisabled = null,
    isPinchingStopped = null,
    onPinchStart = null,
    onPinching = null,
    onPinchEnd = null,
    signal,
    allowTwoFingerPan = false, // [minerva]
  }) {
    this.#container = container;
    this.#isPinchingStopped = isPinchingStopped;
    this.#isPinchingDisabled = isPinchingDisabled;
    this.#onPinchStart = onPinchStart;
    this.#onPinching = onPinching;
    this.#onPinchEnd = onPinchEnd;
    this.#allowTwoFingerPan = allowTwoFingerPan === true; // [minerva]
    this.#touchManagerAC = new AbortController();
    // [minerva] `signal` is optional (`AbortSignal.any()` rejects `undefined`).
    this.#signal = AbortSignal.any(
      [signal, this.#touchManagerAC.signal].filter(Boolean)
    );

    container.addEventListener("touchstart", this.#onTouchStart.bind(this), {
      passive: false,
      signal: this.#signal,
    });
  }

  /**
   * NOTE: Don't shadow this value since `devicePixelRatio` may change if the
   * window resolution changes, e.g. if the viewer is moved to another monitor.
   */
  get MIN_TOUCH_DISTANCE_TO_PINCH() {
    // The 35 is coming from:
    //  https://searchfox.org/mozilla-central/source/gfx/layers/apz/src/GestureEventListener.cpp#36
    //
    // The properties TouchEvent::screenX/Y are in screen CSS pixels:
    //  https://developer.mozilla.org/en-US/docs/Web/API/Touch/screenX#examples
    // MIN_TOUCH_DISTANCE_TO_PINCH is in CSS pixels.
    return 35 / OutputScale.pixelRatio;
  }

  #onTouchStart(evt) {
    // [minerva] A pinch still open while a single finger touches down lost its
    // end: the touch events of a touch go to its target even once that's
    // removed from the document, where they no longer bubble up to the
    // container (e.g. a node replaced while the pages were zoomed). End it now,
    // or the listeners below would keep swallowing every pointer event in the
    // container until another pinch ended (see also #19793).
    if (this.#touchMoveAC && evt.touches.length === 1) {
      this.#touchMoveAC.abort();
      this.#touchMoveAC = null;
      this.#touchInfo = null;
      this.#isPinching = false;
      this.#onPinchEnd?.();
    }
    if (this.#isPinchingDisabled?.()) {
      return;
    }

    if (evt.touches.length === 1) {
      if (this.#pointerDownAC) {
        return;
      }
      const pointerDownAC = (this.#pointerDownAC = new AbortController());
      const signal = AbortSignal.any([this.#signal, pointerDownAC.signal]);
      const container = this.#container;

      // We want to have the events at the capture phase to make sure we can
      // cancel them.
      const opts = { capture: true, signal, passive: false };
      const cancelPointerDown = e => {
        if (e.pointerType === "touch") {
          this.#pointerDownAC?.abort();
          this.#pointerDownAC = null;
        }
      };
      container.addEventListener(
        "pointerdown",
        e => {
          if (e.pointerType === "touch") {
            // This is the second finger so we don't want it select something
            // or whatever.
            stopEvent(e);
            cancelPointerDown(e);
          }
        },
        opts
      );
      container.addEventListener("pointerup", cancelPointerDown, opts);
      container.addEventListener("pointercancel", cancelPointerDown, opts);
      return;
    }

    if (!this.#touchMoveAC) {
      this.#touchMoveAC = new AbortController();
      const signal = AbortSignal.any([this.#signal, this.#touchMoveAC.signal]);
      const container = this.#container;

      const opt = { signal, capture: false, passive: false };
      container.addEventListener(
        "touchmove",
        this.#onTouchMove.bind(this),
        opt
      );
      const onTouchEnd = this.#onTouchEnd.bind(this);
      container.addEventListener("touchend", onTouchEnd, opt);
      container.addEventListener("touchcancel", onTouchEnd, opt);

      opt.capture = true;
      container.addEventListener("pointerdown", stopEvent, opt);
      container.addEventListener("pointermove", stopEvent, opt);
      container.addEventListener("pointercancel", stopEvent, opt);
      container.addEventListener("pointerup", stopEvent, opt);
      this.#onPinchStart?.();
    }

    // [minerva] See the `allowTwoFingerPan` option: not cancelled then.
    if (this.#allowTwoFingerPan) {
      evt.stopPropagation();
    } else {
      stopEvent(evt);
    }

    if (evt.touches.length !== 2 || this.#isPinchingStopped?.()) {
      this.#touchInfo = null;
      return;
    }

    let [touch0, touch1] = evt.touches;
    if (touch0.identifier > touch1.identifier) {
      [touch0, touch1] = [touch1, touch0];
    }
    this.#touchInfo = {
      touch0X: touch0.screenX,
      touch0Y: touch0.screenY,
      touch1X: touch1.screenX,
      touch1Y: touch1.screenY,
    };
  }

  #onTouchMove(evt) {
    if (!this.#touchInfo || evt.touches.length !== 2) {
      return;
    }

    // [minerva] See the `allowTwoFingerPan` option: cancelled below, once it's
    // a pinch.
    if (this.#allowTwoFingerPan) {
      evt.stopPropagation();
    } else {
      stopEvent(evt);
    }

    let [touch0, touch1] = evt.touches;
    if (touch0.identifier > touch1.identifier) {
      [touch0, touch1] = [touch1, touch0];
    }
    const { screenX: screen0X, screenY: screen0Y } = touch0;
    const { screenX: screen1X, screenY: screen1Y } = touch1;
    const touchInfo = this.#touchInfo;
    const {
      touch0X: pTouch0X,
      touch0Y: pTouch0Y,
      touch1X: pTouch1X,
      touch1Y: pTouch1Y,
    } = touchInfo;

    const prevGapX = pTouch1X - pTouch0X;
    const prevGapY = pTouch1Y - pTouch0Y;
    const currGapX = screen1X - screen0X;
    const currGapY = screen1Y - screen0Y;

    const distance = Math.hypot(currGapX, currGapY) || 1;
    const pDistance = Math.hypot(prevGapX, prevGapY) || 1;
    if (
      !this.#isPinching &&
      // [minerva] The instance getter: upstream read an (undefined) static
      // property, so the threshold never applied.
      Math.abs(pDistance - distance) <= this.MIN_TOUCH_DISTANCE_TO_PINCH
    ) {
      return;
    }
    // [minerva] See the `allowTwoFingerPan` option. (Cancelling a move that
    // can't be, once the browser scrolls, only logs a warning in Chrome.)
    if (this.#allowTwoFingerPan && evt.cancelable) {
      evt.preventDefault();
    }

    touchInfo.touch0X = screen0X;
    touchInfo.touch0Y = screen0Y;
    touchInfo.touch1X = screen1X;
    touchInfo.touch1Y = screen1Y;

    if (!this.#isPinching) {
      // Start pinching.
      this.#isPinching = true;

      // We return here else the first pinch is a bit too much
      return;
    }

    const origin = [(screen0X + screen1X) / 2, (screen0Y + screen1Y) / 2];
    // [minerva] Also in client coordinates: the screen ones only match the
    // page's in a window at the top-left of the screen (and unzoomed).
    const clientOrigin = [
      (touch0.clientX + touch1.clientX) / 2,
      (touch0.clientY + touch1.clientY) / 2,
    ];
    this.#onPinching?.(origin, pDistance, distance, clientOrigin);
  }

  #onTouchEnd(evt) {
    if (evt.touches.length >= 2) {
      return;
    }
    // #touchMoveAC shouldn't be null but it seems that irl it can (see #19793).
    if (this.#touchMoveAC) {
      this.#touchMoveAC.abort();
      this.#touchMoveAC = null;
      this.#onPinchEnd?.();
    }

    if (!this.#touchInfo) {
      return;
    }
    // [minerva] Not cancelled in vain: once the browser scrolls (see the
    // `allowTwoFingerPan` option), it can't be, and Chrome logs a warning.
    if (evt.cancelable) {
      stopEvent(evt);
    } else {
      evt.stopPropagation();
    }
    this.#touchInfo = null;
    this.#isPinching = false;
  }

  destroy() {
    this.#touchManagerAC?.abort();
    this.#touchManagerAC = null;
    this.#pointerDownAC?.abort();
    this.#pointerDownAC = null;
  }
}

export { TouchManager };
