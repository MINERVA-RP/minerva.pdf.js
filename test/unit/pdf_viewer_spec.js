/* Copyright 2021 Mozilla Foundation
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

import { PDFPageViewBuffer } from "../../web/pdf_viewer.js";
// [minerva]
import { PDFRenderingQueue } from "../../web/pdf_rendering_queue.js";

describe("PDFViewer", function () {
  describe("PDFPageViewBuffer", function () {
    function createViewsMap(startId, endId) {
      const map = new Map();

      for (let id = startId; id <= endId; id++) {
        map.set(id, {
          id,
          destroy: () => {},
        });
      }
      return map;
    }

    it("handles `push` correctly", function () {
      const buffer = new PDFPageViewBuffer(3);

      const viewsMap = createViewsMap(1, 5),
        iterator = viewsMap.values();

      for (let i = 0; i < 3; i++) {
        const view = iterator.next().value;
        buffer.push(view);
      }
      // Ensure that the correct views are inserted.
      expect([...buffer]).toEqual([
        viewsMap.get(1),
        viewsMap.get(2),
        viewsMap.get(3),
      ]);

      for (let i = 3; i < 5; i++) {
        const view = iterator.next().value;
        buffer.push(view);
      }
      // Ensure that the correct views are evicted.
      expect([...buffer]).toEqual([
        viewsMap.get(3),
        viewsMap.get(4),
        viewsMap.get(5),
      ]);
    });

    it("handles `resize` correctly", function () {
      const buffer = new PDFPageViewBuffer(5);

      const viewsMap = createViewsMap(1, 5),
        iterator = viewsMap.values();

      for (let i = 0; i < 5; i++) {
        const view = iterator.next().value;
        buffer.push(view);
      }
      // Ensure that keeping the size constant won't evict any views.
      buffer.resize(5);

      expect([...buffer]).toEqual([
        viewsMap.get(1),
        viewsMap.get(2),
        viewsMap.get(3),
        viewsMap.get(4),
        viewsMap.get(5),
      ]);

      // Ensure that increasing the size won't evict any views.
      buffer.resize(10);

      expect([...buffer]).toEqual([
        viewsMap.get(1),
        viewsMap.get(2),
        viewsMap.get(3),
        viewsMap.get(4),
        viewsMap.get(5),
      ]);

      // Ensure that decreasing the size will evict the correct views.
      buffer.resize(3);

      expect([...buffer]).toEqual([
        viewsMap.get(3),
        viewsMap.get(4),
        viewsMap.get(5),
      ]);
    });

    it("handles `resize` correctly, with `idsToKeep` provided", function () {
      const buffer = new PDFPageViewBuffer(5);

      const viewsMap = createViewsMap(1, 5),
        iterator = viewsMap.values();

      for (let i = 0; i < 5; i++) {
        const view = iterator.next().value;
        buffer.push(view);
      }
      // Ensure that keeping the size constant won't evict any views,
      // while re-ordering them correctly.
      buffer.resize(5, new Set([1, 2]));

      expect([...buffer]).toEqual([
        viewsMap.get(3),
        viewsMap.get(4),
        viewsMap.get(5),
        viewsMap.get(1),
        viewsMap.get(2),
      ]);

      // Ensure that increasing the size won't evict any views,
      // while re-ordering them correctly.
      buffer.resize(10, new Set([3, 4, 5]));

      expect([...buffer]).toEqual([
        viewsMap.get(1),
        viewsMap.get(2),
        viewsMap.get(3),
        viewsMap.get(4),
        viewsMap.get(5),
      ]);

      // Ensure that decreasing the size will evict the correct views,
      // while re-ordering the remaining ones correctly.
      buffer.resize(3, new Set([1, 2, 5]));

      expect([...buffer]).toEqual([
        viewsMap.get(1),
        viewsMap.get(2),
        viewsMap.get(5),
      ]);
    });

    it("handles `has` correctly", function () {
      const buffer = new PDFPageViewBuffer(3);

      const viewsMap = createViewsMap(1, 2),
        iterator = viewsMap.values();

      for (let i = 0; i < 1; i++) {
        const view = iterator.next().value;
        buffer.push(view);
      }
      expect(buffer.has(viewsMap.get(1))).toEqual(true);
      expect(buffer.has(viewsMap.get(2))).toEqual(false);
    });

    // [minerva] The semantics `PDFViewer.releaseRenderingResources` relies on:
    // every view a `resize` evicts is destroyed, exactly once.
    function createCountingViewsMap(startId, endId) {
      const map = new Map();

      for (let id = startId; id <= endId; id++) {
        const view = {
          id,
          destroyCount: 0,
          destroy() {
            view.destroyCount++;
          },
        };
        map.set(id, view);
      }
      return map;
    }

    it("destroys every view on `resize(0)`", function () {
      const buffer = new PDFPageViewBuffer(5);
      const viewsMap = createCountingViewsMap(1, 5);

      for (const view of viewsMap.values()) {
        buffer.push(view);
      }
      buffer.resize(0);

      expect([...buffer]).toEqual([]);
      for (const view of viewsMap.values()) {
        expect(view.destroyCount).toEqual(1);
      }

      // Once the size is restored, pushing a view doesn't evict it again.
      buffer.resize(5);
      buffer.push(viewsMap.get(1));

      expect([...buffer]).toEqual([viewsMap.get(1)]);
      expect(viewsMap.get(1).destroyCount).toEqual(1);
    });

    it("keeps exactly `idsToKeep` when resized to how many are buffered", function () {
      const buffer = new PDFPageViewBuffer(10);
      const viewsMap = createCountingViewsMap(1, 6);

      for (const view of viewsMap.values()) {
        buffer.push(view);
      }
      // Page 9 isn't buffered (e.g. visible, but not rendered yet), so only
      // two of the three ids to keep count towards the new size.
      const idsToKeep = new Set([2, 5, 9]);
      buffer.resize(2, idsToKeep);

      expect([...buffer]).toEqual([viewsMap.get(2), viewsMap.get(5)]);
      for (const [id, view] of viewsMap) {
        expect(view.destroyCount).toEqual(idsToKeep.has(id) ? 0 : 1);
      }
    });

    // [minerva] `capacity` is a local addition.
    it("reports its `capacity`, not how many views it holds", function () {
      const buffer = new PDFPageViewBuffer(3);
      expect(buffer.capacity).toEqual(3);

      buffer.push(createViewsMap(1, 1).get(1));
      expect(buffer.capacity).toEqual(3);

      buffer.resize(5);
      expect(buffer.capacity).toEqual(5);
      buffer.resize(0);
      expect(buffer.capacity).toEqual(0);
    });
  });

  // [minerva] `idleTimeout` and `destroy()` are local additions.
  describe("PDFRenderingQueue", function () {
    function createViewer() {
      return {
        forceRenderingCount: 0,
        forceRendering() {
          this.forceRenderingCount++;
          return false; // Nothing to render, so the queue goes idle.
        },
      };
    }

    function wait(ms) {
      return new Promise(resolve => {
        setTimeout(resolve, ms);
      });
    }

    it("calls `onIdle` after `idleTimeout`", async function () {
      const queue = new PDFRenderingQueue();
      queue.setViewer(createViewer());
      let idleCount = 0;
      queue.onIdle = () => {
        idleCount++;
      };
      queue.idleTimeout = 5;

      queue.renderHighestPriority();
      expect(idleCount).toEqual(0);

      await wait(50);
      expect(idleCount).toEqual(1);
    });

    it("stops rendering and cancels a pending `onIdle` once destroyed", async function () {
      const queue = new PDFRenderingQueue();
      const viewer = createViewer();
      queue.setViewer(viewer);
      let idleCount = 0;
      queue.onIdle = () => {
        idleCount++;
      };
      queue.idleTimeout = 5;

      queue.renderHighestPriority();
      expect(viewer.forceRenderingCount).toEqual(1);
      queue.destroy();

      await wait(50);
      expect(idleCount).toEqual(0);
      expect(queue.onIdle).toEqual(null);

      // E.g. the `finally` of a render cancelled by the viewer's `destroy()`.
      queue.renderHighestPriority();
      expect(viewer.forceRenderingCount).toEqual(1);

      let drawCount = 0;
      const view = {
        renderingId: "page1",
        renderingState: 0, // RenderingStates.INITIAL
        draw() {
          drawCount++;
          return Promise.resolve();
        },
      };
      expect(queue.renderView(view)).toEqual(false);
      expect(drawCount).toEqual(0);
    });
  });
});
