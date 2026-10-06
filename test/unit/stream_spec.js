/* Copyright 2017 Mozilla Foundation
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

// [minerva] `bytesToString` and `FlateStream` are local additions, used only by
// the "FlateStream, without ReadableStream async iteration" suite below.
import { bytesToString } from "../../src/shared/util.js";
import { Dict } from "../../src/core/primitives.js";
import { FlateStream } from "../../src/core/flate_stream.js";
import { PredictorStream } from "../../src/core/predictor_stream.js";
import { Stream } from "../../src/core/stream.js";

describe("stream", function () {
  describe("PredictorStream", function () {
    it("should decode simple predictor data", function () {
      const dict = new Dict();
      dict.set("Predictor", 12);
      dict.set("Colors", 1);
      dict.set("BitsPerComponent", 8);
      dict.set("Columns", 2);

      const input = new Stream(
        new Uint8Array([2, 100, 3, 2, 1, 255, 2, 1, 255]),
        0,
        9,
        dict
      );
      const predictor = new PredictorStream(input, /* length = */ 9, dict);
      const result = predictor.getBytes(6);

      expect(result).toEqual(new Uint8Array([100, 3, 101, 2, 102, 1]));
    });
  });

  // [minerva] WebKit (and Chromium < 124) lacks ReadableStream async
  // iteration; the native DecompressionStream path must not depend on it.
  describe("FlateStream, without ReadableStream async iteration", function () {
    const proto = ReadableStream.prototype;
    const keys = [Symbol.asyncIterator, "values"];
    // Large enough for the decompressed output to arrive in several chunks.
    const text = "BT /F1 12 Tf (Hello, Minerva!) Tj ET\n".repeat(2000);
    let compressed, descriptors;

    beforeAll(async function () {
      const readable = new Blob([text])
        .stream()
        .pipeThrough(new CompressionStream("deflate"));
      compressed = new Uint8Array(await new Response(readable).arrayBuffer());
    });

    beforeEach(function () {
      descriptors = keys.map(key => [
        key,
        Object.getOwnPropertyDescriptor(proto, key),
      ]);
      for (const key of keys) {
        delete proto[key];
      }
    });

    afterEach(function () {
      for (const [key, descriptor] of descriptors) {
        if (descriptor) {
          Object.defineProperty(proto, key, descriptor);
        }
      }
    });

    it("should decode with DecompressionStream", async function () {
      expect(proto[Symbol.asyncIterator]).toBeUndefined();

      const stream = new FlateStream(new Stream(compressed));
      const data = await stream.asyncGetBytes();

      expect(data).not.toBeNull();
      expect(bytesToString(data)).toEqual(text);
      expect(stream.isAsync).toEqual(true);
    });

    it("should still fall back to the JS decoder on invalid data", async function () {
      // A valid zlib header followed by a block with the reserved type (11).
      const stream = new FlateStream(
        new Stream(new Uint8Array([0x78, 0x9c, 0x07, 0x00, 0x00]))
      );
      const data = await stream.asyncGetBytes();

      expect(data).toBeNull();
      expect(stream.isAsync).toEqual(false);
    });
  });
});
