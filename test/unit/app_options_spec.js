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

import {
  AppOptions,
  getMinervaCompatParams, // [minerva]
  OptionKind,
} from "../../web/app_options.js";
import { BasePreferences } from "../../web/preferences.js";

describe("AppOptions", function () {
  it("checks that getAll returns data, for every OptionKind", function () {
    expect(Object.keys(OptionKind)).toEqual([
      "BROWSER",
      "VIEWER",
      "API",
      "WORKER",
      "EVENT_DISPATCH",
      "PREFERENCE",
    ]);

    for (const kind of Object.values(OptionKind)) {
      expect(typeof kind).toEqual("number");

      const options = AppOptions.getAll(kind);
      expect(Object.keys(options).length).toBeGreaterThan(0);
    }
  });

  it('checks that the number of "PREFERENCE" options does *not* exceed the maximum in mozilla-central', function () {
    // If the following constant is updated then you *MUST* make the same change
    // in mozilla-central as well to ensure that preference-fetching works; see
    // https://searchfox.org/mozilla-central/source/toolkit/components/pdfjs/content/PdfStreamConverter.sys.mjs
    const MAX_NUMBER_OF_PREFS = 60;

    const options = AppOptions.getAll(OptionKind.PREFERENCE);
    expect(Object.keys(options).length).toBeLessThanOrEqual(
      MAX_NUMBER_OF_PREFS
    );
  });
});

describe("BasePreferences", function () {
  it("checks that preference defaults are correct", async function () {
    const TestPreferences = class extends BasePreferences {
      async _readFromStorage(prefObj) {
        return { prefs: Object.create(null) };
      }
    };

    const testPrefs = new TestPreferences();
    await testPrefs.initializedPromise;

    expect(testPrefs.defaults).toEqual(
      AppOptions.getAll(OptionKind.PREFERENCE, /* defaultOnly = */ true)
    );
  });
});

// [minerva] Local spec: the device-class compatibility values.
describe("getMinervaCompatParams", function () {
  const PHONE = { maxPixelRatio: 2 };
  const OTHER = { maxCanvasPixels: 16_000_000 };

  it("caps the pixel ratio on phones, and the canvas size elsewhere", function () {
    for (const [userAgent, platform, maxTouchPoints, expected] of [
      [
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) " +
          "AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
        "iPhone",
        5,
        PHONE,
      ],
      [
        "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240805.005; wv) " +
          "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 " +
          "Chrome/127.0.6533.103 Mobile Safari/537.36",
        "Linux aarch64",
        5,
        PHONE,
      ],
      [
        "Mozilla/5.0 (Android 14; Mobile; rv:128.0) Gecko/128.0 Firefox/128.0",
        "Linux aarch64",
        5,
        PHONE,
      ],
      // iPadOS: a Mac user agent by default, an iPad one in "mobile" mode.
      [
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) " +
          "AppleWebKit/605.1.15 (KHTML, like Gecko)",
        "MacIntel",
        5,
        OTHER,
      ],
      [
        "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) " +
          "AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
        "iPad",
        5,
        OTHER,
      ],
      // Android tablets don't say "Mobile".
      [
        "Mozilla/5.0 (Linux; Android 14; SM-X710 Build/UP1A.231005.007; wv) " +
          "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 " +
          "Chrome/127.0.6533.103 Safari/537.36",
        "Linux aarch64",
        10,
        OTHER,
      ],
      // macOS (WKWebView), Windows (WebView2, with a touch screen), Linux.
      [
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) " +
          "AppleWebKit/605.1.15 (KHTML, like Gecko)",
        "MacIntel",
        0,
        OTHER,
      ],
      [
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
          "(KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36 Edg/127.0.0.0",
        "Win32",
        10,
        OTHER,
      ],
      [
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 " +
          "(KHTML, like Gecko) Version/17.0 Safari/605.1.15",
        "Linux x86_64",
        0,
        OTHER,
      ],
    ]) {
      expect(
        Object.fromEntries(
          getMinervaCompatParams({ maxTouchPoints, platform, userAgent })
        )
      )
        .withContext(userAgent)
        .toEqual(expected);
    }
  });

  it("applies them to the `AppOptions`", function () {
    const expected = Object.fromEntries(getMinervaCompatParams(navigator));
    for (const [name, value] of Object.entries(expected)) {
      expect(AppOptions.get(name)).withContext(name).toEqual(value);
    }
    expect(AppOptions.get("lazyPageInitThreshold")).toEqual(5000);
  });
});
