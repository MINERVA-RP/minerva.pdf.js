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

// [minerva] Local spec: the `preRender` window of `getHighestPriority`, the
// page-cache contract that `PDFViewer` (`#getBufferSize`, `#getIdsToKeep`)
// keeps with it, and `pause`.

import { PDFPageViewBuffer } from "../../web/pdf_viewer.js";
import { PDFRenderingQueue } from "../../web/pdf_rendering_queue.js";
import { RenderingStates } from "../../web/renderable_view.js";

describe("PDFRenderingQueue", function () {
  function createViews(numPages) {
    const views = [];
    for (let id = 1; id <= numPages; id++) {
      const view = {
        id,
        renderingId: `page${id}`,
        renderingState: RenderingStates.INITIAL,
        detailView: null,
        drawCount: 0,
        destroy() {
          view.renderingState = RenderingStates.INITIAL;
        },
      };
      views.push(view);
    }
    return views;
  }

  // As returned by `PDFViewer._getVisiblePages()`, for the pages `ids`.
  function getVisible(views, ids) {
    const visibleViews = ids.map(id => ({ id, view: views[id - 1] }));
    return {
      first: visibleViews[0],
      last: visibleViews.at(-1),
      views: visibleViews,
      ids: new Set(ids),
    };
  }

  function finish(views, ids) {
    for (const id of ids) {
      views[id - 1].renderingState = RenderingStates.FINISHED;
    }
  }

  // The IDs that `getHighestPriority` returns, in order, when each view it
  // returns is rendered straight away (nothing evicted).
  function getRenderOrder(queue, visible, views, ...args) {
    const order = [];
    let view;
    while ((view = queue.getHighestPriority(visible, views, ...args))) {
      if (order.length > views.length) {
        throw new Error("Rendering doesn't settle.");
      }
      view.renderingState = RenderingStates.FINISHED;
      order.push(view.id);
    }
    return order;
  }

  describe("pause", function () {
    it("stops the view being rendered until it's rendered again", function () {
      const queue = new PDFRenderingQueue();
      const [view] = createViews(1);
      let resumeCount = 0;
      view.draw = () => {
        view.renderingState = RenderingStates.RUNNING;
        return new Promise(() => {});
      };
      view.resume = () => {
        resumeCount++;
        view.renderingState = RenderingStates.RUNNING;
      };

      expect(queue.renderView(view)).toBeTrue();
      expect(queue.isHighestPriority(view)).toBeTrue();

      queue.pause();
      expect(queue.isHighestPriority(view)).toBeFalse();
      // What the view does at its next step.
      view.renderingState = RenderingStates.PAUSED;

      expect(queue.renderView(view)).toBeTrue();
      expect(queue.isHighestPriority(view)).toBeTrue();
      expect(resumeCount).toEqual(1);
    });
  });

  describe("getHighestPriority", function () {
    it("renders the stock page(s) ahead without a `preRender` window", function () {
      const queue = new PDFRenderingQueue();
      for (const [scrolledDown, preRenderExtra, expected] of [
        [true, false, [11]],
        [false, false, [9]],
        [true, true, [11, 12]],
        [false, true, [9, 8]],
      ]) {
        const views = createViews(20);
        finish(views, [10]);
        expect(
          getRenderOrder(
            queue,
            getVisible(views, [10]),
            views,
            scrolledDown,
            preRenderExtra
          )
        ).toEqual(expected);
      }
    });

    it("matches the stock order with a window of one (two) page(s) ahead", function () {
      const queue = new PDFRenderingQueue();
      for (const scrolledDown of [true, false]) {
        for (const preRenderExtra of [false, true]) {
          for (const visibleIds of [[1], [5, 6], [20], [19, 20]]) {
            const stockViews = createViews(20);
            const views = createViews(20);

            const stock = getRenderOrder(
              queue,
              getVisible(stockViews, visibleIds),
              stockViews,
              scrolledDown,
              preRenderExtra
            );
            const windowed = getRenderOrder(
              queue,
              getVisible(views, visibleIds),
              views,
              scrolledDown,
              preRenderExtra,
              /* ignoreDetailViews = */ false,
              { lead: preRenderExtra ? 2 : 1, trail: 0 }
            );
            expect(windowed).toEqual(stock);
          }
        }
      }
    });

    it("renders the window nearest first, leading side first", function () {
      const queue = new PDFRenderingQueue();
      const preRender = { lead: 3, trail: 2 };

      let views = createViews(20);
      finish(views, [10]);
      expect(
        getRenderOrder(
          queue,
          getVisible(views, [10]),
          views,
          /* scrolledDown = */ true,
          false,
          false,
          preRender
        )
      ).toEqual([11, 9, 12, 8, 13]);

      views = createViews(20);
      finish(views, [10, 11]);
      expect(
        getRenderOrder(
          queue,
          getVisible(views, [10, 11]),
          views,
          /* scrolledDown = */ false,
          false,
          false,
          preRender
        )
      ).toEqual([9, 12, 8, 13, 7]);
    });

    it("only renders what's missing from the window", function () {
      const queue = new PDFRenderingQueue();
      const views = createViews(20);
      finish(views, [9, 10, 11, 13]);

      expect(
        getRenderOrder(
          queue,
          getVisible(views, [10]),
          views,
          /* scrolledDown = */ true,
          false,
          false,
          { lead: 4, trail: 2 }
        )
      ).toEqual([12, 8, 14]);
    });

    it("stays within the document", function () {
      const queue = new PDFRenderingQueue();
      const preRender = { lead: 3, trail: 3 };

      let views = createViews(4);
      expect(
        getRenderOrder(
          queue,
          getVisible(views, [1]),
          views,
          /* scrolledDown = */ false,
          false,
          false,
          preRender
        )
      ).toEqual([1, 2, 3, 4]);

      views = createViews(4);
      expect(
        getRenderOrder(
          queue,
          getVisible(views, [4]),
          views,
          /* scrolledDown = */ true,
          false,
          false,
          preRender
        )
      ).toEqual([4, 3, 2, 1]);

      views = createViews(3);
      expect(
        getRenderOrder(
          queue,
          getVisible(views, [2]),
          views,
          /* scrolledDown = */ true,
          false,
          false,
          { lead: 1e6, trail: 1e6 }
        )
      ).toEqual([2, 3, 1]);
    });

    it("renders the visible pages, detail views and holes first", function () {
      const queue = new PDFRenderingQueue();
      const views = createViews(20);
      const detailView = {
        renderingId: "detail10",
        renderingState: RenderingStates.INITIAL,
      };
      views[9].detailView = detailView;

      // Pages 10 and 12 are visible, page 11 is a "hole" between them.
      const visible = getVisible(views, [10, 12]);
      const args = [/* scrolledDown = */ true, false, false];
      args.push({ lead: 2, trail: 1 });

      expect(queue.getHighestPriority(visible, views, ...args)).toBe(views[9]);
      finish(views, [10, 12]);
      expect(queue.getHighestPriority(visible, views, ...args)).toBe(
        detailView
      );
      detailView.renderingState = RenderingStates.FINISHED;
      expect(getRenderOrder(queue, visible, views, ...args)).toEqual([
        11, 13, 9, 14,
      ]);
    });

    it("renders only the stock page ahead while `ignoreDetailViews` is set", function () {
      const queue = new PDFRenderingQueue();
      const views = createViews(20);
      finish(views, [10]);
      const visible = getVisible(views, [10]);
      const preRender = { lead: 5, trail: 3 };

      expect(
        getRenderOrder(queue, visible, views, true, false, true, preRender)
      ).toEqual([11]);
      // Once zooming (or fast scrolling) has stopped, the window fills in.
      expect(
        getRenderOrder(queue, visible, views, true, false, false, preRender)
      ).toEqual([9, 12, 8, 13, 7, 14, 15]);
    });

    it("renders nothing more with an empty window", function () {
      const queue = new PDFRenderingQueue();
      const views = createViews(20);
      finish(views, [10]);

      expect(
        queue.getHighestPriority(
          getVisible(views, [10]),
          views,
          true,
          false,
          false,
          { lead: 0, trail: 0 }
        )
      ).toEqual(null);
    });
  });

  // `PDFViewer` pushes a view into its page cache (`PDFPageViewBuffer`) when
  // its rendering starts, and the cache destroys (resets to INITIAL) its least
  // recently pushed view once it's full. `update()` resizes the cache and
  // moves the views to keep to its end, before rendering starts.
  describe("with the page cache", function () {
    const NUM_PAGES = 40;
    const preRender = { lead: 5, trail: 3 };

    // As `PDFViewer.#getBufferSize`, for one visible page.
    const bufferSize = Math.max(10, 2 * 1 + 1, 1 + 5 + 3 + 1);

    // Moves to page `id` (scrolling down if `scrolledDown`) and renders until
    // nothing is left, as `PDFViewer.update` and the rendering queue do.
    // Returns the IDs it rendered, in order, or `null` if it doesn't settle.
    function scrollTo(state, id, scrolledDown, { keepWindow = true } = {}) {
      const { queue, views, buffer, size } = state;
      const visible = getVisible(views, [id]);

      // As `PDFViewer.#getIdsToKeep`.
      const keepIds = new Set([id]);
      if (keepWindow) {
        const ahead = scrolledDown ? preRender.lead : preRender.trail;
        const behind = scrolledDown ? preRender.trail : preRender.lead;
        for (let i = id - behind; i <= id + ahead; i++) {
          keepIds.add(i);
        }
      }
      buffer.resize(size, keepIds);

      const rendered = [];
      let view;
      while (
        (view = queue.getHighestPriority(
          visible,
          views,
          scrolledDown,
          false,
          false,
          preRender
        ))
      ) {
        if (rendered.length > 2 * NUM_PAGES) {
          return null;
        }
        buffer.push(view);
        view.renderingState = RenderingStates.FINISHED;
        view.drawCount++;
        rendered.push(view.id);
      }
      return rendered;
    }

    function createState(size) {
      return {
        queue: new PDFRenderingQueue(),
        views: createViews(NUM_PAGES),
        buffer: new PDFPageViewBuffer(size),
        size,
      };
    }

    it("settles, with the whole window rendered and cached", function () {
      const state = createState(bufferSize);

      for (let id = 1; id <= 20; id++) {
        expect(scrollTo(state, id, true)).not.toEqual(null);
      }
      // Window around page 20, scrolling down: 17-25.
      const cached = new Set([...state.buffer].map(view => view.id));
      for (let id = 17; id <= 25; id++) {
        expect(state.views[id - 1].renderingState).toEqual(
          RenderingStates.FINISHED
        );
        expect(cached.has(id)).toEqual(true);
      }
      // Scrolling page by page, each page entering the window renders once.
      for (let id = 1; id <= 25; id++) {
        expect(state.views[id - 1].drawCount).toEqual(1);
      }
    });

    // Scrolls down from page 1 to 20, then back up to page 10.
    function scrollDownAndUp(state, options) {
      for (let id = 1; id <= 20; id++) {
        expect(scrollTo(state, id, true, options)).not.toEqual(null);
      }
      for (let id = 19; id >= 10; id--) {
        expect(scrollTo(state, id, false, options)).not.toEqual(null);
      }
    }

    it("doesn't render cached pages again when the scroll direction changes", function () {
      const state = createState(bufferSize);
      scrollDownAndUp(state);

      // Window around page 10, scrolling up: 5-13.
      for (let id = 5; id <= 13; id++) {
        expect(state.views[id - 1].renderingState).toEqual(
          RenderingStates.FINISHED
        );
      }
      // Pages 1-25 rendered once on the way down. Of those, 5-15 had left the
      // cache by page 20 (which holds 16-25), so they rendered again on the
      // way back up; nothing else did.
      for (const view of state.views) {
        let drawCount = view.id <= 25 ? 1 : 0;
        if (view.id >= 5 && view.id <= 15) {
          drawCount = 2;
        }
        expect(view.drawCount)
          .withContext(`page ${view.id}`)
          .toEqual(drawCount);
      }
    });

    it("would render cached pages again if only the visible pages were kept", function () {
      // The reason `PDFViewer.#getIdsToKeep` keeps the whole window: the
      // least recently rendered pages are then on the far side of the window
      // that is now ahead, and they're evicted (and rendered again) in turn.
      const state = createState(bufferSize);
      const withWindow = createState(bufferSize);
      scrollDownAndUp(state, { keepWindow: false });
      scrollDownAndUp(withWindow);

      const countDraws = ({ views }) =>
        views.reduce((sum, view) => sum + view.drawCount, 0);
      expect(countDraws(state)).toBeGreaterThan(countDraws(withWindow));
    });

    it("never settles if the cache can't hold the window", function () {
      // One page short of the visible page plus the window.
      const state = createState(1 + 5 + 3 - 1);

      expect(scrollTo(state, 20, true)).toEqual(null);
    });
  });
});
