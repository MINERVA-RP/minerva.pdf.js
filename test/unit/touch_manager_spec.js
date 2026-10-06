/* Copyright 2026 Mozilla Foundation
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

// [minerva] Local spec: the `TouchManager` fixes (the pinch threshold, the
// client-space origin, the optional `signal`, and a pinch whose `touchend` was
// lost) and the `allowTwoFingerPan` option. The container is a plain
// `EventTarget`, so this also runs in Node.js; the events are dispatched to it
// directly, as if they had bubbled up.

import { TouchManager } from "../../src/display/touch_manager.js";

describe("TouchManager", function () {
  class TestEvent extends Event {
    preventDefaultCalls = 0;

    constructor(type, { cancelable = true, ...props } = {}) {
      super(type, { cancelable });
      Object.assign(this, props);
    }

    preventDefault() {
      this.preventDefaultCalls++;
      super.preventDefault();
    }
  }

  // The window is at (1000, 500) on the screen.
  const SCREEN_OFFSET = [1000, 500];

  function touch(identifier, clientX, clientY) {
    return {
      identifier,
      clientX,
      clientY,
      screenX: clientX + SCREEN_OFFSET[0],
      screenY: clientY + SCREEN_OFFSET[1],
    };
  }

  function setUp(options = {}) {
    const container = new EventTarget();
    const calls = [];
    const manager = new TouchManager({
      container,
      onPinchStart: () => calls.push(["start"]),
      onPinching: (...args) => calls.push(["pinching", ...args]),
      onPinchEnd: () => calls.push(["end"]),
      ...options,
    });
    const dispatch = (type, props) => {
      const evt = new TestEvent(type, props);
      container.dispatchEvent(evt);
      return evt;
    };
    // Two fingers down, `distance` apart horizontally, centred on (300, 200).
    const pinchStart = distance => {
      dispatch("pointerdown", { pointerType: "touch" });
      dispatch("touchstart", { touches: [touch(0, 300 - distance / 2, 200)] });
      dispatch("pointerdown", { pointerType: "touch" });
      return dispatch("touchstart", {
        touches: [
          touch(0, 300 - distance / 2, 200),
          touch(1, 300 + distance / 2, 200),
        ],
      });
    };
    const pinchMove = (distance, [x, y] = [300, 200], cancelable = true) =>
      dispatch("touchmove", {
        cancelable,
        touches: [touch(0, x - distance / 2, y), touch(1, x + distance / 2, y)],
      });
    return { manager, calls, dispatch, pinchStart, pinchMove };
  }

  it("works without a signal, until destroyed", function () {
    const { manager, calls, pinchStart } = setUp();
    pinchStart(100);
    expect(calls).toEqual([["start"]]);

    manager.destroy();
    pinchStart(100);
    expect(calls).toEqual([["start"]]);
  });

  it("is removed when its signal is aborted", function () {
    const ac = new AbortController();
    const { calls, pinchStart } = setUp({ signal: ac.signal });
    ac.abort();
    pinchStart(100);
    expect(calls).toEqual([]);
  });

  it("doesn't pinch until the fingers' distance changed by more than the threshold", function () {
    const { manager, calls, pinchStart, pinchMove } = setUp();
    const threshold = manager.MIN_TOUCH_DISTANCE_TO_PINCH;
    expect(threshold).toBeGreaterThan(0);

    pinchStart(100);
    // Two fingers moving together, or nearly: a pan, not a pinch.
    pinchMove(100 + threshold / 2, [320, 240]);
    pinchMove(100 + threshold, [340, 260]);
    pinchMove(100 - threshold, [360, 280]);
    expect(calls).toEqual([["start"]]);

    // Past the threshold, the pinch starts (the first move only sets it off)...
    pinchMove(100 + threshold + 10);
    expect(calls).toEqual([["start"]]);
    // ... then every move zooms.
    pinchMove(150 + threshold);
    expect(calls.length).toEqual(2);
    expect(calls[1][0]).toEqual("pinching");
  });

  it("reports the midpoint in client coordinates too", function () {
    const { calls, pinchStart, pinchMove } = setUp();
    pinchStart(100);
    pinchMove(200);
    pinchMove(300, [320, 180]);

    expect(calls.at(-1)).toEqual([
      "pinching",
      [320 + SCREEN_OFFSET[0], 180 + SCREEN_OFFSET[1]], // Screen coordinates.
      200,
      300,
      [320, 180],
    ]);
  });

  it("ends a pinch once, when fewer than two fingers are left", function () {
    const { calls, dispatch, pinchStart, pinchMove } = setUp();
    pinchStart(100);
    pinchMove(200);
    dispatch("touchend", { touches: [touch(0, 250, 200)] });
    dispatch("touchend", { touches: [] });
    expect(calls).toEqual([["start"], ["end"]]);
  });

  it("ends a pinch whose touchend was lost when a new touch starts, so that taps work again", function () {
    const { calls, dispatch, pinchStart, pinchMove } = setUp();
    pinchStart(100);
    pinchMove(200);
    // The touched node was removed from the document meanwhile: the touchend
    // events never bubble up to the container.

    // A tap: the pinch's capture listeners still stop its pointerdown, which
    // comes before its touchstart...
    expect(dispatch("pointerdown", { pointerType: "touch" }).defaultPrevented)
      .withContext("pointerdown")
      .toEqual(true);
    dispatch("touchstart", { touches: [touch(0, 50, 50)] });
    // ... which ends the pinch (upstream waited for another pinch to end).
    expect(calls).toEqual([["start"], ["end"]]);
    expect(dispatch("pointerup", { pointerType: "touch" }).defaultPrevented)
      .withContext("pointerup")
      .toEqual(false);
    dispatch("touchend", { touches: [] });

    // The next tap goes through untouched.
    expect(dispatch("pointerdown", { pointerType: "touch" }).defaultPrevented)
      .withContext("next pointerdown")
      .toEqual(false);
    dispatch("touchstart", { touches: [touch(0, 60, 60)] });
    expect(dispatch("pointerup", { pointerType: "touch" }).defaultPrevented)
      .withContext("next pointerup")
      .toEqual(false);
    expect(calls).toEqual([["start"], ["end"]]);
  });

  it("cancels every two-finger touch by default", function () {
    const { pinchStart, pinchMove } = setUp();
    expect(pinchStart(100).defaultPrevented)
      .withContext("touchstart")
      .toEqual(true);
    expect(pinchMove(100, [320, 240]).defaultPrevented)
      .withContext("pan")
      .toEqual(true);
  });

  it("leaves two-finger pans to the browser with allowTwoFingerPan", function () {
    const { manager, calls, dispatch, pinchStart, pinchMove } = setUp({
      allowTwoFingerPan: true,
    });
    const threshold = manager.MIN_TOUCH_DISTANCE_TO_PINCH;
    // Not cancelled until it's a pinch, so that the browser can scroll.
    expect(pinchStart(100).defaultPrevented)
      .withContext("touchstart")
      .toEqual(false);
    expect(pinchMove(100 + threshold / 2, [320, 240]).defaultPrevented)
      .withContext("pan")
      .toEqual(false);
    expect(calls).toEqual([["start"]]);

    // A pinch: cancelled from the move that sets it off.
    expect(pinchMove(100 + threshold + 10).defaultPrevented)
      .withContext("pinch start")
      .toEqual(true);
    expect(pinchMove(150 + threshold).defaultPrevented)
      .withContext("pinch")
      .toEqual(true);
    // A move the browser already scrolls with can't be: it still zooms, and
    // isn't cancelled in vain (Chrome would log a warning).
    const uncancelable = pinchMove(200 + threshold, [300, 200], false);
    expect(uncancelable.preventDefaultCalls).toEqual(0);
    // Its touchend neither.
    const touchEnd = dispatch("touchend", { cancelable: false, touches: [] });
    expect(touchEnd.preventDefaultCalls).toEqual(0);
    expect(calls.map(([name]) => name)).toEqual([
      "start",
      "pinching",
      "pinching",
      "end",
    ]);
  });
});
