/* Copyright 2012 Mozilla Foundation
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

/** @typedef {import("./pdf_viewer").PDFViewer} PDFViewer */
// eslint-disable-next-line max-len
/** @typedef {import("./pdf_thumbnail_viewer").PDFThumbnailViewer} PDFThumbnailViewer */
/** @typedef {import("./renderable_view").RenderableView} RenderableView */

/**
 * [minerva] How many views `PDFRenderingQueue.getHighestPriority` renders
 * around the visible ones, see its `preRender` parameter.
 * @typedef {object} PreRenderPages
 * @property {number} lead - The number of views after the visible ones, in the
 *   scroll direction.
 * @property {number} trail - The number of views before the visible ones.
 */

import { RenderingCancelledException } from "pdfjs-lib";
import { RenderingStates } from "./renderable_view.js";

const CLEANUP_TIMEOUT = 30000;

/**
 * Controls rendering of the views for pages and thumbnails.
 */
class PDFRenderingQueue {
  #highestPriorityPage = null;

  #idleTimeout = null;

  #pdfThumbnailViewer = null;

  #pdfViewer = null;

  isThumbnailViewEnabled = false;

  /**
   * Called once nothing has needed rendering for `idleTimeout` milliseconds,
   * e.g. to release cached resources (see `PDFDocumentProxy.cleanup`).
   * ([minerva] JSDoc added, so the generated type isn't just `null`.)
   * @type {Function|null}
   */
  onIdle = null;

  printing = false;

  /**
   * [minerva] How long rendering must have been idle before `onIdle` is
   * called, in milliseconds. The default value is 30 seconds.
   * @type {number}
   */
  idleTimeout = CLEANUP_TIMEOUT;

  // [minerva] Set by `destroy()`.
  #destroyed = false;

  constructor() {
    if (typeof PDFJSDev === "undefined" || PDFJSDev.test("GENERIC")) {
      Object.defineProperty(this, "hasViewer", {
        value: () => !!this.#pdfViewer,
      });
    }
  }

  /**
   * @param {PDFViewer} pdfViewer
   */
  setViewer(pdfViewer) {
    this.#pdfViewer = pdfViewer;
  }

  /**
   * @param {PDFThumbnailViewer} pdfThumbnailViewer
   */
  setThumbnailViewer(pdfThumbnailViewer) {
    this.#pdfThumbnailViewer = pdfThumbnailViewer;
  }

  /**
   * @param {RenderableView} view
   * @returns {boolean}
   */
  isHighestPriority(view) {
    return this.#highestPriorityPage === view.renderingId;
  }

  /**
   * [minerva] Makes the view being rendered, if any, stop at its next step: it
   * goes to `RenderingStates.PAUSED`, keeping what it has drawn, and carries on
   * from there once `renderView()` picks it again.
   */
  pause() {
    this.#highestPriorityPage = null;
  }

  /**
   * @param {object} currentlyVisiblePages
   */
  renderHighestPriority(currentlyVisiblePages) {
    if (this.#idleTimeout) {
      clearTimeout(this.#idleTimeout);
      this.#idleTimeout = null;
    }
    if (this.#destroyed) {
      // [minerva] e.g. the `finally` of a render that `destroy()` cancelled.
      return;
    }

    // Pages have a higher priority than thumbnails, so check them first.
    if (this.#pdfViewer.forceRendering(currentlyVisiblePages)) {
      return;
    }
    // No pages needed rendering, so check thumbnails.
    if (
      this.isThumbnailViewEnabled &&
      this.#pdfThumbnailViewer?.forceRendering()
    ) {
      return;
    }

    if (this.printing) {
      // If printing is currently ongoing do not reschedule cleanup.
      return;
    }

    if (this.onIdle) {
      this.#idleTimeout = setTimeout(
        this.onIdle.bind(this),
        this.idleTimeout // [minerva] Was the `CLEANUP_TIMEOUT` constant.
      );
    }
  }

  /**
   * @param {object} visible
   * @param {Array} views
   * @param {boolean} scrolledDown
   * @param {boolean} [preRenderExtra]
   * @param {boolean} [ignoreDetailViews]
   * @param {PreRenderPages|null} [preRender] - ([minerva] local parameter.)
   *   Once the visible views (and "holes") have rendered, render up to `lead`
   *   views after them in the scroll direction and up to `trail` views before
   *   them, nearest first, alternating between the two sides. It replaces the
   *   single view (two with `preRenderExtra`) rendered by default, which is
   *   also what is rendered while `ignoreDetailViews` is set (the window fills
   *   in once zooming or fast scrolling has stopped). Whoever passes it must
   *   cache at least the visible views plus `lead + trail` views, for the
   *   views visible at each call (more can come into view between two resizes
   *   of the cache), or else each render evicts a view that is still wanted
   *   and rendering never settles. The default value is `null`.
   */
  getHighestPriority(
    visible,
    views,
    scrolledDown,
    preRenderExtra = false,
    ignoreDetailViews = false,
    preRender = null // [minerva]
  ) {
    /**
     * The state has changed. Figure out which page has the highest priority to
     * render next (if any).
     *
     * Priority:
     * 1. visible pages
     * 2. zoomed-in partial views of visible pages, unless `ignoreDetailViews`
     * 3. if last scrolled down, the page after the visible pages, or
     *    if last scrolled up, the page before the visible pages
     */
    const visibleViews = visible.views,
      numVisible = visibleViews.length;

    if (numVisible === 0) {
      return null;
    }
    for (let i = 0; i < numVisible; i++) {
      const view = visibleViews[i].view;
      if (!this.isViewFinished(view)) {
        return view;
      }
    }

    if (!ignoreDetailViews) {
      for (let i = 0; i < numVisible; i++) {
        const { detailView } = visibleViews[i].view;
        if (detailView && !this.isViewFinished(detailView)) {
          return detailView;
        }
      }
    }

    const firstId = visible.first.id,
      lastId = visible.last.id;

    // All the visible views have rendered; try to handle any "holes" in the
    // page layout (can happen e.g. with spreadModes at higher zoom levels).
    if (lastId - firstId + 1 > numVisible) {
      const visibleIds = visible.ids;
      for (let i = 1, ii = lastId - firstId; i < ii; i++) {
        const holeId = scrolledDown ? firstId + i : lastId - i;
        if (visibleIds.has(holeId)) {
          continue;
        }
        const holeView = views[holeId - 1];
        if (!this.isViewFinished(holeView)) {
          return holeView;
        }
      }
    }

    if (preRender && !ignoreDetailViews) {
      // [minerva] A window of views around the visible ones, see above.
      return this.#getPreRenderView(
        views,
        scrolledDown ? lastId : firstId,
        scrolledDown ? firstId : lastId,
        scrolledDown ? 1 : -1,
        preRender
      );
    }

    // All the visible views have rendered; try to render next/previous page.
    // (IDs start at 1, so no need to add 1 when `scrolledDown === true`.)
    let preRenderIndex = scrolledDown ? lastId : firstId - 2;
    let preRenderView = views[preRenderIndex];

    if (preRenderView && !this.isViewFinished(preRenderView)) {
      return preRenderView;
    }
    if (preRenderExtra) {
      preRenderIndex += scrolledDown ? 1 : -1;
      preRenderView = views[preRenderIndex];

      if (preRenderView && !this.isViewFinished(preRenderView)) {
        return preRenderView;
      }
    }
    // Everything that needs to be rendered has been.
    return null;
  }

  /**
   * @param {RenderableView} view
   * @returns {boolean}
   */
  isViewFinished(view) {
    return view.renderingState === RenderingStates.FINISHED;
  }

  /**
   * Render a page or thumbnail view. This calls the appropriate function
   * based on the views state. If the view is already rendered it will return
   * `false`.
   * @param {RenderableView} view
   */
  renderView(view) {
    if (this.#destroyed) {
      return false; // [minerva] A destroyed queue starts no new renders.
    }
    switch (view.renderingState) {
      case RenderingStates.FINISHED:
        return false;
      case RenderingStates.PAUSED:
        this.#highestPriorityPage = view.renderingId;
        view.resume();
        break;
      case RenderingStates.RUNNING:
        this.#highestPriorityPage = view.renderingId;
        break;
      case RenderingStates.INITIAL:
        this.#highestPriorityPage = view.renderingId;
        view
          .draw()
          .finally(() => {
            this.renderHighestPriority();
          })
          .catch(reason => {
            if (reason instanceof RenderingCancelledException) {
              return;
            }
            console.error("renderView:", reason);
          });
        break;
    }
    return true;
  }

  /**
   * [minerva] Stops the queue for good: clears a pending `onIdle` call, and
   * drops `onIdle` and the viewers, so nothing renders or runs afterwards (the
   * renders the viewer cancels while it is destroyed still settle into
   * `renderHighestPriority`). `PDFViewer.destroy()` calls this for the queue it
   * created itself.
   */
  destroy() {
    this.#destroyed = true;
    if (this.#idleTimeout) {
      clearTimeout(this.#idleTimeout);
      this.#idleTimeout = null;
    }
    this.onIdle = null;
    this.#pdfViewer = null;
    this.#pdfThumbnailViewer = null;
    this.#highestPriorityPage = null;
  }

  /**
   * [minerva] The nearest view of the `preRender` window that hasn't finished
   * rendering, walking away from the visible views one step at a time: first
   * on the leading side (in the scroll direction, from `leadEdgeId`), then on
   * the trailing side (from `trailEdgeId`).
   * @param {Array} views
   * @param {number} leadEdgeId - The ID of the last visible view, in the
   *   scroll direction.
   * @param {number} trailEdgeId - The ID of the first visible view, in the
   *   scroll direction.
   * @param {number} dir - `1` when scrolling down (or right), `-1` otherwise.
   * @param {PreRenderPages} preRender
   * @returns {RenderableView|null}
   */
  #getPreRenderView(views, leadEdgeId, trailEdgeId, dir, { lead, trail }) {
    // Steps past `views.length` can't reach a view on either side.
    const ii = Math.max(lead, trail);
    for (let step = 1; step <= ii && step <= views.length; step++) {
      if (step <= lead) {
        // IDs start at 1, hence the `- 1` (and `views[-1]` is `undefined`).
        const view = views[leadEdgeId + dir * step - 1];
        if (view && !this.isViewFinished(view)) {
          return view;
        }
      }
      if (step <= trail) {
        const view = views[trailEdgeId - dir * step - 1];
        if (view && !this.isViewFinished(view)) {
          return view;
        }
      }
    }
    return null;
  }
}

export { PDFRenderingQueue };
