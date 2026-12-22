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

/** @typedef {import("../src/display/api").PDFPageProxy} PDFPageProxy */
// eslint-disable-next-line max-len
/** @typedef {import("../src/display/page_viewport").PageViewport} PageViewport */
// eslint-disable-next-line max-len
/** @typedef {import("../src/display/text_layer_images.js").TextLayerImages} TextLayerImages */
/** @typedef {import("./text_highlighter").TextHighlighter} TextHighlighter */
// [minerva] See the `textDecorator` option.
/** @typedef {import("./text_decorations.js").TextDecoration} TextDecoration */
// eslint-disable-next-line max-len
/** @typedef {import("./text_accessibility.js").TextAccessibilityManager} TextAccessibilityManager */

// [minerva] `AbortException` is a local addition, used by `render()` when the
// layer is cancelled while its finished render settles.
import {
  AbortException,
  normalizeUnicode,
  stopEvent,
  TextLayer,
} from "pdfjs-lib";
import {
  appendDecoratedText,
  validateTextDecorations,
} from "./text_decorations.js"; // [minerva]
import { removeNullCharacters } from "./ui_utils.js";

/**
 * @typedef {object} TextLayerBuilderOptions
 * @property {PDFPageProxy} pdfPage
 * @property {TextHighlighter} [highlighter] - Optional object that will handle
 *   highlighting text from the find controller.
 * @property {TextAccessibilityManager} [accessibilityManager]
 * @property {boolean} [enablePermissions]
 * @property {Function} [onAppend]
 * @property {AbortSignal} [abortSignal]
 * @property {TextDecorator} [textDecorator] - ([minerva] local option.) See
 *   `TextDecorator`.
 * @property {function(string): string} [copyTextTransform] - ([minerva] local
 *   option.) What is copied from the text layer, given the selected text
 *   (Unicode-normalized, as upstream copies it). Not used with
 *   `enablePermissions`.
 * @property {TextContentHandler} [textContentHandler] - ([minerva] local
 *   option.) See `TextContentHandler`.
 * @property {function(Selection): (string|null)} [selectedText] - ([minerva]
 *   local option.) The text to copy for the selection, or `null` to copy
 *   `selection.toString()` (before `copyTextTransform`). The viewer fills in
 *   the pages a selection spans that have no text layer in the DOM.
 */

/**
 * ([minerva]) The ranges of a text item's string to render as spans of their
 * own (e.g. to style or handle them), called once per item when the layer is
 * first rendered. The spans are kept in the item's text flow, and through find
 * highlighting (but a range that a highlight cuts is plain text while it's
 * shown). See text_decorations.js.
 * @callback TextDecorator
 * @param {string} str - The text item's string.
 * @param {number} itemIndex - The item's index in the page's text items.
 * @returns {Array<TextDecoration>|null}
 */

/**
 * ([minerva]) Receives the page's text content once the layer is first
 * rendered: its text items (not the marked-content ones) and their styles, as
 * the layer was built from them, so that an embedder can analyse the page's
 * text without the worker extracting it a second time. Not called again when
 * the layer is only updated (zoom, rotation).
 * @callback TextContentHandler
 * @param {{items: Array<object>, styles: {[key: string]: object}}} textContent
 * @param {PDFPageProxy} pdfPage
 */

/**
 * @typedef {object} TextLayerBuilderRenderOptions
 * @property {PageViewport} viewport
 * @property {TextLayerImages} images
 * @property {object} [textContentParams]
 */

/**
 * [minerva] See the `textContentHandler` option: `source`, passed through
 * unchanged, with its text items and styles collected into `textContent` as
 * they're read. A plain pull source rather than `pipeThrough()`, which older
 * WebKit builds lack.
 * @param {ReadableStream} source
 * @param {{items: Array<object>, styles: object}} textContent
 * @returns {ReadableStream}
 */
function collectTextContent(source, textContent) {
  const reader = source.getReader();
  return new ReadableStream({
    async pull(controller) {
      const { value, done } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      for (const item of value.items) {
        if (item.str !== undefined) {
          textContent.items.push(item);
        }
      }
      Object.assign(textContent.styles, value.styles);
      controller.enqueue(value);
    },
    cancel: reason => reader.cancel(reason),
  });
}

/**
 * The text layer builder provides text selection functionality for the PDF.
 * It does this by creating overlay divs over the PDF's text. These divs
 * contain text that matches the PDF text they are overlaying.
 */
class TextLayerBuilder {
  #abortSignal = null;

  #enablePermissions = false;

  #onAppend = null;

  #renderingDone = false;

  #textLayer = null;

  #textDecorator = null; // [minerva] See the `textDecorator` option.

  #copyTextTransform = null; // [minerva] See the `copyTextTransform` option.

  #selectedText = null; // [minerva] See the `selectedText` option.

  #textContentHandler = null; // [minerva] See the `textContentHandler` option.

  static #textLayers = new Map();

  // [minerva] The text layers that the (non-collapsed) selection intersects, as
  // of the last "selectionchange"; see `isInUse()`.
  static #selectedTextLayers = null;

  static #selectionChangeAC = null;

  static #selectionCatcher = null; // [minerva] See `#showSelectionCatcher()`.

  /**
   * @param {TextLayerBuilderOptions} options
   */
  constructor({
    pdfPage,
    highlighter = null,
    accessibilityManager = null,
    enablePermissions = false,
    onAppend = null,
    abortSignal = null,
    textDecorator = null,
    copyTextTransform = null,
    textContentHandler = null,
    selectedText = null,
  }) {
    this.pdfPage = pdfPage;
    this.highlighter = highlighter;
    this.accessibilityManager = accessibilityManager;
    this.#enablePermissions = enablePermissions === true;
    this.#onAppend = onAppend;
    this.#abortSignal = abortSignal;
    this.#textDecorator = textDecorator; // [minerva]
    this.#copyTextTransform = copyTextTransform; // [minerva]
    this.#textContentHandler = textContentHandler; // [minerva]
    this.#selectedText = selectedText; // [minerva]

    this.div = document.createElement("div");
    // [minerva] Not focusable (upstream sets `tabIndex = 0`). WebKit clears the
    // text selection when a click moves focus to an element that doesn't hold
    // the selection's start, so with one focusable layer per page, a
    // Shift-click on another page dropped the selection instead of extending
    // it. Nothing needs the focus: WebKit scrolls by keyboard from the clicked
    // node, and the app routes its keys by the selection and the pointer.
    this.div.className = "textLayer";
  }

  /**
   * Renders the text layer.
   * @param {TextLayerBuilderRenderOptions} options
   * @returns {Promise<void>}
   */
  async render({ viewport, images, textContentParams = null }) {
    if (this.#renderingDone && this.#textLayer) {
      this.#textLayer.update({
        viewport,
      });
      this.show();
      return;
    }

    this.cancel();
    let textContentSource = this.pdfPage.streamTextContent(
      textContentParams || {
        includeMarkedContent: true,
        disableNormalization: true,
      }
    );
    // [minerva] See the `textContentHandler` option.
    const textContent = this.#textContentHandler
      ? { items: [], styles: Object.create(null) }
      : null;
    if (textContent) {
      textContentSource = collectTextContent(textContentSource, textContent);
    }
    this.#textLayer = new TextLayer({
      textContentSource,
      images,
      container: this.div,
      viewport,
    });

    const { textDivs, textContentItemsStr } = this.#textLayer;
    // [minerva] Filled in once rendered, see `#decorate()`.
    const decorations = this.#textDecorator ? [] : null;
    this.highlighter?.setTextMapping(
      textDivs,
      textContentItemsStr,
      decorations
    );
    this.accessibilityManager?.setTextMapping(textDivs);

    const textLayer = this.#textLayer; // [minerva]
    await this.#textLayer.render();
    if (this.#textLayer !== textLayer) {
      // [minerva] Cancelled (or re-rendered) while the finished render was
      // settling: `cancel()` can't reject an already-resolved promise. Going on
      // would re-append this layer's div, leak it in the global selection
      // listener's map and `enable()` the shared accessibility manager against
      // the *new* render's text divs (a stale aria-owns index throws there, or
      // its own `enable()` then throws "already enabled"). Abort, as a cancel
      // during rendering does.
      throw new AbortException("TextLayer task cancelled.");
    }
    this.#renderingDone = true;
    if (decorations) {
      this.#decorate(textDivs, textContentItemsStr, decorations); // [minerva]
    }

    const endOfContent = document.createElement("div");
    endOfContent.className = "endOfContent";
    this.div.append(endOfContent);

    this.#bindMouse(endOfContent);
    // Ensure that the textLayer is appended to the DOM *before* handling
    // e.g. a pending search operation.
    this.#onAppend?.(this.div);
    this.highlighter?.enable();
    this.accessibilityManager?.enable();

    if (textContent) {
      // [minerva] See the `textContentHandler` option. The embedder's errors
      // aren't the layer's.
      try {
        this.#textContentHandler(textContent, this.pdfPage);
      } catch (ex) {
        console.error("textContentHandler:", ex);
      }
    }
  }

  /**
   * [minerva] Whether the layer's text is all in the DOM.
   * @type {boolean}
   */
  get renderingDone() {
    return this.#renderingDone;
  }

  hide() {
    if (!this.div.hidden && this.#renderingDone) {
      // We turn off the highlighter in order to avoid to scroll into view an
      // element of the text layer which could be hidden.
      this.highlighter?.disable();
      this.div.hidden = true;
    }
  }

  show() {
    if (this.div.hidden && this.#renderingDone) {
      this.div.hidden = false;
      this.highlighter?.enable();
    }
  }

  /**
   * [minerva] Whether the user has (non-collapsed) text selected in any text
   * layer. Reads no layout (tracked by the "selectionchange" listener).
   * @type {boolean}
   */
  static get hasSelection() {
    return !!this.#selectedTextLayers?.size;
  }

  /**
   * [minerva] Whether the layer shows something that hiding it, even briefly,
   * would lose or make flicker: (part of) the user's text selection, or find
   * highlights. Reads no layout (the selection is tracked by the
   * "selectionchange" listener), so it's cheap while the DOM is being updated.
   * @returns {boolean}
   */
  isInUse() {
    if (this.div.hidden || !this.#renderingDone) {
      return false;
    }
    const { highlighter } = this;
    if (
      highlighter?.enabled &&
      highlighter.matches.length > 0 &&
      highlighter.findController?.highlightMatches
    ) {
      return true;
    }
    return !!TextLayerBuilder.#selectedTextLayers?.has(this.div);
  }

  /**
   * Cancel rendering of the text layer.
   */
  cancel() {
    this.#textLayer?.cancel();
    this.#textLayer = null;
    this.#renderingDone = false;
    this.div.replaceChildren();

    this.highlighter?.disable();
    this.accessibilityManager?.disable();
    TextLayerBuilder.#removeGlobalSelectionListener(this.div);
  }

  /**
   * Improves text selection by adding an additional div where the mouse was
   * clicked. This reduces flickering of the content if the mouse is slowly
   * dragged up or down.
   */
  #bindMouse(end) {
    const { div } = this;
    const abortSignal = this.#abortSignal;
    const opts = abortSignal ? { signal: abortSignal } : null;

    div.addEventListener(
      "mousedown",
      event => {
        // [minerva] A double or triple click on the layer's empty space (the
        // layer itself, or .endOfContent while selecting) selects nothing.
        // WebKit resolves a point there to the layer's first text position,
        // so it selected the page's first word, or its first paragraph, far
        // from the click.
        if (
          event.detail > 1 &&
          (event.target === div || event.target === end)
        ) {
          event.preventDefault();
          return;
        }
        div.classList.add("selecting");
      },
      opts
    );

    // [minerva] See `#showSelectionCatcher()`.
    div.addEventListener(
      "pointerdown",
      event => {
        TextLayerBuilder.#showSelectionCatcher(div, event);
      },
      opts
    );

    div.addEventListener(
      "copy",
      event => {
        if (!this.#enablePermissions) {
          const selection = document.getSelection();
          // [minerva] See the `selectedText` option.
          let text = removeNullCharacters(
            normalizeUnicode(
              this.#selectedText?.(selection) ?? selection.toString()
            )
          );
          // [minerva] See the `copyTextTransform` option.
          if (this.#copyTextTransform) {
            text = this.#copyTextTransform(text) ?? text;
          }
          event.clipboardData.setData("text/plain", text);
        }
        stopEvent(event);
      },
      opts
    );

    TextLayerBuilder.#textLayers.set(div, end);
    TextLayerBuilder.#enableGlobalSelectionListener(); // [minerva] No signal.
  }

  /**
   * [minerva] Renders the `textDecorator`'s ranges of each text item (once, as
   * the layer is first rendered: zooming lays the same spans out again), and
   * records them for the highlighter, which keeps them.
   */
  #decorate(textDivs, textContentItemsStr, decorations) {
    const decorator = this.#textDecorator;
    for (let i = 0, ii = textContentItemsStr.length; i < ii; i++) {
      const str = textContentItemsStr[i];
      const div = textDivs[i];
      if (!str || div.nodeType !== Node.ELEMENT_NODE) {
        continue;
      }
      const ranges = validateTextDecorations(decorator(str, i), str.length);
      if (!ranges) {
        continue;
      }
      decorations[i] = ranges;
      div.textContent = "";
      appendDecoratedText(div, str, 0, str.length, ranges);
    }
  }

  /**
   * [minerva] Keeps a drag-select that begins in a text layer inside its
   * viewer. Where the pointer travels outside the viewer's scroll container,
   * the browser extended the selection through the DOM to whatever text lay
   * there: a document's title above the viewer, an editor beside it. For the
   * drag, a transparent element in the text layer covers the window but for
   * the scroll container. It's shown in the top layer (a popover), so nothing
   * paints over it however the page stacks its layers, and the browser leaves
   * the selection where it was while the pointer is over it. Only for the
   * mouse: touch selects with handles, and a tap's mouse events come after its
   * pointerup.
   * @param {HTMLDivElement} textLayerDiv
   * @param {PointerEvent} event
   */
  static #showSelectionCatcher(textLayerDiv, event) {
    let catcher = this.#selectionCatcher;
    if (event.target === catcher) {
      // Left showing by a press whose release never arrived.
      this.#hideSelectionCatcher();
      return;
    }
    if (event.pointerType !== "mouse" || event.button !== 0 || event.ctrlKey) {
      return;
    }
    const scroller = textLayerDiv.closest(".pdfViewer")?.parentElement;
    if (!scroller || typeof textLayerDiv.showPopover !== "function") {
      return;
    }
    if (!catcher) {
      catcher = this.#selectionCatcher = document.createElement("div");
      catcher.className = "selectionCatcher";
      catcher.popover = "manual";
    }
    const { left, top, right, bottom } = scroller.getBoundingClientRect();
    catcher.style.clipPath =
      "polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, " +
      `${left}px ${top}px, ${left}px ${bottom}px, ${right}px ${bottom}px, ` +
      `${right}px ${top}px, ${left}px ${top}px)`;
    textLayerDiv.append(catcher); // Moving a popover hides it.
    try {
      catcher.showPopover();
    } catch {
      catcher.remove();
    }
  }

  // [minerva] See `#showSelectionCatcher()`.
  static #hideSelectionCatcher() {
    // Removing a popover from the document hides it.
    this.#selectionCatcher?.remove();
  }

  static #removeGlobalSelectionListener(textLayerDiv) {
    this.#textLayers.delete(textLayerDiv);
    this.#selectedTextLayers?.delete(textLayerDiv); // [minerva]

    if (this.#textLayers.size === 0) {
      this.#selectionChangeAC?.abort();
      this.#selectionChangeAC = null;
      this.#hideSelectionCatcher(); // [minerva]
    }
  }

  static #enableGlobalSelectionListener() {
    if (this.#selectionChangeAC) {
      // document-level event listeners already installed
      return;
    }
    this.#selectionChangeAC = new AbortController();
    // [minerva] Not tied to the `abortSignal` of whichever text layer happened
    // to install the listeners: they serve every text layer of every viewer on
    // the page, so aborting that one viewer's signal removed them for all the
    // others, while the non-null controller above stopped them ever being
    // re-installed. They go when the last text layer is cancelled, which
    // `PDFViewer.setDocument()` and `PDFViewer.destroy()` now do for all of a
    // viewer's pages.
    const { signal } = this.#selectionChangeAC;

    // [minerva] This runs for *every* registered text layer (up to the page
    // cache size per viewer) on every document pointerup, every keyup and every
    // selectionchange outside it, so skip the no-op writes: re-appending a node
    // that is already the last child still detaches and re-inserts it, and
    // `classList.remove()` rewrites the class attribute even when the token is
    // absent; both queue mutation records and invalidate style. (Clearing an
    // already-empty inline style property is a no-op in CSSOM.)
    const reset = (end, textLayer) => {
      if (typeof PDFJSDev === "undefined" || !PDFJSDev.test("MOZCENTRAL")) {
        if (end.parentNode !== textLayer || end.nextSibling) {
          textLayer.append(end);
        }
        end.style.width = "";
        end.style.height = "";
      }
      if (textLayer.classList.contains("selecting")) {
        textLayer.classList.remove("selecting");
      }
    };

    // [minerva] See `#showSelectionCatcher()`. In the capture phase, so that no
    // handler stopping the event can leave it covering the window; the event's
    // target and the browser's handling of it are settled before dispatch.
    for (const type of ["mouseup", "pointercancel", "dragstart"]) {
      document.addEventListener(type, () => this.#hideSelectionCatcher(), {
        capture: true,
        signal,
      });
    }

    let isPointerDown = false;
    document.addEventListener(
      "pointerdown",
      () => {
        isPointerDown = true;
      },
      { signal }
    );
    document.addEventListener(
      "pointerup",
      () => {
        isPointerDown = false;
        this.#textLayers.forEach(reset);
      },
      { signal }
    );
    window.addEventListener(
      "blur",
      () => {
        isPointerDown = false;
        this.#hideSelectionCatcher(); // [minerva]
        this.#textLayers.forEach(reset);
      },
      { signal }
    );
    document.addEventListener(
      "keyup",
      () => {
        if (!isPointerDown) {
          this.#textLayers.forEach(reset);
        }
      },
      { signal }
    );

    if (typeof PDFJSDev === "undefined" || !PDFJSDev.test("MOZCENTRAL")) {
      // eslint-disable-next-line no-var
      var isFirefoxOrModernChromium, prevRange;
    }

    document.addEventListener(
      "selectionchange",
      () => {
        const selection = document.getSelection();
        if (selection.rangeCount === 0) {
          this.#selectedTextLayers = null; // [minerva]
          this.#textLayers.forEach(reset);
          return;
        }

        // Even though the spec says that .rangeCount should be 0 or 1, Firefox
        // creates multiple ranges when selecting across multiple pages.
        // Make sure to collect all the .textLayer elements where the selection
        // is happening.
        const activeTextLayers = new Set();
        for (let i = 0; i < selection.rangeCount; i++) {
          const range = selection.getRangeAt(i);
          if (range.collapsed && !isPointerDown) {
            // A click's selectionchange can arrive after pointerup and restore
            // the selecting class. Ignore its collapsed range.
            // Keep non-collapsed ranges: Firefox selection caret drags can
            // change them without dispatching pointerdown.
            continue;
          }
          for (const textLayerDiv of this.#textLayers.keys()) {
            if (
              !activeTextLayers.has(textLayerDiv) &&
              range.intersectsNode(textLayerDiv)
            ) {
              activeTextLayers.add(textLayerDiv);
            }
          }
        }

        // [minerva] See `isInUse()`. A collapsed selection (a caret, e.g. after
        // a click) shows nothing.
        this.#selectedTextLayers = selection.isCollapsed
          ? null
          : activeTextLayers;

        for (const [textLayerDiv, endDiv] of this.#textLayers) {
          if (activeTextLayers.has(textLayerDiv)) {
            textLayerDiv.classList.add("selecting");
          } else {
            reset(endDiv, textLayerDiv);
          }
        }

        if (typeof PDFJSDev !== "undefined" && PDFJSDev.test("MOZCENTRAL")) {
          return;
        }
        if (isFirefoxOrModernChromium === undefined) {
          if (typeof PDFJSDev === "undefined" || !PDFJSDev.test("CHROME")) {
            isFirefoxOrModernChromium =
              getComputedStyle(
                this.#textLayers.values().next().value
              ).getPropertyValue("-moz-user-select") === "none";
          }
          if (
            (typeof PDFJSDev !== "undefined" && PDFJSDev.test("CHROME")) ||
            !isFirefoxOrModernChromium
          ) {
            // navigator.userAgentData is only available in secure contexts
            const chromiumVersion = navigator.userAgentData
              ? navigator.userAgentData.brands.find(
                  ({ brand }) => brand === "Chromium"
                )?.version
              : /\bChrome\/(\d+)\b/.exec(navigator.userAgent)?.[1];

            isFirefoxOrModernChromium =
              !!chromiumVersion && parseInt(chromiumVersion, 10) >= 148;
          }
        }
        if (isFirefoxOrModernChromium) {
          return;
        }

        // In browsers other than Firefox or Chromium 148+, when hovering over
        // an empty space (thus, on .endOfContent), the selection will expand to
        // cover all the text between the current selection and .endOfContent.
        // By moving .endOfContent to right after (or before, depending on which
        // side of the selection the user is moving), we limit the selection
        // jump to at most cover the entirety of the <span> where the selection
        // is being modified.
        const range = selection.getRangeAt(0);
        const modifyStart =
          prevRange &&
          (range.compareBoundaryPoints(Range.END_TO_END, prevRange) === 0 ||
            range.compareBoundaryPoints(Range.START_TO_END, prevRange) === 0);
        let anchor = modifyStart ? range.startContainer : range.endContainer;
        if (anchor.nodeType === Node.TEXT_NODE) {
          anchor = anchor.parentNode;
        }
        // [minerva] Unwrap every span nested in a text item (find highlights
        // and any embedder decoration, all marked `appended`), not just
        // `.highlight`: a selection ending inside one otherwise put
        // .endOfContent *inside* the glyph span. Also stops a whole-item
        // "highlight middle" div being unwrapped to the layer itself.
        while (anchor.classList?.contains("appended")) {
          anchor = anchor.parentNode;
        }
        if (!modifyStart && range.endOffset === 0) {
          do {
            while (!anchor.previousSibling) {
              anchor = anchor.parentNode;
            }
            anchor = anchor.previousSibling;
          } while (!anchor.childNodes.length);
        }

        const parentTextLayer = anchor.parentElement?.closest(".textLayer");
        const endDiv = this.#textLayers.get(parentTextLayer);
        if (endDiv) {
          endDiv.style.width = parentTextLayer.style.width;
          endDiv.style.height = parentTextLayer.style.height;
          endDiv.style.userSelect = "text";
          anchor.parentElement.insertBefore(
            endDiv,
            modifyStart ? anchor : anchor.nextSibling
          );
        }

        prevRange = range.cloneRange();
      },
      { signal }
    );
  }
}

export { TextLayerBuilder };
