/* Copyright 2014 Mozilla Foundation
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

/** @typedef {import("../src/display/api").PDFDocumentProxy} PDFDocumentProxy */
/** @typedef {import("../src/display/api").PDFPageProxy} PDFPageProxy */
// eslint-disable-next-line max-len
/** @typedef {import("../src/display/page_viewport").PageViewport} PageViewport */
// eslint-disable-next-line max-len
/** @typedef {import("../src/display/optional_content_config").OptionalContentConfig} OptionalContentConfig */
/** @typedef {import("./event_utils").EventBus} EventBus */
// eslint-disable-next-line max-len
/** @typedef {import("./pdf_find_controller").PDFFindController} PDFFindController */
// eslint-disable-next-line max-len
/** @typedef {import("./pdf_scripting_manager").PDFScriptingManager} PDFScriptingManager */
/** @typedef {import("./pdf_link_service.js").PDFLinkService} PDFLinkService */
// eslint-disable-next-line max-len
/** @typedef {import("./base_download_manager.js").BaseDownloadManager} BaseDownloadManager */
/** @typedef {import("./l10n.js").L10n} L10n */
// [minerva] See the `prerenderPages` option.
// eslint-disable-next-line max-len
/** @typedef {import("./pdf_rendering_queue.js").PreRenderPages} PreRenderPages */
// [minerva] See the `textLayerOptions` option.
/** @typedef {import("./text_layer_builder.js").TextDecorator} TextDecorator */
// eslint-disable-next-line max-len
/** @typedef {import("./text_layer_builder.js").TextContentHandler} TextContentHandler */

import {
  AnnotationEditorType,
  AnnotationEditorUIManager,
  AnnotationMode,
  makeArr,
  MathClamp,
  PermissionFlag,
  PixelsPerInch,
  shadow,
  stopEvent,
  version,
} from "pdfjs-lib";
import {
  binarySearchFirstItem, // [minerva] See `#getZoomAnchor()`.
  DEFAULT_SCALE,
  DEFAULT_SCALE_DELTA,
  DEFAULT_SCALE_VALUE,
  docStyle,
  getVisibleElements,
  isPortraitOrientation,
  isValidRotation,
  isValidScrollMode,
  isValidSpreadMode,
  MAX_AUTO_SCALE,
  MAX_SCALE,
  MIN_SCALE,
  PresentationModeState,
  removeNullCharacters,
  SCROLLBAR_PADDING,
  scrollIntoView,
  ScrollMode,
  SpreadMode,
  TextLayerMode,
  UNKNOWN_SCALE,
  VERTICAL_PADDING,
  watchScroll,
} from "./ui_utils.js";
import { AppOptions } from "./app_options.js"; // [minerva]
import { GenericL10n } from "web-null_l10n";
import { internalOpt } from "./internal_evt.js";
import { PDFPageView } from "./pdf_page_view.js";
import { PDFRenderingQueue } from "./pdf_rendering_queue.js";
import { RenderingStates } from "./renderable_view.js";
import { SimpleLinkService } from "./pdf_link_service.js";
import { TextLayerBuilder } from "./text_layer_builder.js"; // [minerva]

const DEFAULT_CACHE_SIZE = 10;

// [minerva] See the `refitOnResize` option: the shortest time between two
// refits while the container keeps being resized, and how long the pages are
// only CSS-scaled after the last one.
const REFIT_ON_RESIZE_INTERVAL = 100;
const REFIT_ON_RESIZE_DRAWING_DELAY = 150;

const PagesCountLimit = {
  FORCE_SCROLL_MODE_PAGE: 10000,
  FORCE_LAZY_PAGE_INIT: 5000,
  PAUSE_EAGER_PAGE_INIT: 250,
};

function isValidAnnotationEditorMode(mode) {
  return (
    Object.values(AnnotationEditorType).includes(mode) &&
    mode !== AnnotationEditorType.DISABLE
  );
}

// [minerva] See the `fitPadding` option: "auto", a `{ h, v }` object of
// finite, non-negative numbers, or `null`.
function normalizeFitPadding(value) {
  if (value === "auto") {
    return value;
  }
  if (typeof value === "object" && value !== null) {
    const toPadding = n => (Number.isFinite(n) && n > 0 ? n : 0);
    return { h: toPadding(value.h), v: toPadding(value.v) };
  }
  return null;
}

/**
 * @typedef {object} PDFViewerOptions
 * @property {HTMLDivElement} container - The container for the viewer element.
 * @property {HTMLDivElement} [viewer] - The viewer element.
 * @property {EventBus} eventBus - The application event bus.
 * @property {PDFLinkService} [linkService] - The navigation/linking service.
 * @property {BaseDownloadManager} [downloadManager] - The download manager
 *   component.
 * @property {PDFFindController} [findController] - The find controller
 *   component.
 * @property {PDFScriptingManager} [scriptingManager] - The scripting manager
 *   component.
 * @property {PDFRenderingQueue} [renderingQueue] - The rendering queue object.
 * @property {boolean} [removePageBorders] - Removes the border shadow around
 *   the pages. The default value is `false`.
 * @property {number} [textLayerMode] - Controls if the text layer used for
 *   selection and searching is created. The constants from {TextLayerMode}
 *   should be used. The default value is `TextLayerMode.ENABLE`.
 * @property {number} [annotationMode] - Controls if the annotation layer is
 *   created, and if interactive form elements or `AnnotationStorage`-data are
 *   being rendered. The constants from {@link AnnotationMode} should be used;
 *   see also {@link RenderParameters} and {@link GetOperatorListParameters}.
 *   The default value is `AnnotationMode.ENABLE_FORMS`.
 * @property {number} [annotationEditorMode] - Enables the creation and editing
 *   of new Annotations. The constants from {@link AnnotationEditorType} should
 *   be used. The default value is `AnnotationEditorType.NONE`.
 * @property {string} [annotationEditorHighlightColors] - A comma separated list
 *   of colors to propose to highlight some text in the pdf.
 * @property {string} [imageResourcesPath] - Path for image resources, mainly
 *   mainly for annotation icons. Include trailing slash.
 * @property {boolean} [enablePrintAutoRotate] - Enables automatic rotation of
 *   landscape pages upon printing. The default is `false`.
 * @property {number} [maxCanvasPixels] - The maximum supported canvas size in
 *   total pixels, i.e. width * height. Use `-1` for no limit, or `0` for
 *   CSS-only zooming. The default value is 4096 * 8192 (32 mega-pixels).
 * @property {number} [maxCanvasDim] - The maximum supported canvas dimension,
 *   in either width or height. Use `-1` for no limit.
 *   The default value is 32767.
 * @property {number} [capCanvasAreaFactor] - Cap the canvas area to the
 *   viewport increased by the value in percent. Use `-1` for no limit.
 *   The default value is 200%.
 * @property {boolean} [enableDetailCanvas] - When enabled, if the rendered
 *   pages would need a canvas that is larger than `maxCanvasPixels` or
 *   `maxCanvasDim`, it will draw a second canvas on top of the CSS-zoomed one,
 *   that only renders the part of the page that is close to the viewport.
 *   The default value is `true`.
 * @property {boolean} [enableSelectionRendering] - Enables rendering of text
 *   selections in the draw layer.
 *   The default value is `true`.
 * @property {number} [imagesRightClickMinSize] - All images whose width and
 *  height are at least this value (in pixels) will be lazily inserted in the
 *  dom to allow right-clicking and saving them. Use `-1` to disable this.
 * @property {boolean} [enableOptimizedPartialRendering] - When enabled, PDF
 *   rendering will keep track of which areas of the page each PDF operation
 *   affects. Then, when rendering a partial page (if `enableDetailCanvas` is
 *   enabled), it will only run through the operations that affect that portion.
 * @property {L10n} [l10n] - Localization service.
 * @property {boolean} [enablePermissions] - Enables PDF document permissions,
 *   when they exist. The default value is `false`.
 * @property {object} [pageColors] - Overwrites background and foreground colors
 *   with user defined ones in order to improve readability in high contrast
 *   mode.
 * @property {boolean} [supportsPinchToZoom] - Enable zooming on pinch gesture.
 *   The default value is `true`.
 * @property {boolean} [enableAutoLinking] - Enable creation of hyperlinks from
 *   text that look like URLs. The default value is `true`.
 * @property {number} [minDurationToUpdateCanvas] - Minimum duration to wait
 *   before updating the canvas. The default value is `500`.
 * @property {boolean} [enableRootContainerHeightCss] - ([minerva] local
 *   option.) Keep the `--viewer-container-height` CSS variable on the document
 *   root element in sync with the height of the `container`, for UI outside of
 *   the viewer that depends on it (e.g. the sidebar and menus of the default
 *   viewer). When disabled, the variable is set on the `viewer` element
 *   instead, and is only kept up-to-date while in presentation mode (its only
 *   use in `pdf_viewer.css`); this avoids invalidating the style of the whole
 *   document, including every other viewer's text layer, on each resize.
 *   The default value is `false`.
 * @property {PreRenderPages} [prerenderPages] - ([minerva] local option.) How
 *   many pages to render around the visible ones once those have rendered, so
 *   that scrolling either way reveals pages that are already drawn: `lead`
 *   pages after them in the scroll direction and `trail` pages before them,
 *   nearest first. In spread modes, except with horizontal scrolling, one more
 *   page is rendered ahead (as by default). While zooming, and while scrolling
 *   too fast for the zoomed-in detail views to keep up, only the default page
 *   ahead is rendered. The page cache grows when needed to hold the visible
 *   pages plus this window, so that rendering it never evicts a page it still
 *   needs. The default value is `null`, i.e. one page ahead (two in the spread
 *   modes above).
 * @property {number} [pageCacheSize] - ([minerva] local option.) The minimum
 *   number of rendered pages to keep (with their canvases and layers) before
 *   the least recently rendered ones are destroyed. The cache always holds at
 *   least twice the number of visible pages plus one, and every page that the
 *   rendering queue renders for the current position (see `prerenderPages`).
 *   The default value is `10`.
 * @property {number} [maxPixelRatio] - ([minerva] local option.) The maximum
 *   device pixel ratio to render the page canvases at, e.g. `2` renders 4/9 of
 *   the pixels of a 3x screen. It doesn't apply to the zoomed-in detail views
 *   (see `enableDetailCanvas`), which keep the full device pixel ratio. Use
 *   `-1` for no limit. The default value is `-1`, except on phones (`2`).
 * @property {number} [lazyPageInitThreshold] - ([minerva] local option.) The
 *   number of pages above which the pages of a document aren't all loaded once
 *   its first page has rendered (which gives every page its real size, and is
 *   needed for printing), but only as they are rendered. The default value is
 *   `5000`.
 * @property {boolean} [recordImageCoordinates] - ([minerva] local option.)
 *   Record where each page's images are drawn as it is first rendered; see the
 *   `recordImageCoordinates` option of `PDFPageView`. The default value is
 *   `false`.
 * @property {boolean} [enableAppLayer] - ([minerva] local option.) Give each
 *   page an `appLayer` element for the embedder's own per-page content, kept
 *   when the pages are zoomed or rotated; see the `enableAppLayer` option of
 *   `PDFPageView`. The default value is `false`.
 * @property {boolean} [deferHiddenLayers] - ([minerva] local option.) Pages
 *   pre-rendered while off-screen (see `prerenderPages`) draw only their
 *   canvas; their text, annotation and structure-tree layers are built once
 *   they're visible and scrolling has settled (or at once while text is being
 *   selected). Keeps that DOM work from competing with scrolling. The default
 *   value is `false`.
 * @property {"auto"|FitPadding|null} [fitPadding] - ([minerva] local option.)
 *   The space, in CSS pixels, that the "page-width", "page-height", "page-fit"
 *   and "auto" zoom values (and "FitR" destinations) leave around the page(s)
 *   in the container. `null` keeps the built-in values: 40 pixels across the
 *   scroll direction, for a scrollbar, and 5 along it. "auto" leaves just
 *   what the layout needs across the scroll direction, measured from the CSS
 *   (the page borders, the margins around the pages and the container's
 *   padding, plus one pixel for rounding), so that "page-width" pages are as
 *   wide as fits in the container (for a host whose scrollbars take no space);
 *   it keeps the built-in values with `ScrollMode.HORIZONTAL`. A `{ h, v }`
 *   object sets the horizontal and vertical space in every scroll mode. See
 *   also the `fitPadding` property. The default value is `null`.
 * @property {"width"|"both"|false} [refitOnResize] - ([minerva] local option.)
 *   Apply the zoom value again when the container is resized, if it's one of
 *   the named values ("page-width" etc.): on any change of its width
 *   ("width") or of either dimension ("both"). Keeps the position in the
 *   document. While the container keeps being resized (e.g. a splitter being
 *   dragged), the pages are refitted at most every 100 ms, and only redrawn
 *   once it has stopped. The default value is `false`.
 * @property {number|string} [minScale] - ([minerva] local option.) The
 *   smallest scale that a numeric zoom (the `currentScale` and
 *   `currentScaleValue` setters, `updateScale()`, destinations) can set: a
 *   number, or a named zoom value (e.g. "page-width") evaluated each time. The
 *   named values themselves aren't limited. See `clampScale()`. The default
 *   value is `null`, i.e. no limit beyond `updateScale()`'s own.
 * @property {number|string} [maxScale] - ([minerva] local option.) The largest
 *   scale that a numeric zoom can set, as `minScale`. The default value is
 *   `null`.
 * @property {TextLayerOptions} [textLayerOptions] - ([minerva] local option.)
 *   Hooks for the pages' text layers: see `TextLayerOptions`. The default
 *   value is `null`.
 * @property {FindMatchScroll} [findMatchScroll] - ([minerva] local option.)
 *   Scroll the selected find match into view within the container (see
 *   `PDFFindController.onScrollMatchIntoView`), rather than with the native
 *   `Element.scrollIntoView()`, which scrolls every scrollable ancestor (the
 *   page included). A match on a page that is visible is then scrolled to
 *   from where the view is, without first jumping to the top of its page. The
 *   default value is `null`, i.e. upstream's behavior.
 */

/**
 * @typedef {object} FitPadding
 * @property {number} h - The horizontal space, in CSS pixels.
 * @property {number} v - The vertical space, in CSS pixels.
 */

/**
 * @typedef {object} TextLayerOptions
 * @property {TextDecorator} [textDecorator] - See `TextLayerBuilder`.
 * @property {TextContentHandler} [textContentHandler] - See
 *   `TextLayerBuilder`.
 * @property {function(string): string} [copyTextTransform] - See
 *   `TextLayerBuilder`. Not used when the whole document is copied (select
 *   all).
 */

/**
 * @typedef {object} FindMatchScroll
 * @property {number} [viewportFraction] - Where the match lands: this fraction
 *   of the container's height (below its `scroll-padding-top`, see
 *   `scrollPageIntoView`) from the top. The default value is `0`.
 * @property {string} [behavior] - The `ScrollBehavior`, e.g. "smooth" (made
 *   instant when the user prefers reduced motion, or over long distances).
 *   The default value is `null`, i.e. instant.
 */

/**
 * [minerva] The nodes the document's text selection starts and ends in, or
 * `null` without a non-collapsed selection. Reads no layout.
 * @returns {Array<Node>|null}
 */
function selectionEndNodes() {
  const selection = globalThis.document?.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null;
  }
  const first = selection.getRangeAt(0);
  const last = selection.getRangeAt(selection.rangeCount - 1);
  return [first.startContainer, last.endContainer];
}

/**
 * [minerva] The text of `range` within `textLayer`: the characters of its text
 * nodes, and a line break for each `<br>` (which ends a line in a text layer),
 * as the selection's own text has them.
 * @param {Range} range
 * @param {HTMLElement} textLayer
 * @returns {string}
 */
function rangeTextIn(range, textLayer) {
  const walker = document.createTreeWalker(
    textLayer,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT
  );
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!range.intersectsNode(node)) {
      continue;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      const start = node === range.startContainer ? range.startOffset : 0;
      const end = node === range.endContainer ? range.endOffset : node.length;
      text += node.data.slice(start, end);
    } else if (node.nodeName === "BR") {
      text += "\n";
    }
  }
  return text;
}

class PDFPageViewBuffer {
  // Here we rely on the fact that `Set`s preserve the insertion order.
  #buf = new Set();

  #size = 0;

  constructor(size) {
    this.#size = size;
  }

  push(view) {
    const buf = this.#buf;
    if (buf.has(view)) {
      buf.delete(view); // Move the view to the "end" of the buffer.
    }
    buf.add(view);

    this.#evict(); // [minerva]
  }

  /**
   * After calling resize, the size of the buffer will be `newSize`.
   * The optional parameter `idsToKeep` is, if present, a Set of page-ids to
   * push to the back of the buffer, delaying their destruction. The size of
   * `idsToKeep` has no impact on the final size of the buffer; if `idsToKeep`
   * is larger than `newSize`, some of those pages will be destroyed anyway.
   */
  resize(newSize, idsToKeep = null) {
    this.#size = newSize;

    const buf = this.#buf;
    if (idsToKeep) {
      const ii = buf.size;
      let i = 1;
      for (const view of buf) {
        if (idsToKeep.has(view.id)) {
          buf.delete(view); // Move the view to the "end" of the buffer.
          buf.add(view);
        }
        if (++i > ii) {
          break;
        }
      }
    }

    this.#evict(); // [minerva]
  }

  has(view) {
    return this.#buf.has(view);
  }

  [Symbol.iterator]() {
    return this.#buf.keys();
  }

  /**
   * [minerva] Destroys the least recently pushed views until the buffer holds
   * `#size` of them, not counting (and never destroying) a page that holds
   * either end of the user's text selection. Destroying that page removes the
   * text node the selection starts or ends in, so the selection collapsed as
   * soon as a long scroll had gone a page-cache's worth of pages from where it
   * began, and a Shift-click there could no longer extend it. Those (at most
   * two) pages are kept on top of the size, so the window of pages the cache
   * keeps for rendering doesn't shrink.
   */
  #evict() {
    const buf = this.#buf;
    if (buf.size <= this.#size) {
      return;
    }
    const ends = selectionEndNodes();
    const kept = new Set();
    if (ends) {
      for (const view of buf) {
        if (ends.some(node => view.div.contains(node))) {
          kept.add(view);
        }
      }
    }
    while (buf.size > this.#size + kept.size) {
      for (const view of buf) {
        if (!kept.has(view)) {
          view.destroy();
          buf.delete(view);
          break;
        }
      }
    }
  }

  /**
   * [minerva] The number of views the buffer holds before it destroys the
   * least recently pushed one, i.e. the size given to the constructor or to the
   * last `resize()` (not the number of views it currently holds).
   * @type {number}
   */
  get capacity() {
    return this.#size;
  }
}

/**
 * Simple viewer control to display PDF content/pages.
 */
class PDFViewer {
  #buffer = null;

  #altTextManager = null;

  #annotationEditorHighlightColors = null;

  #annotationEditorMode = AnnotationEditorType.NONE;

  #annotationEditorUIManager = null;

  #annotationMode = AnnotationMode.ENABLE_FORMS;

  #commentManager = null;

  #containerTopLeft = null;

  #editorUndoBar = null;

  #enableHighlightFloatingButton = false;

  #enablePermissions = false;

  #enableUpdatedAddImage = false;

  #enableNewAltTextWhenAddingImage = false;

  #enableAutoLinking = true;

  #abortSignal = null;

  #eventAC = null;

  #minDurationToUpdateCanvas = 0;

  #mlManager = null;

  // The scroll position wanted by `panBy`, with its fractions.
  #panPosition = [NaN, NaN];

  #printingAllowed = true;

  #scrollTimeoutId = null;

  #staleLocation = false;

  #switchAnnotationEditorModeAC = null;

  #switchAnnotationEditorModeTimeoutId = null;

  #copyAllInProgress = false;

  #hiddenCopyElement = null;

  #previousContainerHeight = 0;

  // [minerva] See the `enableRootContainerHeightCss` option.
  #enableRootContainerHeightCss = false;

  // [minerva] See `destroy()`: removes the viewer's own listeners, and makes
  // `update()` and `forceRendering()` no-ops.
  #destroyAC = new AbortController();

  #destroyed = false;

  // [minerva] Whether `destroy()` tears down `this.l10n` (only if the viewer
  // created it).
  #ownsL10n = false;

  // [minerva] See `releaseRenderingResources()`: no new renders start until
  // the next `update()`.
  #renderingReleased = false;

  // [minerva] See `renderingPaused`.
  #renderingPaused = false;

  // [minerva] See the `prerenderPages`, `pageCacheSize` and
  // `lazyPageInitThreshold` options.
  #prerenderPages = null;

  #pageCacheSize = DEFAULT_CACHE_SIZE;

  #lazyPageInitThreshold = PagesCountLimit.FORCE_LAZY_PAGE_INIT;

  #enableAppLayer = false; // [minerva] See the `enableAppLayer` option.

  #deferHiddenLayers = false; // [minerva] See the `deferHiddenLayers` option.

  // [minerva] See the `recordImageCoordinates` option.
  #recordImageCoordinates = false;

  #textLayerOptions = null; // [minerva] See the `textLayerOptions` option.

  // [minerva] The text of the pages a selection spans, by page number (`null`
  // while it's being fetched). See `#selectedText()`.
  #pageTexts = new Map();

  // [minerva] The ids of the pages visible at the last `update()`; see
  // `deferHiddenLayers`.
  #visibleIds = null;

  // [minerva] See the `fitPadding` and `refitOnResize` options.
  #fitPadding = null;

  #fitPaddingCache = null;

  #refitOnResize = false;

  #lastRefitTime = -Infinity;

  #resizeRafId = null;

  #resizeTimeoutId = null;

  // [minerva] See `liveRefit`.
  #liveRefit = false;

  // [minerva] The container's `clientWidth` and `clientHeight` as of its last
  // resize, for `clampScale()`, which mustn't force a layout.
  #containerSize = null;

  // [minerva] The scale and scroll position waiting for the container to be
  // laid out, see `#applyPendingView()`.
  #pendingScaleValue = null;

  #pendingScroll = null;

  #applyingPendingView = false;

  // [minerva] The scale preview shown by `previewScale()`, see there.
  #zoomPreview = null;

  #resizeObserver = new ResizeObserver(this.#resizeObserverCallback.bind(this));

  #scrollModePageState = null;

  #scaleTimeoutId = null;

  #signatureManager = null;

  #supportsPinchToZoom = true;

  #textLayerMode = TextLayerMode.ENABLE;

  #viewerAlert = null;

  #copiedPageViews = null;

  #savedPageViews = null;

  #deletedPageNumbers = null;

  /**
   * @param {PDFViewerOptions} options
   */
  constructor(options) {
    const viewerVersion =
      typeof PDFJSDev !== "undefined" ? PDFJSDev.eval("BUNDLE_VERSION") : null;
    if (version !== viewerVersion) {
      throw new Error(
        `The API version "${version}" does not match the Viewer version "${viewerVersion}".`
      );
    }

    this.container = options.container;
    this.viewer = options.viewer || options.container.firstElementChild;
    this.#viewerAlert = options.viewerAlert || null;

    if (typeof PDFJSDev === "undefined" || PDFJSDev.test("GENERIC")) {
      if (this.container?.tagName !== "DIV" || this.viewer?.tagName !== "DIV") {
        throw new Error("Invalid `container` and/or `viewer` option.");
      }

      if (
        this.container.offsetParent &&
        getComputedStyle(this.container).position !== "absolute"
      ) {
        throw new Error("The `container` must be absolutely positioned.");
      }
    }
    this.#resizeObserver.observe(this.container);

    this.eventBus = options.eventBus;
    this.linkService = options.linkService || new SimpleLinkService();
    this.downloadManager = options.downloadManager || null;
    this.findController = options.findController || null;
    this.#altTextManager = options.altTextManager || null;
    this.#commentManager = options.commentManager || null;
    this.#signatureManager = options.signatureManager || null;
    this.#editorUndoBar = options.editorUndoBar || null;

    if (this.findController) {
      this.findController.onIsPageVisible = pageNumber =>
        this._getVisiblePages().ids.has(pageNumber);
      // [minerva] See the `findMatchScroll` option.
      if (options.findMatchScroll) {
        const { viewportFraction = 0, behavior = null } =
          options.findMatchScroll;
        this.findController.onScrollMatchIntoView = ({ element }) =>
          this.#scrollElementIntoView(element, { viewportFraction, behavior });
      }
    }
    this._scriptingManager = options.scriptingManager || null;
    this.#textLayerMode = options.textLayerMode ?? TextLayerMode.ENABLE;
    this.#annotationMode =
      options.annotationMode ?? AnnotationMode.ENABLE_FORMS;
    this.#annotationEditorMode =
      options.annotationEditorMode ?? AnnotationEditorType.NONE;
    this.#annotationEditorHighlightColors =
      options.annotationEditorHighlightColors || null;
    this.#enableHighlightFloatingButton =
      options.enableHighlightFloatingButton === true;
    this.#enableUpdatedAddImage = options.enableUpdatedAddImage === true;
    this.#enableNewAltTextWhenAddingImage =
      options.enableNewAltTextWhenAddingImage === true;
    this.imageResourcesPath = options.imageResourcesPath || "";
    this.enablePrintAutoRotate = options.enablePrintAutoRotate || false;
    if (typeof PDFJSDev === "undefined" || PDFJSDev.test("GENERIC")) {
      this.removePageBorders = options.removePageBorders || false;
    }
    this.maxCanvasPixels = options.maxCanvasPixels;
    this.maxPixelRatio = options.maxPixelRatio; // [minerva]
    this.maxCanvasDim = options.maxCanvasDim;
    this.capCanvasAreaFactor = options.capCanvasAreaFactor;
    this.enableDetailCanvas = options.enableDetailCanvas ?? true;
    this.enableOptimizedPartialRendering =
      options.enableOptimizedPartialRendering ?? false;
    this.enableSelectionRendering = options.enableSelectionRendering !== false;
    this.imagesRightClickMinSize = options.imagesRightClickMinSize ?? -1;
    this.l10n = options.l10n;
    if (typeof PDFJSDev === "undefined" || PDFJSDev.test("GENERIC")) {
      this.l10n ||= new GenericL10n();
    }
    this.#ownsL10n = !!this.l10n && this.l10n !== options.l10n; // [minerva]
    this.#enablePermissions = options.enablePermissions || false;
    this.pageColors = options.pageColors || null;
    this.#mlManager = options.mlManager || null;
    this.#supportsPinchToZoom = options.supportsPinchToZoom !== false;
    this.#enableAutoLinking = options.enableAutoLinking !== false;
    this.#minDurationToUpdateCanvas = options.minDurationToUpdateCanvas ?? 500;
    // [minerva] Off by default: an embedded viewer shouldn't restyle <html>.
    this.#enableRootContainerHeightCss =
      options.enableRootContainerHeightCss === true;
    // [minerva] Page counts: ignore anything but finite, non-negative numbers.
    const toCount = n => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
    const { prerenderPages, pageCacheSize } = options;
    if (prerenderPages) {
      this.#prerenderPages = {
        lead: toCount(prerenderPages.lead),
        trail: toCount(prerenderPages.trail),
      };
    }
    if (toCount(pageCacheSize) > 0) {
      this.#pageCacheSize = toCount(pageCacheSize);
    }
    this.#lazyPageInitThreshold =
      options.lazyPageInitThreshold ?? AppOptions.get("lazyPageInitThreshold");
    this.#enableAppLayer = options.enableAppLayer === true; // [minerva]
    this.#deferHiddenLayers = options.deferHiddenLayers === true; // [minerva]
    // [minerva]
    this.#recordImageCoordinates = options.recordImageCoordinates === true;
    this.#textLayerOptions = options.textLayerOptions || null; // [minerva]
    // [minerva] See the `fitPadding`, `refitOnResize`, `minScale` and
    // `maxScale` options.
    this.#fitPadding = normalizeFitPadding(options.fitPadding);
    this.#refitOnResize =
      options.refitOnResize === "width" || options.refitOnResize === "both"
        ? options.refitOnResize
        : false;
    /** @type {number|string|null} */
    this.minScale = options.minScale ?? null;
    /** @type {number|string|null} */
    this.maxScale = options.maxScale ?? null;

    this.defaultRenderingQueue = !options.renderingQueue;
    if (
      (typeof PDFJSDev === "undefined" || PDFJSDev.test("GENERIC")) &&
      this.defaultRenderingQueue
    ) {
      // Custom rendering queue is not specified, using default one
      this.renderingQueue = new PDFRenderingQueue();
      this.renderingQueue.setViewer(this);
    } else {
      this.renderingQueue = options.renderingQueue;
    }

    const { abortSignal } = options;
    this.#abortSignal = abortSignal || null;
    abortSignal?.addEventListener(
      "abort",
      () => {
        this.#resizeObserver.disconnect();
        this.#resizeObserver = null;
      },
      { once: true }
    );

    this.scroll = watchScroll(
      this.container,
      this._scrollUpdate.bind(this),
      // [minerva] Also removed by `destroy()`.
      abortSignal
        ? AbortSignal.any([abortSignal, this.#destroyAC.signal])
        : this.#destroyAC.signal
    );
    this.presentationModeState = PresentationModeState.UNKNOWN;
    this._resetView();

    if (
      (typeof PDFJSDev === "undefined" || PDFJSDev.test("GENERIC")) &&
      this.removePageBorders
    ) {
      this.viewer.classList.add("removePageBorders");
    }

    this.#updateContainerHeightCss();

    // Trigger API-cleanup, once thumbnail rendering has finished,
    // if the relevant pageView is *not* cached in the buffer.
    this.eventBus.on(
      "thumbnailrendered",
      ({ pageNumber, pdfPage }) => {
        const pageView = this._pages[pageNumber - 1];
        if (!this.#buffer.has(pageView)) {
          pdfPage?.cleanup();
        }
      },
      // [minerva] Removed by `destroy()`.
      { signal: this.#destroyAC.signal, ...internalOpt }
    );

    if (
      (typeof PDFJSDev === "undefined" || PDFJSDev.test("GENERIC")) &&
      !options.l10n
    ) {
      // Ensure that Fluent is connected in e.g. the COMPONENTS build.
      this.l10n.translate(this.container);
    }
  }

  get printingAllowed() {
    return this.#printingAllowed;
  }

  get pagesCount() {
    return this._pages.length;
  }

  getPageView(index) {
    return this._pages[index];
  }

  getCachedPageViews() {
    return new Set(this.#buffer);
  }

  /**
   * @type {boolean} - True if all {PDFPageView} objects are initialized.
   */
  get pageViewsReady() {
    // Prevent printing errors when 'disableAutoFetch' is set, by ensuring
    // that *all* pages have in fact been completely loaded.
    return this._pages.every(pageView => pageView?.pdfPage);
  }

  /**
   * Clear text selections within the viewer.
   */
  clearSelection() {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed) {
      return;
    }

    for (let i = 0, ii = selection.rangeCount; i < ii; i++) {
      if (selection.getRangeAt(i).intersectsNode(this.viewer)) {
        // `empty()` is non-standard; `removeAllRanges()` is the standard API.
        selection.removeAllRanges?.();
        selection.empty?.();
        return;
      }
    }
  }

  /**
   * @type {boolean}
   */
  get renderForms() {
    return this.#annotationMode === AnnotationMode.ENABLE_FORMS;
  }

  /**
   * @type {boolean}
   */
  get enableScripting() {
    return !!this._scriptingManager;
  }

  /**
   * @type {number}
   */
  get currentPageNumber() {
    return this._currentPageNumber;
  }

  /**
   * @param {number} val - The page number.
   */
  set currentPageNumber(val) {
    if (!Number.isInteger(val)) {
      throw new Error("Invalid page number.");
    }
    if (!this.pdfDocument) {
      return;
    }
    if (this._currentPageNumber !== val) {
      this.clearSelection();
    }
    // The intent can be to just reset a scroll position and/or scale.
    if (!this._setCurrentPageNumber(val, /* resetCurrentPageView = */ true)) {
      console.error(`currentPageNumber: "${val}" is not a valid page.`);
    }
  }

  /**
   * @returns {boolean} Whether the pageNumber is valid (within bounds).
   * @private
   */
  _setCurrentPageNumber(val, resetCurrentPageView = false) {
    if (this._currentPageNumber === val) {
      if (resetCurrentPageView) {
        this.#resetCurrentPageView();
      }
      return true;
    }

    if (!(0 < val && val <= this.pagesCount)) {
      return false;
    }
    const previous = this._currentPageNumber;
    this._currentPageNumber = val;

    this.eventBus.dispatch("pagechanging", {
      source: this,
      pageNumber: val,
      pageLabel: this._pageLabels?.[val - 1] ?? null,
      previous,
    });

    if (resetCurrentPageView) {
      this.#resetCurrentPageView();
    }
    return true;
  }

  /**
   * @type {string|null} Returns the current page label, or `null` if no page
   *   labels exist.
   */
  get currentPageLabel() {
    return this._pageLabels?.[this._currentPageNumber - 1] ?? null;
  }

  /**
   * @param {string} val - The page label.
   */
  set currentPageLabel(val) {
    if (!this.pdfDocument) {
      return;
    }
    let page = val | 0; // Fallback page number.
    if (this._pageLabels) {
      const i = this._pageLabels.indexOf(val);
      if (i >= 0) {
        page = i + 1;
      }
    }
    if (this._currentPageNumber !== page) {
      this.clearSelection();
    }
    // The intent can be to just reset a scroll position and/or scale.
    if (!this._setCurrentPageNumber(page, /* resetCurrentPageView = */ true)) {
      console.error(`currentPageLabel: "${val}" is not a valid page.`);
    }
  }

  /**
   * @type {number}
   */
  get currentScale() {
    return this._currentScale !== UNKNOWN_SCALE
      ? this._currentScale
      : DEFAULT_SCALE;
  }

  /**
   * @param {number} val - Scale of the pages in percents.
   */
  set currentScale(val) {
    if (isNaN(val)) {
      throw new Error("Invalid numeric scale.");
    }
    if (!this.pdfDocument) {
      return;
    }
    this.#setScale(val, { noScroll: false });
  }

  /**
   * @type {string}
   */
  get currentScaleValue() {
    return this._currentScaleValue;
  }

  /**
   * @param {string} val - The scale of the pages (in percent or predefined
   *   value).
   */
  set currentScaleValue(val) {
    if (!this.pdfDocument) {
      return;
    }
    this.#setScale(val, { noScroll: false });
  }

  /**
   * @type {number}
   */
  get pagesRotation() {
    return this._pagesRotation;
  }

  /**
   * @param {number} rotation - The rotation of the pages (0, 90, 180, 270).
   */
  set pagesRotation(rotation) {
    if (!isValidRotation(rotation)) {
      throw new Error("Invalid pages rotation angle.");
    }
    if (!this.pdfDocument) {
      return;
    }
    // Normalize the rotation, by clamping it to the [0, 360) range.
    rotation %= 360;
    if (rotation < 0) {
      rotation += 360;
    }
    if (this._pagesRotation === rotation) {
      return; // The rotation didn't change.
    }
    this.clearSelection();
    this._pagesRotation = rotation;
    this.#clearZoomPreview(); // [minerva] See `previewScale()`.

    const pageNumber = this._currentPageNumber;

    this.refresh(true, { rotation });

    // Prevent errors in case the rotation changes *before* the scale has been
    // set to a non-default value.
    if (this._currentScaleValue) {
      this.#setScale(this._currentScaleValue, { noScroll: true });
    }

    this.eventBus.dispatch("rotationchanging", {
      source: this,
      pagesRotation: rotation,
      pageNumber,
    });

    if (this.defaultRenderingQueue) {
      this.update();
    }
  }

  get firstPagePromise() {
    return this.pdfDocument ? this._firstPageCapability.promise : null;
  }

  get onePageRendered() {
    return this.pdfDocument ? this._onePageRenderedCapability.promise : null;
  }

  get pagesPromise() {
    return this.pdfDocument ? this._pagesCapability.promise : null;
  }

  get _layerProperties() {
    const self = this;
    return shadow(this, "_layerProperties", {
      get annotationEditorUIManager() {
        return self.#annotationEditorUIManager;
      },
      get annotationStorage() {
        return self.pdfDocument?.annotationStorage;
      },
      get downloadManager() {
        return self.downloadManager;
      },
      get enableComment() {
        return !!self.#commentManager;
      },
      get enableScripting() {
        return !!self._scriptingManager;
      },
      get fieldObjectsPromise() {
        return self.pdfDocument?.getFieldObjects();
      },
      get findController() {
        return self.findController;
      },
      get hasJSActionsPromise() {
        return self.pdfDocument?.hasJSActions();
      },
      get linkService() {
        return self.linkService;
      },
      // [minerva] See the `deferHiddenLayers` option; `true` until the first
      // `update()`.
      isPageVisible: id => self.#visibleIds?.has(id) ?? true,
      // [minerva] See the `textLayerOptions` option.
      get textLayerOptions() {
        return self.#textLayerOptions;
      },
      // [minerva] See `TextLayerBuilder`'s `selectedText` option.
      selectedText: selection => self.#selectedText(selection),
    });
  }

  #setPrintingAllowed(isAllowed) {
    this.#printingAllowed = isAllowed;
    this.eventBus.dispatch("printingallowed", { source: this, isAllowed });
  }

  /**
   * Currently only *some* permissions are supported.
   * @returns {object}
   */
  #initializePermissions(permissions) {
    const params = {
      annotationEditorMode: this.#annotationEditorMode,
      annotationMode: this.#annotationMode,
      textLayerMode: this.#textLayerMode,
    };
    if (!permissions) {
      this.#setPrintingAllowed(true);
      return params;
    }

    this.#setPrintingAllowed(
      permissions.has(PermissionFlag.PRINT_HIGH_QUALITY) ||
        permissions.has(PermissionFlag.PRINT)
    );

    if (
      !permissions.has(PermissionFlag.COPY) &&
      this.#textLayerMode === TextLayerMode.ENABLE
    ) {
      params.textLayerMode = TextLayerMode.ENABLE_PERMISSIONS;
    }

    if (!permissions.has(PermissionFlag.MODIFY_CONTENTS)) {
      params.annotationEditorMode = AnnotationEditorType.DISABLE;
    }

    if (
      !permissions.has(PermissionFlag.MODIFY_ANNOTATIONS) &&
      !permissions.has(PermissionFlag.FILL_INTERACTIVE_FORMS) &&
      this.#annotationMode === AnnotationMode.ENABLE_FORMS
    ) {
      params.annotationMode = AnnotationMode.ENABLE;
    }

    return params;
  }

  async #onePageRenderedOrForceFetch(signal) {
    // Unless the viewer *and* its pages are visible, rendering won't start and
    // `this._onePageRenderedCapability` thus won't be resolved.
    // To ensure that automatic printing, on document load, still works even in
    // those cases we force-allow fetching of all pages when:
    //  - The current window/tab is inactive, which will prevent rendering since
    //    `requestAnimationFrame` is being used; fixes bug 1746213.
    //  - The viewer is hidden in the DOM, e.g. in a `display: none` <iframe>
    //    element; fixes bug 1618621.
    //  - The viewer is visible, but none of the pages are (e.g. if the
    //    viewer is very small); fixes bug 1618955.
    if (
      document.visibilityState === "hidden" ||
      !this.container.offsetParent ||
      this._getVisiblePages().views.length === 0
    ) {
      return;
    }

    // Handle the window/tab becoming inactive *after* rendering has started;
    // fixes (another part of) bug 1746213.
    const hiddenCapability = Promise.withResolvers(),
      ac = new AbortController();
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.visibilityState === "hidden") {
          hiddenCapability.resolve();
        }
      },
      { signal: AbortSignal.any([signal, ac.signal]) }
    );

    await Promise.race([
      this._onePageRenderedCapability.promise,
      hiddenCapability.promise,
    ]);
    ac.abort(); // Remove the "visibilitychange" listener immediately.
  }

  async getAllText(interruptSignal = null) {
    const texts = [];
    const buffer = [];
    for (
      let pageNum = 1, pagesCount = this.pdfDocument.numPages;
      pageNum <= pagesCount;
      ++pageNum
    ) {
      if (interruptSignal?.aborted) {
        return null;
      }
      buffer.length = 0;
      const page = await this.pdfDocument.getPage(pageNum);
      // By default getTextContent pass disableNormalization equals to false
      // which is fine because we want a normalized string.
      const { items } = await page.getTextContent();
      for (const item of items) {
        if (item.str) {
          buffer.push(item.str);
        }
        if (item.hasEOL) {
          buffer.push("\n");
        }
      }
      texts.push(removeNullCharacters(buffer.join("")));
    }

    return texts.join("\n");
  }

  /**
   * [minerva] The page number of the page that `node` is in, if it's one of
   * this viewer's, else 0.
   * @param {Node} node
   * @returns {number}
   */
  #pageNumberOf(node) {
    const element =
      node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    const page = element?.closest(".page");
    return page && this.viewer.contains(page)
      ? Number(page.getAttribute("data-page-number")) || 0
      : 0;
  }

  /**
   * [minerva] The first and last page of a selection (of one range) in this
   * viewer that has pages between them, else `null`.
   * @param {Selection} selection
   * @returns {{first: number, last: number}|null}
   */
  #selectedPages(selection) {
    if (selection?.rangeCount !== 1 || selection.isCollapsed) {
      return null;
    }
    const range = selection.getRangeAt(0);
    const first = this.#pageNumberOf(range.startContainer);
    const last = this.#pageNumberOf(range.endContainer);
    return first > 0 && last - first >= 2 ? { first, last } : null;
  }

  /**
   * [minerva] Fetches the text of the pages between the first and the last page
   * of the selection, for `#selectedText()`, which needs it at once when the
   * user copies. Runs on "selectionchange".
   */
  #fetchSelectedPageTexts() {
    const pages = this.#selectedPages(document.getSelection());
    const { pdfDocument } = this;
    if (!pages || !pdfDocument) {
      return;
    }
    const pageTexts = this.#pageTexts;
    for (
      let pageNumber = pages.first + 1;
      pageNumber < pages.last;
      pageNumber++
    ) {
      if (pageTexts.has(pageNumber)) {
        continue;
      }
      pageTexts.set(pageNumber, null);
      pdfDocument
        .getPage(pageNumber)
        .then(page => page.getTextContent())
        .then(
          ({ items }) => {
            // As `getAllText()` puts it together.
            const buffer = [];
            for (const item of items) {
              if (item.str) {
                buffer.push(item.str);
              }
              if (item.hasEOL) {
                buffer.push("\n");
              }
            }
            pageTexts.set(pageNumber, removeNullCharacters(buffer.join("")));
          },
          () => {
            pageTexts.delete(pageNumber);
          }
        );
    }
  }

  /**
   * [minerva] The text to copy for a selection that spans pages with no text
   * layer in the DOM (not rendered yet, or destroyed by the page cache), which
   * the selection's own text leaves out: those pages' text from the document,
   * between the selected text of the pages that are shown. `null` when every
   * page is shown (copy the selection's text), or when the text of one isn't
   * fetched yet.
   * @param {Selection} selection
   * @returns {string|null}
   */
  #selectedText(selection) {
    const pages = this.#selectedPages(selection);
    if (!pages) {
      return null;
    }
    const range = selection.getRangeAt(0);
    const texts = [];
    let filled = false;
    for (let pageNumber = pages.first; pageNumber <= pages.last; pageNumber++) {
      const textLayer = this._pages[pageNumber - 1]?.textLayer;
      let text;
      if (textLayer?.renderingDone && textLayer.div.isConnected) {
        text = rangeTextIn(range, textLayer.div);
      } else {
        text = this.#pageTexts.get(pageNumber);
        if (typeof text !== "string") {
          return null;
        }
        filled = true;
      }
      if (pageNumber < pages.last && text && !text.endsWith("\n")) {
        text += "\n";
      }
      texts.push(text);
    }
    return filled ? texts.join("") : null;
  }

  #copyCallback(textLayerMode, event) {
    const selection = document.getSelection();
    const { focusNode, anchorNode } = selection;
    if (
      anchorNode &&
      focusNode &&
      selection.containsNode(this.#hiddenCopyElement) &&
      selection.containsNode(this.viewer) // [minerva]
    ) {
      // About the condition above:
      //  - having non-null anchorNode and focusNode are here to guaranty that
      //    we have at least a kind of selection.
      //  - this.#hiddenCopyElement is an invisible element which is impossible
      //    to select manually (its display is none) but ctrl+A will select all
      //    including this element so having it in the selection means that all
      //    has been selected.
      //  - [minerva] and so does the whole viewer: the element sits just before
      //    it, and in the app other content comes before that (a document's
      //    title), so a selection that runs from there into the first page
      //    holds the element too, and the whole document was copied in place
      //    of the text selected.

      if (
        this.#copyAllInProgress ||
        textLayerMode === TextLayerMode.ENABLE_PERMISSIONS
      ) {
        stopEvent(event);
        return;
      }
      this.#copyAllInProgress = true;

      // TODO: if all the pages are rendered we don't need to wait for
      // getAllText and we could just get text from the Selection object.

      // Select all the document.
      const { classList } = this.viewer;
      classList.add("copyAll");

      const keydownAC = new AbortController(),
        interruptAC = new AbortController();
      window.addEventListener(
        "keydown",
        ev => {
          if (ev.key === "Escape") {
            interruptAC.abort();
          }
        },
        { signal: keydownAC.signal }
      );

      this.getAllText(interruptAC.signal)
        .then(async text => {
          if (text !== null) {
            await navigator.clipboard.writeText(text);
          }
        })
        .catch(reason => {
          console.warn(
            `Something goes wrong when extracting the text: ${reason.message}`
          );
        })
        .finally(() => {
          this.#copyAllInProgress = false;
          keydownAC.abort();
          classList.remove("copyAll");
        });

      stopEvent(event);
    }
  }

  /**
   * @param {PDFDocumentProxy|null} pdfDocument
   */
  setDocument(pdfDocument) {
    if (this.pdfDocument) {
      this.eventBus.dispatch("pagesdestroy", { source: this });

      this._cancelRendering();
      this.#releasePageViews(); // [minerva]
      this._resetView();

      this.findController?.setDocument(null);
      this._scriptingManager?.setDocument(null);

      this.#annotationEditorUIManager?.destroy();
      this.#annotationEditorUIManager = null;

      if (this.#annotationEditorMode !== AnnotationEditorType.DISABLE) {
        this.#annotationEditorMode = AnnotationEditorType.NONE;
      }
      this.#printingAllowed = true;
    }

    this.pdfDocument = pdfDocument;
    if (!pdfDocument) {
      return;
    }
    const pagesCount = pdfDocument.numPages;
    const firstPagePromise = pdfDocument.getPage(1);
    // Rendering (potentially) depends on this, hence fetching it immediately.
    const optionalContentConfigPromise = pdfDocument.getOptionalContentConfig({
      intent: "display",
    });
    const permissionsPromise = this.#enablePermissions
      ? pdfDocument.getPermissions().catch(reason => {
          console.error("getPermissions", reason);
        })
      : Promise.resolve();

    const { eventBus, pageColors, viewer } = this;

    this.#eventAC = new AbortController();
    const { signal } = this.#eventAC;
    const evtOpts = { signal, ...internalOpt };

    // [minerva] See `#selectedText()`.
    document.addEventListener(
      "selectionchange",
      () => this.#fetchSelectedPageTexts(),
      { signal }
    );

    // Given that browsers don't handle huge amounts of DOM-elements very well,
    // enforce usage of PAGE-scrolling when loading *very* long/large documents.
    if (pagesCount > PagesCountLimit.FORCE_SCROLL_MODE_PAGE) {
      console.warn(
        "Forcing PAGE-scrolling for performance reasons, given the length of the document."
      );
      const mode = (this._scrollMode = ScrollMode.PAGE);
      eventBus.dispatch("scrollmodechanged", { source: this, mode });
    }

    this._pagesCapability.promise.then(
      () => {
        eventBus.dispatch("pagesloaded", { source: this, pagesCount });
      },
      () => {
        /* Prevent "Uncaught (in promise)"-messages in the console. */
      }
    );

    const onBeforeDraw = evt => {
      const pageView = this._pages[evt.pageNumber - 1];
      if (!pageView) {
        return;
      }
      // Add the page to the buffer at the start of drawing. That way it can be
      // evicted from the buffer and destroyed even if we pause its rendering.
      this.#buffer.push(pageView);
    };
    eventBus.on("pagerender", onBeforeDraw, evtOpts);

    const onAfterDraw = evt => {
      if (evt.cssTransform || evt.isDetailView) {
        return;
      }
      this._onePageRenderedCapability.resolve({ timestamp: evt.timestamp });

      eventBus.off("pagerendered", onAfterDraw); // Remove immediately.
    };
    eventBus.on("pagerendered", onAfterDraw, evtOpts);

    // Fetch a single page so we can get a viewport that will be the default
    // viewport for all pages
    Promise.all([firstPagePromise, permissionsPromise])
      .then(([firstPdfPage, permissions]) => {
        if (pdfDocument !== this.pdfDocument) {
          return; // The document was closed while the first page resolved.
        }
        this._firstPageCapability.resolve(firstPdfPage);
        this._optionalContentConfigPromise = optionalContentConfigPromise;

        const { annotationEditorMode, annotationMode, textLayerMode } =
          this.#initializePermissions(permissions);

        if (textLayerMode !== TextLayerMode.DISABLE) {
          const element = (this.#hiddenCopyElement =
            document.createElement("div"));
          element.id = "hiddenCopyElement";
          element.style.cssText =
            "position:absolute;top:0;left:0;width:0;height:0;display:none";
          viewer.before(element);
        }

        if (annotationEditorMode !== AnnotationEditorType.DISABLE) {
          const mode = annotationEditorMode;

          if (pdfDocument.isPureXfa) {
            console.warn("Warning: XFA-editing is not implemented.");
          } else if (isValidAnnotationEditorMode(mode)) {
            this.#annotationEditorUIManager = new AnnotationEditorUIManager(
              this.container,
              viewer,
              this.#viewerAlert,
              this.#altTextManager,
              this.#commentManager,
              this.#signatureManager,
              eventBus,
              pdfDocument,
              pageColors,
              this.#annotationEditorHighlightColors,
              this.#enableHighlightFloatingButton,
              this.#enableUpdatedAddImage,
              this.#enableNewAltTextWhenAddingImage,
              this.#mlManager,
              this.#editorUndoBar,
              this.#supportsPinchToZoom,
              // GeckoView's toolbar sticks out of the editor.
              typeof PDFJSDev === "undefined"
                ? window.isGECKOVIEW
                : PDFJSDev.test("GECKOVIEW")
            );
            eventBus.dispatch("annotationeditoruimanager", {
              source: this,
              uiManager: this.#annotationEditorUIManager,
            });
            if (mode !== AnnotationEditorType.NONE) {
              this.#preloadEditingData(mode);
              this.#annotationEditorUIManager.updateMode(mode);
            }
          } else {
            console.error(`Invalid AnnotationEditor mode: ${mode}`);
          }
        }

        const viewerElement =
          this._scrollMode === ScrollMode.PAGE ? null : viewer;
        const scale = this.currentScale;
        const viewport = firstPdfPage.getViewport({
          scale: scale * PixelsPerInch.PDF_TO_CSS_UNITS,
        });
        // Ensure that the various layers always get the correct initial size,
        // see issue 15795.
        viewer.style.setProperty("--scale-factor", viewport.scale);

        if (pageColors?.background) {
          viewer.style.setProperty("--page-bg-color", pageColors.background);
        }
        if (
          pageColors?.foreground === "CanvasText" ||
          pageColors?.background === "Canvas"
        ) {
          viewer.style.setProperty(
            "--hcm-highlight-filter",
            pdfDocument.filterFactory.addHighlightHCMFilter(
              "highlight",
              "CanvasText",
              "Canvas",
              "HighlightText",
              "Highlight"
            )
          );
          viewer.style.setProperty(
            "--hcm-highlight-selected-filter",
            pdfDocument.filterFactory.addHighlightHCMFilter(
              "highlight_selected",
              "CanvasText",
              "Canvas",
              "HighlightText",
              "ButtonText"
            )
          );
        }

        for (let pageNum = 1; pageNum <= pagesCount; ++pageNum) {
          const pageView = new PDFPageView({
            container: viewerElement,
            eventBus,
            id: pageNum,
            scale,
            defaultViewport: viewport.clone(),
            optionalContentConfigPromise,
            renderingQueue: this.renderingQueue,
            textLayerMode,
            annotationMode,
            imageResourcesPath: this.imageResourcesPath,
            maxCanvasPixels: this.maxCanvasPixels,
            maxPixelRatio: this.maxPixelRatio, // [minerva]
            maxCanvasDim: this.maxCanvasDim,
            capCanvasAreaFactor: this.capCanvasAreaFactor,
            enableDetailCanvas: this.enableDetailCanvas,
            enableOptimizedPartialRendering:
              this.enableOptimizedPartialRendering,
            enableSelectionRendering: this.enableSelectionRendering,
            imagesRightClickMinSize: this.imagesRightClickMinSize,
            recordImageCoordinates: this.#recordImageCoordinates, // [minerva]
            pageColors,
            l10n: this.l10n,
            layerProperties: this._layerProperties,
            enableAutoLinking: this.#enableAutoLinking,
            enableAppLayer: this.#enableAppLayer, // [minerva]
            deferHiddenLayers: this.#deferHiddenLayers, // [minerva]
            minDurationToUpdateCanvas: this.#minDurationToUpdateCanvas,
            commentManager: this.#commentManager,
            abortSignal: this.#abortSignal,
          });
          this._pages.push(pageView);
        }
        // Set the first `pdfPage` immediately, since it's already loaded,
        // rather than having to repeat the `PDFDocumentProxy.getPage` call in
        // the `this.#ensurePdfPageLoaded` method before rendering can start.
        this._pages[0]?.setPdfPage(firstPdfPage);

        if (this._scrollMode === ScrollMode.PAGE) {
          // Ensure that the current page becomes visible on document load.
          this.#ensurePageViewVisible();
        } else if (this._spreadMode !== SpreadMode.NONE) {
          this._updateSpreadMode();
        }

        eventBus.on(
          "annotationeditorlayerrendered",
          evt => {
            if (this.#annotationEditorUIManager) {
              // Ensure that the Editor buttons, in the toolbar, are updated.
              eventBus.dispatch("annotationeditormodechanged", {
                source: this,
                mode: this.#annotationEditorMode,
              });
            }
          },
          { once: true, signal, ...internalOpt }
        );

        // [minerva] The loop below can outlive the document (its pauses span
        // worker round trips): once the document is replaced or destroyed, stop
        // requesting pages, and keep late results away from the views and the
        // `pagesloaded` promise of the *next* document, and out of the console.
        const isStale = () =>
          signal.aborted ||
          pdfDocument !== this.pdfDocument ||
          pdfDocument.loadingTask.destroyed;

        // Fetch all the pages since the viewport is needed before printing
        // starts to create the correct size canvas. Wait until one page is
        // rendered so we don't tie up too many resources early on.
        this.#onePageRenderedOrForceFetch(signal).then(async () => {
          if (pdfDocument !== this.pdfDocument) {
            return; // The document was closed while the first page rendered.
          }
          this.findController?.setDocument(pdfDocument); // Enable searching.
          this._scriptingManager?.setDocument(pdfDocument); // Enable scripting.

          if (this.#hiddenCopyElement) {
            document.addEventListener(
              "copy",
              this.#copyCallback.bind(this, textLayerMode),
              { signal }
            );
          }

          // In addition to 'disableAutoFetch' being set, also attempt to reduce
          // resource usage when loading *very* long/large documents.
          if (
            pdfDocument.loadingParams.disableAutoFetch ||
            pagesCount > this.#lazyPageInitThreshold // [minerva]
          ) {
            // XXX: Printing is semi-broken with auto fetch disabled.
            this._pagesCapability.resolve();
            return;
          }
          let getPagesLeft = pagesCount - 1; // The first page was already loaded.

          if (getPagesLeft <= 0) {
            this._pagesCapability.resolve();
            return;
          }
          for (let pageNum = 2; pageNum <= pagesCount; ++pageNum) {
            if (isStale()) {
              return; // [minerva]
            }
            const promise = pdfDocument.getPage(pageNum).then(
              pdfPage => {
                if (isStale()) {
                  return; // [minerva]
                }
                const pageView = this._pages[pageNum - 1];
                if (!pageView.pdfPage) {
                  pageView.setPdfPage(pdfPage);
                }
                if (--getPagesLeft === 0) {
                  this._pagesCapability.resolve();
                }
              },
              reason => {
                if (isStale()) {
                  return; // [minerva]
                }
                console.error(
                  `Unable to get page ${pageNum} to initialize viewer`,
                  reason
                );
                if (--getPagesLeft === 0) {
                  this._pagesCapability.resolve();
                }
              }
            );

            if (pageNum % PagesCountLimit.PAUSE_EAGER_PAGE_INIT === 0) {
              await promise;
            }
          }
        });

        eventBus.dispatch("pagesinit", { source: this });

        pdfDocument.getMetadata().then(({ info }) => {
          if (pdfDocument !== this.pdfDocument) {
            return; // The document was closed while the metadata resolved.
          }
          if (info.Language) {
            viewer.lang = info.Language;
          }
        });

        if (this.defaultRenderingQueue) {
          this.update();
        }
      })
      .catch(reason => {
        if (pdfDocument !== this.pdfDocument) {
          // [minerva] Replaced or destroyed meanwhile (so its first page
          // rejected): neither an error, nor the *next* document's failure.
          return;
        }
        console.error("Unable to initialize viewer", reason);

        this._pagesCapability.reject(reason);
      });
  }

  onPagesEdited({ pagesMapper, type, hasBeenCut, pageNumbers }) {
    if (type === "copy") {
      this.#copiedPageViews = new Map();
      for (const pageNum of pageNumbers) {
        this.#copiedPageViews.set(pageNum, this._pages[pageNum - 1]);
      }
      return;
    }

    if (type === "cancelCopy") {
      this.#copiedPageViews = null;
      return;
    }

    const isCut = type === "cut";
    if (isCut || type === "delete") {
      this.#savedPageViews = this._pages;
      this.#deletedPageNumbers = pageNumbers;
    }

    if (type === "cancelDelete") {
      this.#deletedPageNumbers = null;
      if (!this.#savedPageViews) {
        return;
      }
      const viewerElement =
        this._scrollMode === ScrollMode.PAGE ? null : this.viewer;
      if (viewerElement) {
        this.#annotationEditorUIManager?.startUpdatePages();
        const fragment = document.createDocumentFragment();
        for (let i = 0, ii = this.#savedPageViews.length; i < ii; i++) {
          const page = this.#savedPageViews[i];
          page.updatePageNumber(i + 1);
          fragment.append(page.div);
        }
        viewerElement.replaceChildren(fragment);
        this.#annotationEditorUIManager?.endUpdatePages();
      }
      this._pages = this.#savedPageViews;
      this.#savedPageViews = null;
      return;
    }

    if (type === "cleanSavedData") {
      if (this.#deletedPageNumbers) {
        if (this.#savedPageViews) {
          for (const pageNum of this.#deletedPageNumbers) {
            this.#savedPageViews[pageNum - 1].deleteMe();
          }
          this.#savedPageViews = null;
        }
        this.#deletedPageNumbers = null;
      }
      return;
    }

    this._currentPageNumber = 0;
    const prevPages = this._pages;
    const newPages = (this._pages = []);

    this.#annotationEditorUIManager?.startUpdatePages();

    for (let i = 1, ii = pagesMapper.pagesNumber; i <= ii; i++) {
      const prevPageNumber = pagesMapper.getPrevPageNumber(i);
      if (prevPageNumber < 0) {
        let page = this.#copiedPageViews.get(-prevPageNumber);
        if (hasBeenCut) {
          page.updatePageNumber(i);
        } else {
          this.#annotationEditorUIManager?.clonePage(
            -prevPageNumber - 1,
            i - 1
          );
          page = page.clone(i);
        }
        newPages.push(page);
        continue;
      }
      const page = prevPages[prevPageNumber - 1];
      newPages.push(page);
      page.updatePageNumber(i);
    }

    this.#annotationEditorUIManager?.endUpdatePages();

    if (type === "paste") {
      this.#copiedPageViews = null;
    }

    const viewerElement =
      this._scrollMode === ScrollMode.PAGE ? null : this.viewer;
    if (viewerElement) {
      const fragment = document.createDocumentFragment();
      for (const { div } of newPages) {
        fragment.append(div);
      }
      viewerElement.replaceChildren(fragment);
    }

    setTimeout(() => {
      this.forceRendering();
    });
  }

  /**
   * @param {Array|null} labels
   */
  setPageLabels(labels) {
    if (!this.pdfDocument) {
      return;
    }
    if (!labels) {
      this._pageLabels = null;
    } else if (!(
      Array.isArray(labels) && this.pdfDocument.numPages === labels.length
    )) {
      this._pageLabels = null;
      console.error(`setPageLabels: Invalid page labels.`);
    } else {
      this._pageLabels = labels;
    }
    // Update all the `PDFPageView` instances.
    for (let i = 0, ii = this._pages.length; i < ii; i++) {
      this._pages[i].setPageLabel(this._pageLabels?.[i] ?? null);
    }
  }

  _resetView() {
    this.#visibleIds = null; // [minerva] See `deferHiddenLayers`.
    this.#pageTexts = new Map(); // [minerva] See `#selectedText()`.
    this._pages = [];
    this._currentPageNumber = 1;
    this._currentScale = UNKNOWN_SCALE;
    this._currentScaleValue = null;
    this._pageLabels = null;
    this.#buffer = new PDFPageViewBuffer(this.#getBufferSize()); // [minerva]
    this._location = null;
    this._pagesRotation = 0;
    this._optionalContentConfigPromise = null;
    this._firstPageCapability = Promise.withResolvers();
    this._onePageRenderedCapability = Promise.withResolvers();
    this._pagesCapability = Promise.withResolvers();
    this._scrollMode = ScrollMode.VERTICAL;
    this._previousScrollMode = ScrollMode.UNKNOWN;
    this._spreadMode = SpreadMode.NONE;

    this.#scrollModePageState = {
      previousPageNumber: 1,
      scrollDown: true,
      pages: [],
    };

    this.#eventAC?.abort();
    this.#eventAC = null;

    // Remove the pages from the DOM...
    this.viewer.textContent = "";
    // ... and reset the Scroll mode CSS class(es) afterwards.
    this._updateScrollMode();

    this.viewer.removeAttribute("lang");

    this.#hiddenCopyElement?.remove();
    this.#hiddenCopyElement = null;

    this.#cleanupTimeouts();
    this.#cleanupSwitchAnnotationEditorMode();
    this.#cancelResizeWork(); // [minerva]
  }

  #ensurePageViewVisible() {
    if (this._scrollMode !== ScrollMode.PAGE) {
      throw new Error("#ensurePageViewVisible: Invalid scrollMode value.");
    }
    const pageNumber = this._currentPageNumber,
      state = this.#scrollModePageState,
      viewer = this.viewer;

    // Pause translation when inserting the new page in the DOM.
    this.l10n.pause();
    // Temporarily remove all the pages from the DOM...
    viewer.textContent = "";
    // ... and clear out the active ones.
    state.pages.length = 0;

    if (this._spreadMode === SpreadMode.NONE && !this.isInPresentationMode) {
      // Finally, append the new page to the viewer.
      const pageView = this._pages[pageNumber - 1];
      viewer.append(pageView.div);

      state.pages.push(pageView);
    } else {
      const pageIndexSet = new Set(),
        parity = this._spreadMode - 1;

      // Determine the pageIndices in the new spread.
      if (parity === -1) {
        // PresentationMode is active, with `SpreadMode.NONE` set.
        pageIndexSet.add(pageNumber - 1);
      } else if (pageNumber % 2 !== parity) {
        // Left-hand side page.
        pageIndexSet.add(pageNumber - 1);
        pageIndexSet.add(pageNumber);
      } else {
        // Right-hand side page.
        pageIndexSet.add(pageNumber - 2);
        pageIndexSet.add(pageNumber - 1);
      }

      // Finally, append the new pages to the viewer and apply the spreadMode.
      const spread = document.createElement("div");
      spread.className = "spread";

      if (this.isInPresentationMode) {
        const dummyPage = document.createElement("div");
        dummyPage.className = "dummyPage";
        spread.append(dummyPage);
      }

      for (const i of pageIndexSet) {
        const pageView = this._pages[i];
        if (!pageView) {
          continue;
        }
        spread.append(pageView.div);

        state.pages.push(pageView);
      }
      viewer.append(spread);
    }
    this.l10n.resume();

    state.scrollDown = pageNumber >= state.previousPageNumber;
    state.previousPageNumber = pageNumber;
  }

  _scrollUpdate() {
    if (this.pagesCount === 0) {
      return;
    }

    if (this.#scrollTimeoutId) {
      clearTimeout(this.#scrollTimeoutId);
    }
    this.#scrollTimeoutId = setTimeout(() => {
      this.#scrollTimeoutId = null;
      this.update();
    }, 100);

    this.update();
  }

  /**
   * @param {PDFPageView} pageView
   * @param {object} [pageSpot]
   * @param {object} [options] - ([minerva])
   * @param {boolean} [options.useScrollPadding] - Leave the container's
   *   `scroll-padding-top` above the spot (see `scrollPageIntoView`).
   * @param {number} [options.viewportFraction] - Land the spot this fraction
   *   of the container's height (below that padding) from its top.
   * @param {string | null} [options.behavior] - See `scrollIntoView` in
   *   ui_utils.js.
   */
  #scrollIntoView(
    pageView,
    pageSpot = null,
    { useScrollPadding = true, viewportFraction = 0, behavior = null } = {}
  ) {
    const { div, id } = pageView;

    // Ensure that `this._currentPageNumber` is correct, when `#scrollIntoView`
    // is called directly (and not from `#resetCurrentPageView`).
    if (this._currentPageNumber !== id) {
      this._setCurrentPageNumber(id);
    }
    if (this._scrollMode === ScrollMode.PAGE) {
      this.#ensurePageViewVisible();
      // Ensure that rendering always occurs, to avoid showing a blank page,
      // even if the current position doesn't change when the page is scrolled.
      this.update();
    }
    // [minerva] Without layout (e.g. a `display: none` container) there's
    // nothing to scroll (`scrollIntoView` only logs an error): scroll there
    // once the container is laid out, see `#applyPendingView()`. Reading
    // `offsetParent` costs nothing extra, `scrollIntoView` starts with it.
    if (!div.offsetParent && !this.isInPresentationMode) {
      this.#pendingScroll = {
        pageNumber: id,
        pageSpot,
        options: { useScrollPadding, viewportFraction, behavior },
      };
      return;
    }

    if (!pageSpot && !this.isInPresentationMode) {
      const left = div.offsetLeft + div.clientLeft,
        right = left + div.clientWidth;
      const { scrollLeft, clientWidth } = this.container;
      if (
        this._scrollMode === ScrollMode.HORIZONTAL ||
        left < scrollLeft ||
        right > scrollLeft + clientWidth
      ) {
        pageSpot = { left: 0, top: 0 };
      }
    }
    // [minerva] Leave room above the spot: the container's
    // `scroll-padding-top` (e.g. for a status bar that the pages scroll
    // under), see `scrollPageIntoView`, and the `viewportFraction`.
    let inset =
      useScrollPadding && !this.isInPresentationMode
        ? this.#getScrollPaddingTop()
        : 0;
    if (viewportFraction > 0) {
      inset +=
        viewportFraction * Math.max(0, this.container.clientHeight - inset);
    }
    if (inset) {
      pageSpot = { left: pageSpot?.left, top: (pageSpot?.top ?? 0) - inset };
    }
    scrollIntoView(div, pageSpot, behavior);

    // Ensure that the correct *initial* document position is set, when any
    // OpenParameters are used, for documents with non-default Scroll/Spread
    // modes (fixes issue 15695). This is necessary since the scroll-handler
    // invokes the `update`-method asynchronously, and `this._location` could
    // thus be wrong when the initial zooming occurs in the default viewer.
    if (!this._currentScaleValue && this._location) {
      this._location = null;
    }
  }

  /**
   * Prevent unnecessary re-rendering of all pages when the scale changes
   * only because of limited numerical precision.
   */
  #isSameScale(newScale) {
    return (
      newScale === this._currentScale ||
      Math.abs(newScale - this._currentScale) < 1e-15
    );
  }

  /**
   * Scroll the viewer by the given gesture deltas: like `GrabToPan` does, the
   * content follows the gesture.
   * @param {number} dx - Horizontal delta.
   * @param {number} dy - Vertical delta.
   */
  panBy(dx, dy) {
    const { container } = this;
    const position = this.#panPosition;
    const { scrollLeft, scrollTop } = container;

    // Keep the fractions which the browser dropped when it snapped the offsets
    // to the device pixels, else they'd be lost on every move and the content
    // would drift away from the gesture. Anything else which moved the
    // container, e.g. a scale update or a boundary being hit, wins: the
    // comparison is false as long as the position is unknown, hence NaN.
    const left =
      (Math.abs(scrollLeft - position[0]) < 1 ? position[0] : scrollLeft) - dx;
    const top =
      (Math.abs(scrollTop - position[1]) < 1 ? position[1] : scrollTop) - dy;
    position[0] = left;
    position[1] = top;
    container.scrollLeft = left;
    container.scrollTop = top;
    this.#staleLocation = true;
  }

  /**
   * Recompute `this._location` when a panning invalidated it.
   *
   * It's normally refreshed on an animation frame, hence panning several times
   * in a row, e.g. once per touch move, leaves it behind: restoring the
   * position from it would then undo those pannings.
   */
  #refreshLocation() {
    if (!this.#staleLocation) {
      return;
    }
    const { first } = this._getVisiblePages();
    if (first) {
      this._updateLocation(first);
    }
  }

  #setScaleUpdatePages(
    newScale,
    newValue,
    {
      noScroll = false,
      preset = false,
      drawingDelay = -1,
      origin = null,
      pan = null,
      anchor = null, // [minerva] See `commitScale()`.
    }
  ) {
    // [minerva] Every scale change ends a scale preview (see `previewScale()`).
    // An `origin` (`updateScale()`) is anchored as `commitScale()`'s is, so
    // what is under it is read first, while a preview still shows it.
    if (!anchor && Array.isArray(origin) && !noScroll) {
      anchor = this.#getZoomAnchor(origin);
    }
    this.#clearZoomPreview();
    this._currentScaleValue = newValue.toString();

    if (this.#isSameScale(newScale)) {
      // [minerva] A preview can have moved the pages without scaling them.
      if (!noScroll) {
        this.#scrollToZoomAnchor(anchor);
      }
      if (pan && !noScroll) {
        // Preserve panning when zoom is rounded or clamped away.
        this.panBy(pan[0], pan[1]);
      }
      if (preset) {
        this.eventBus.dispatch("scalechanging", {
          source: this,
          scale: newScale,
          presetValue: newValue,
        });
      }
      return;
    }
    this.clearSelection();

    this.viewer.style.setProperty(
      "--scale-factor",
      newScale * PixelsPerInch.PDF_TO_CSS_UNITS
    );

    const postponeDrawing = drawingDelay >= 0 && drawingDelay < 1000;
    this.refresh(true, {
      scale: newScale,
      drawingDelay: postponeDrawing ? drawingDelay : -1,
    });

    if (postponeDrawing) {
      const redraw = () => {
        // [minerva] Not while a scale preview is shown (it'd redraw the pages
        // under it, mid-gesture): see `previewScale()`.
        if (this.#zoomPreview) {
          this.#scaleTimeoutId = setTimeout(redraw, drawingDelay);
          return;
        }
        this.#scaleTimeoutId = null;
        this.refresh();
      };
      this.#scaleTimeoutId = setTimeout(redraw, drawingDelay);
    }

    this._currentScale = newScale;

    // [minerva] With an anchor (`commitScale()`, `updateScale()`'s `origin`),
    // one scroll keeps what is under it in place (`#scrollToZoomAnchor()`),
    // then the gesture movement (`pan`) is applied. Upstream scrolled to the
    // location, then shifted the scroll position by the `origin`'s offset from
    // `containerTopLeft` (an offset from the container's `offsetParent`, not
    // the client coordinates `origin` is given in) times the scale change, as
    // if the gaps between the pages scaled too.
    if (!noScroll && this.#scrollToZoomAnchor(anchor)) {
      if (pan) {
        this.panBy(pan[0], pan[1]);
      }
    } else if (!noScroll) {
      this.#refreshLocation();

      let page = this._currentPageNumber,
        dest;
      if (
        this._location &&
        !(this.isInPresentationMode || this.isChangingPresentationMode)
      ) {
        page = this._location.pageNumber;
        dest = [
          null,
          { name: "XYZ" },
          this._location.left,
          this._location.top,
          null,
        ];
      }
      this.scrollPageIntoView({
        pageNumber: page,
        destArray: dest,
        allowNegativeOffset: true,
      });
      // The gesture movement, if any, is applied once `scrollPageIntoView`
      // restored the position from `this._location`, and before `scalechanging`
      // listeners update it. ([minerva] Without upstream's `origin` shift, see
      // above.)
      if (pan) {
        this.panBy(pan[0], pan[1]);
      }
    }

    this.eventBus.dispatch("scalechanging", {
      source: this,
      scale: newScale,
      presetValue: preset ? newValue : undefined,
    });

    if (this.defaultRenderingQueue) {
      this.update();
    }
  }

  get #pageWidthScaleFactor() {
    return this._spreadMode !== SpreadMode.NONE &&
      this._scrollMode !== ScrollMode.HORIZONTAL
      ? 2
      : 1;
  }

  #setScale(value, options) {
    let scale = parseFloat(value);

    if (scale > 0) {
      // [minerva] See `#getNamedScaleLimit()`.
      const limitValue = this.#getNamedScaleLimit(scale);
      if (limitValue) {
        this.#setScale(limitValue, {
          ...options,
          containerSize: this.#containerSize,
        });
        return;
      }
      // [minerva] Every numeric scale (the setters, `updateScale()`,
      // destinations) comes through here: see `clampScale()`.
      const clampedScale = this.clampScale(scale);
      if (clampedScale !== scale) {
        scale = clampedScale;
        value = clampedScale;
      }
      this.#pendingScaleValue = null; // [minerva] See `#applyPendingView()`.
      options.preset = false;
      this.#setScaleUpdatePages(scale, value, options);
    } else {
      const currentPage = this._pages[this._currentPageNumber - 1];
      if (!currentPage) {
        return;
      }
      let hPadding = SCROLLBAR_PADDING,
        vPadding = VERTICAL_PADDING;

      if (this.isInPresentationMode) {
        // Pages have a 2px (transparent) border in PresentationMode, see
        // the `web/pdf_viewer.css` file.
        hPadding = vPadding = 4; // 2 * 2px
        if (this._spreadMode !== SpreadMode.NONE) {
          // Account for two pages being visible in PresentationMode, thus
          // "doubling" the total border width.
          hPadding *= 2;
        }
      } else if (
        (typeof PDFJSDev === "undefined" || PDFJSDev.test("GENERIC")) &&
        this.removePageBorders
      ) {
        hPadding = vPadding = 0;
      } else if (this._scrollMode === ScrollMode.HORIZONTAL) {
        [hPadding, vPadding] = [vPadding, hPadding]; // Swap the padding values.
      }
      // [minerva] See the `fitPadding` option.
      [hPadding, vPadding] = this.#getFitPadding(hPadding, vPadding);
      // [minerva] `clampScale()` and `#getNamedScaleLimit()` pass the size as
      // of the last resize.
      const { clientWidth, clientHeight } =
        options.containerSize ?? this.container;
      const pageWidthScale =
        (((clientWidth - hPadding) / currentPage.width) * // [minerva]
          currentPage.scale) /
        this.#pageWidthScaleFactor;
      const pageHeightScale =
        ((clientHeight - vPadding) / currentPage.height) * // [minerva]
        currentPage.scale;
      switch (value) {
        case "page-actual":
          scale = 1;
          break;
        case "page-width":
          scale = pageWidthScale;
          break;
        case "page-height":
          scale = pageHeightScale;
          break;
        case "page-fit":
          scale = Math.min(pageWidthScale, pageHeightScale);
          break;
        case "auto":
          // For pages in landscape mode, fit the page height to the viewer
          // *unless* the page would thus become too wide to fit horizontally.
          const horizontalScale = isPortraitOrientation(currentPage)
            ? pageWidthScale
            : Math.min(pageHeightScale, pageWidthScale);
          scale = Math.min(MAX_AUTO_SCALE, horizontalScale);
          break;
        default:
          console.error(`#setScale: "${value}" is an unknown zoom value.`);
          return;
      }
      // [minerva] See `#computePresetScale()`.
      if (options.dryRun) {
        options.scale = scale;
        return;
      }
      // [minerva] The container has no layout yet (e.g. `display: none`), so
      // there's nothing to fit (upstream went on with a negative scale): keep
      // the value, and apply it once the container is laid out.
      if (!(scale > 0)) {
        this._currentScaleValue = value.toString();
        this.#pendingScaleValue = value;
        return;
      }
      this.#pendingScaleValue = null; // [minerva]
      options.preset = true;
      this.#setScaleUpdatePages(scale, value, options);
    }
  }

  /**
   * Refreshes page view: scrolls to the current page and updates the scale.
   */
  #resetCurrentPageView() {
    const pageView = this._pages[this._currentPageNumber - 1];

    if (this.isInPresentationMode) {
      // Fixes the case when PDF has different page sizes.
      this.#setScale(this._currentScaleValue, { noScroll: true });
    }
    this.#scrollIntoView(pageView);
  }

  /**
   * @param {string} label - The page label.
   * @returns {number|null} The page number corresponding to the page label,
   *   or `null` when no page labels exist and/or the input is invalid.
   */
  pageLabelToPageNumber(label) {
    if (!this._pageLabels) {
      return null;
    }
    const i = this._pageLabels.indexOf(label);
    return i < 0 ? null : i + 1;
  }

  /**
   * @typedef {object} ScrollPageIntoViewParameters
   * @property {number} pageNumber - The page number.
   * @property {Array} [destArray] - The original PDF destination array, in the
   *   format: <page-ref> </XYZ|/FitXXX> <args..>
   * @property {boolean} [allowNegativeOffset] - Allow negative page offsets.
   *   The default value is `false`. ([minerva]) Such a scroll restores an
   *   exact position (e.g. keeping the location when zooming), so it ignores
   *   the container's `scroll-padding-top`, which every other scroll to a
   *   page or destination leaves above it (as does one that is `center`ed).
   * @property {boolean} [ignoreDestinationZoom] - Ignore the zoom argument in
   *   the destination array. The default value is `false`.
   * @property {string} [center] - Center the view on the specified coordinates.
   *   The default value is `null`. Possible values are: `null` (don't center),
   *  `horizontal`, `vertical` and `both`.
   */

  /**
   * Scrolls page into view.
   * @param {ScrollPageIntoViewParameters} params
   */
  scrollPageIntoView({
    pageNumber,
    destArray = null,
    allowNegativeOffset = false,
    ignoreDestinationZoom = false,
    center = null,
  }) {
    if (!this.pdfDocument) {
      return;
    }
    const pageView =
      Number.isInteger(pageNumber) && this._pages[pageNumber - 1];
    if (!pageView) {
      console.error(
        `scrollPageIntoView: "${pageNumber}" is not a valid pageNumber parameter.`
      );
      return;
    }

    if (this.isInPresentationMode || !destArray) {
      this._setCurrentPageNumber(pageNumber, /* resetCurrentPageView = */ true);
      return;
    }
    // [minerva] The position depends on the scale, which is waiting for the
    // container's layout (see `#setScale()`): so must the scroll, see
    // `#applyPendingView()`.
    if (this.#pendingScaleValue !== null) {
      this._setCurrentPageNumber(pageNumber);
      this.#pendingScroll = {
        pageNumber,
        params: {
          pageNumber,
          destArray,
          allowNegativeOffset,
          ignoreDestinationZoom,
          center,
        },
      };
      return;
    }
    let x = 0,
      y = 0;
    let width = 0,
      height = 0,
      widthScale,
      heightScale;
    const changeOrientation = pageView.rotation % 180 !== 0;
    const pageWidth =
      (changeOrientation ? pageView.height : pageView.width) /
      pageView.scale /
      PixelsPerInch.PDF_TO_CSS_UNITS;
    const pageHeight =
      (changeOrientation ? pageView.width : pageView.height) /
      pageView.scale /
      PixelsPerInch.PDF_TO_CSS_UNITS;
    let scale = 0;
    switch (destArray[1].name) {
      case "XYZ":
        x = destArray[2];
        y = destArray[3];
        scale = destArray[4];
        // If x and/or y coordinates are not supplied, default to
        // _top_ left of the page (not the obvious bottom left,
        // since aligning the bottom of the intended page with the
        // top of the window is rarely helpful).
        x = x !== null ? x : 0;
        y = y !== null ? y : pageHeight;
        break;
      case "Fit":
      case "FitB":
        scale = "page-fit";
        break;
      case "FitH":
      case "FitBH":
        y = destArray[2];
        scale = "page-width";
        // According to the PDF spec, section 12.3.2.2, a `null` value in the
        // parameter should maintain the position relative to the new page.
        if (y === null && this._location) {
          x = this._location.left;
          y = this._location.top;
        } else if (typeof y !== "number" || y < 0) {
          // The "top" value isn't optional, according to the spec, however some
          // bad PDF generators will pretend that it is (fixes bug 1663390).
          y = pageHeight;
        }
        break;
      case "FitV":
      case "FitBV":
        x = destArray[2];
        width = pageWidth;
        height = pageHeight;
        scale = "page-height";
        break;
      case "FitR":
        x = destArray[2];
        y = destArray[3];
        width = destArray[4] - x;
        height = destArray[5] - y;
        let hPadding = SCROLLBAR_PADDING,
          vPadding = VERTICAL_PADDING;

        if (
          (typeof PDFJSDev === "undefined" || PDFJSDev.test("GENERIC")) &&
          this.removePageBorders
        ) {
          hPadding = vPadding = 0;
        }
        // [minerva] See the `fitPadding` option.
        [hPadding, vPadding] = this.#getFitPadding(hPadding, vPadding);
        widthScale =
          (this.container.clientWidth - hPadding) /
          width /
          PixelsPerInch.PDF_TO_CSS_UNITS;
        heightScale =
          (this.container.clientHeight - vPadding) /
          height /
          PixelsPerInch.PDF_TO_CSS_UNITS;
        scale = Math.min(Math.abs(widthScale), Math.abs(heightScale));
        break;
      default:
        console.error(
          `scrollPageIntoView: "${destArray[1].name}" is not a valid destination type.`
        );
        return;
    }

    if (!ignoreDestinationZoom) {
      if (scale && scale !== this._currentScale) {
        this.currentScaleValue = scale;
      } else if (this._currentScale === UNKNOWN_SCALE) {
        this.currentScaleValue = DEFAULT_SCALE_VALUE;
      }
    }

    // [minerva] See `allowNegativeOffset` above.
    const useScrollPadding = !allowNegativeOffset && !center;
    if (scale === "page-fit" && !destArray[4]) {
      this.#scrollIntoView(pageView, null, { useScrollPadding });
      return;
    }

    const boundingRect = [
      pageView.viewport.convertToViewportPoint(x, y),
      pageView.viewport.convertToViewportPoint(x + width, y + height),
    ];
    let left = Math.min(boundingRect[0][0], boundingRect[1][0]);
    let top = Math.min(boundingRect[0][1], boundingRect[1][1]);

    if (center) {
      if (center === "both" || center === "vertical") {
        top -=
          (this.container.clientHeight -
            Math.abs(boundingRect[1][1] - boundingRect[0][1])) /
          2;
      }
      if (center === "both" || center === "horizontal") {
        left -=
          (this.container.clientWidth -
            Math.abs(boundingRect[1][0] - boundingRect[0][0])) /
          2;
      }
    } else if (!allowNegativeOffset) {
      // Some bad PDF generators will create destinations with e.g. top values
      // that exceeds the page height. Ensure that offsets are not negative,
      // to prevent a previous page from becoming visible (fixes bug 874482).
      left = Math.max(left, 0);
      top = Math.max(top, 0);
    }
    this.#scrollIntoView(
      pageView,
      /* pageSpot = */ { left, top },
      { useScrollPadding } // [minerva]
    );
  }

  _updateLocation(firstPage) {
    this.#staleLocation = false;

    const currentScale = this._currentScale;
    const currentScaleValue = this._currentScaleValue;
    const normalizedScaleValue =
      parseFloat(currentScaleValue) === currentScale
        ? Math.round(currentScale * 10000) / 100
        : currentScaleValue;

    const pageNumber = firstPage.id;
    const currentPageView = this._pages[pageNumber - 1];
    const container = this.container;
    const topLeft = currentPageView.getPagePoint(
      container.scrollLeft - firstPage.x,
      container.scrollTop - firstPage.y
    );
    const [left, top] = topLeft;

    let pdfOpenParams = `#page=${pageNumber}`;
    if (!this.isInPresentationMode) {
      pdfOpenParams +=
        `&zoom=${normalizedScaleValue},` +
        `${Math.round(left)},${Math.round(top)}`;
    }

    this._location = {
      pageNumber,
      scale: normalizedScaleValue,
      top,
      left,
      rotation: this._pagesRotation,
      pdfOpenParams,
    };
  }

  update() {
    if (this.#destroyed) {
      return; // [minerva]
    }
    // [minerva] Apply a view that waited for the container's layout first, so
    // the pages aren't rendered at the scale and position it replaces (it
    // ends with an `update()`); nothing to show until then.
    if (this.#applyPendingView()) {
      return;
    }
    this.#renderingReleased = false; // [minerva]
    const visible = this._getVisiblePages();
    const visiblePages = visible.views,
      numVisiblePages = visiblePages.length;
    this.#visibleIds = visible.ids; // [minerva] See `deferHiddenLayers`.

    if (numVisiblePages === 0) {
      return;
    }
    // [minerva] See `#getBufferSize()` and `#getIdsToKeep()`.
    const newCacheSize = this.#getBufferSize(visible);
    this.#buffer.resize(newCacheSize, this.#getIdsToKeep(visible));

    for (const { view, visibleArea } of visiblePages) {
      view.updateVisibleArea(visibleArea);
    }
    for (const view of this.#buffer) {
      if (!visible.ids.has(view.id)) {
        view.updateVisibleArea(null);
      }
    }
    // [minerva] See `deferHiddenLayers`: build the deferred layers of the
    // visible pages once scrolling has settled (`_scrollUpdate()` re-runs
    // `update()` 100 ms after the last scroll) and no delayed redraw after a
    // zoom is pending, or at once while text is selected, so a selection
    // dragged across pages can extend into them.
    if (
      this.#deferHiddenLayers &&
      ((this.#scrollTimeoutId === null && this.#scaleTimeoutId === null) ||
        TextLayerBuilder.hasSelection)
    ) {
      for (const { view } of visiblePages) {
        view.renderPendingLayers();
      }
    }

    this.renderingQueue.renderHighestPriority(visible);

    const isSimpleLayout =
      this._spreadMode === SpreadMode.NONE &&
      (this._scrollMode === ScrollMode.PAGE ||
        this._scrollMode === ScrollMode.VERTICAL);
    const currentPageNumber = this._currentPageNumber;
    let stillFullyVisible = false;

    for (const page of visiblePages) {
      if (page.percent < 100) {
        break;
      }
      if (page.id === currentPageNumber && isSimpleLayout) {
        stillFullyVisible = true;
        break;
      }
    }
    this._setCurrentPageNumber(
      stillFullyVisible ? this._currentPageNumber : visiblePages[0].id
    );

    this._updateLocation(visible.first);
    this.eventBus.dispatch("updateviewarea", {
      source: this,
      location: this._location,
    });
  }

  #switchToEditAnnotationMode() {
    const visible = this._getVisiblePages();
    const pagesToRefresh = [];
    const { ids, views } = visible;
    for (const page of views) {
      const { view } = page;
      if (!view.hasEditableAnnotations()) {
        ids.delete(view.id);
        continue;
      }
      pagesToRefresh.push(page);
    }

    if (pagesToRefresh.length === 0) {
      return null;
    }
    this.renderingQueue.renderHighestPriority({
      first: pagesToRefresh[0],
      last: pagesToRefresh.at(-1),
      views: pagesToRefresh,
      ids,
    });

    return ids;
  }

  containsElement(element) {
    return this.container.contains(element);
  }

  focus() {
    this.container.focus();
  }

  get _isContainerRtl() {
    return getComputedStyle(this.container).direction === "rtl";
  }

  get isInPresentationMode() {
    return this.presentationModeState === PresentationModeState.FULLSCREEN;
  }

  get isChangingPresentationMode() {
    return this.presentationModeState === PresentationModeState.CHANGING;
  }

  get isHorizontalScrollbarEnabled() {
    return (
      !this.isInPresentationMode &&
      this.container.scrollWidth > this.container.clientWidth
    );
  }

  get isVerticalScrollbarEnabled() {
    return (
      !this.isInPresentationMode &&
      this.container.scrollHeight > this.container.clientHeight
    );
  }

  _getVisiblePages() {
    const views =
        this._scrollMode === ScrollMode.PAGE
          ? this.#scrollModePageState.pages
          : this._pages,
      horizontal = this._scrollMode === ScrollMode.HORIZONTAL,
      rtl = horizontal && this._isContainerRtl;

    return getVisibleElements({
      scrollEl: this.container,
      views,
      sortByVisibility: true,
      horizontal,
      rtl,
    });
  }

  cleanup() {
    for (const pageView of this._pages) {
      if (pageView.renderingState !== RenderingStates.FINISHED) {
        pageView.reset();
      }
    }
  }

  /**
   * @private
   */
  _cancelRendering() {
    for (const pageView of this._pages) {
      pageView.cancelRendering();
    }
  }

  /**
   * @param {PDFPageView} pageView
   * @returns {Promise<PDFPageProxy | null>}
   */
  async #ensurePdfPageLoaded(pageView) {
    if (pageView.pdfPage) {
      return pageView.pdfPage;
    }
    const { pdfDocument } = this; // [minerva]
    try {
      const pdfPage = await this.pdfDocument.getPage(pageView.id);
      if (!pageView.pdfPage) {
        pageView.setPdfPage(pdfPage);
      }
      return pdfPage;
    } catch (reason) {
      if (
        pdfDocument !== this.pdfDocument ||
        pdfDocument?.loadingTask.destroyed
      ) {
        return null; // [minerva] Replaced or destroyed meanwhile: not an error.
      }
      console.error("Unable to get page for page view", reason);
      return null; // Page error -- there is nothing that can be done.
    }
  }

  #getScrollAhead(visible) {
    if (visible.first?.id === 1) {
      return true;
    } else if (visible.last?.id === this.pagesCount) {
      return false;
    }
    switch (this._scrollMode) {
      case ScrollMode.PAGE:
        return this.#scrollModePageState.scrollDown;
      case ScrollMode.HORIZONTAL:
        return this.scroll.right;
    }
    return this.scroll.down;
  }

  forceRendering(currentlyVisiblePages) {
    // [minerva] Nothing new starts rendering while a scale preview is shown
    // (see `previewScale()`), as it'd be at the scale being replaced.
    if (
      this.#destroyed ||
      this.#renderingReleased ||
      this.#renderingPaused ||
      this.#zoomPreview
    ) {
      return false;
    }
    const visiblePages = currentlyVisiblePages || this._getVisiblePages();
    // [minerva] Before the queue picks a page from the window, see
    // `#growBuffer()`.
    if (this.#prerenderPages) {
      this.#growBuffer(visiblePages);
    }
    const scrollAhead = this.#getScrollAhead(visiblePages);
    const preRenderExtra =
      this._spreadMode !== SpreadMode.NONE &&
      this._scrollMode !== ScrollMode.HORIZONTAL;

    const ignoreDetailViews =
      // If we are zooming, do not re-render the detail views. Re-renders on
      // zoom happen with a delay, and once the rendering happens it will also
      // trigger rendering of the detail views.
      this.#scaleTimeoutId !== null ||
      // If we are scrolling and the rendering of a detail view was just
      // cancelled, it's because the user is scrolling too quickly and so
      // we constantly need to re-render a different area.
      // Don't attempt to re-render it: this will be done once the user
      // stops scrolling.
      (this.#scrollTimeoutId !== null &&
        visiblePages.views.some(page => page.detailView?.renderingCancelled));

    const pageView = this.renderingQueue.getHighestPriority(
      visiblePages,
      this._pages,
      scrollAhead,
      preRenderExtra,
      ignoreDetailViews,
      this.#prerenderPages && this.#getPreRenderWindow() // [minerva]
    );

    if (pageView) {
      const { pdfDocument } = this; // [minerva]
      this.#ensurePdfPageLoaded(pageView).then(() => {
        // [minerva] Don't draw a view that was released while its page loaded
        // (document replaced, viewer destroyed or resources released): it'd
        // get a canvas and text layer that nothing would ever release again.
        // Nor one whose viewer was paused meanwhile, see `renderingPaused`.
        if (
          pdfDocument !== this.pdfDocument ||
          this.#renderingReleased ||
          this.#renderingPaused
        ) {
          return;
        }
        this.renderingQueue.renderView(pageView);
      });
      return true;
    }
    return false;
  }

  /**
   * @type {boolean} Whether all pages of the PDF document have identical
   *   widths and heights.
   */
  get hasEqualPageSizes() {
    const firstPageView = this._pages[0];
    for (let i = 1, ii = this._pages.length; i < ii; ++i) {
      const pageView = this._pages[i];
      if (
        pageView.width !== firstPageView.width ||
        pageView.height !== firstPageView.height
      ) {
        return false;
      }
    }
    return true;
  }

  /**
   * Returns sizes of the pages.
   * @returns {Array} Array of objects with width/height/rotation fields.
   */
  getPagesOverview() {
    let initialOrientation;
    return this._pages.map(pageView => {
      const viewport = pageView.pdfPage.getViewport({ scale: 1 });
      const orientation = isPortraitOrientation(viewport);
      if (initialOrientation === undefined) {
        initialOrientation = orientation;
      } else if (
        this.enablePrintAutoRotate &&
        orientation !== initialOrientation
      ) {
        // Rotate to fit the initial orientation.
        return {
          width: viewport.height,
          height: viewport.width,
          rotation: (viewport.rotation - 90) % 360,
        };
      }
      return {
        width: viewport.width,
        height: viewport.height,
        rotation: viewport.rotation,
      };
    });
  }

  /**
   * @type {Promise<OptionalContentConfig | null>}
   */
  get optionalContentConfigPromise() {
    if (!this.pdfDocument) {
      return Promise.resolve(null);
    }
    if (!this._optionalContentConfigPromise) {
      console.error("optionalContentConfigPromise: Not initialized yet.");
      // Prevent issues if the getter is accessed *before* the `onePageRendered`
      // promise has resolved; won't (normally) happen in the default viewer.
      return this.pdfDocument.getOptionalContentConfig({ intent: "display" });
    }
    return this._optionalContentConfigPromise;
  }

  /**
   * @param {Promise<OptionalContentConfig>} promise - A promise that is
   *   resolved with an {@link OptionalContentConfig} instance.
   */
  set optionalContentConfigPromise(promise) {
    if (!(promise instanceof Promise)) {
      throw new Error(`Invalid optionalContentConfigPromise: ${promise}`);
    }
    if (!this.pdfDocument) {
      return;
    }
    if (!this._optionalContentConfigPromise) {
      // Ignore the setter *before* the `onePageRendered` promise has resolved,
      // since it'll be overwritten anyway; won't happen in the default viewer.
      return;
    }
    this._optionalContentConfigPromise = promise;

    this.refresh(false, { optionalContentConfigPromise: promise });

    this.eventBus.dispatch("optionalcontentconfigchanged", {
      source: this,
      promise,
    });
  }

  /**
   * @type {number} One of the values in {ScrollMode}.
   */
  get scrollMode() {
    return this._scrollMode;
  }

  /**
   * @param {number} mode - The direction in which the document pages should be
   *   laid out within the scrolling container.
   *   The constants from {ScrollMode} should be used.
   */
  set scrollMode(mode) {
    if (
      typeof PDFJSDev === "undefined"
        ? window.isGECKOVIEW
        : PDFJSDev.test("GECKOVIEW")
    ) {
      // NOTE: Always ignore the pageLayout in GeckoView since there's
      // no UI available to change Scroll/Spread modes for the user.
      return;
    }
    if (this._scrollMode === mode) {
      return; // The Scroll mode didn't change.
    }
    if (!isValidScrollMode(mode)) {
      throw new Error(`Invalid scroll mode: ${mode}`);
    }
    if (this.pagesCount > PagesCountLimit.FORCE_SCROLL_MODE_PAGE) {
      return; // Disabled for performance reasons.
    }
    this._previousScrollMode = this._scrollMode;

    this.clearSelection();
    this._scrollMode = mode;
    this.eventBus.dispatch("scrollmodechanged", { source: this, mode });

    this._updateScrollMode(/* pageNumber = */ this._currentPageNumber);
  }

  _updateScrollMode(pageNumber = null) {
    this.#fitPaddingCache = null; // [minerva] See `#getFitPadding()`.
    // [minerva] See `previewScale()`; also for `_resetView()` (the document).
    this.#clearZoomPreview();
    const scrollMode = this._scrollMode,
      viewer = this.viewer;

    viewer.classList.toggle(
      "scrollHorizontal",
      scrollMode === ScrollMode.HORIZONTAL
    );
    viewer.classList.toggle("scrollWrapped", scrollMode === ScrollMode.WRAPPED);

    if (!this.pdfDocument || !pageNumber) {
      return;
    }

    if (scrollMode === ScrollMode.PAGE) {
      this.#ensurePageViewVisible();
    } else if (this._previousScrollMode === ScrollMode.PAGE) {
      // Ensure that the current spreadMode is still applied correctly when
      // the *previous* scrollMode was `ScrollMode.PAGE`.
      this._updateSpreadMode();
    }
    // Non-numeric scale values can be sensitive to the scroll orientation.
    // Call this before re-scrolling to the current page, to ensure that any
    // changes in scale don't move the current page.
    if (this._currentScaleValue && isNaN(this._currentScaleValue)) {
      this.#setScale(this._currentScaleValue, { noScroll: true });
    }
    this._setCurrentPageNumber(pageNumber, /* resetCurrentPageView = */ true);
    this.update();
  }

  /**
   * @type {number} One of the values in {SpreadMode}.
   */
  get spreadMode() {
    return this._spreadMode;
  }

  /**
   * @param {number} mode - Group the pages in spreads, starting with odd- or
   *   even-number pages (unless `SpreadMode.NONE` is used).
   *   The constants from {SpreadMode} should be used.
   */
  set spreadMode(mode) {
    if (
      typeof PDFJSDev === "undefined"
        ? window.isGECKOVIEW
        : PDFJSDev.test("GECKOVIEW")
    ) {
      // NOTE: Always ignore the pageLayout in GeckoView since there's
      // no UI available to change Scroll/Spread modes for the user.
      return;
    }
    if (this._spreadMode === mode) {
      return; // The Spread mode didn't change.
    }
    if (!isValidSpreadMode(mode)) {
      throw new Error(`Invalid spread mode: ${mode}`);
    }
    this.clearSelection();
    this._spreadMode = mode;
    this.eventBus.dispatch("spreadmodechanged", { source: this, mode });

    this._updateSpreadMode(/* pageNumber = */ this._currentPageNumber);
  }

  _updateSpreadMode(pageNumber = null) {
    this.#fitPaddingCache = null; // [minerva] See `#getFitPadding()`.
    this.#clearZoomPreview(); // [minerva] See `previewScale()`.
    if (!this.pdfDocument) {
      return;
    }
    const viewer = this.viewer,
      pages = this._pages;

    if (this._scrollMode === ScrollMode.PAGE) {
      this.#ensurePageViewVisible();
    } else {
      // Pause translation when updating the spread mode in the DOM.
      this.l10n.pause();
      // Temporarily remove all the pages from the DOM.
      viewer.textContent = "";

      if (this._spreadMode === SpreadMode.NONE) {
        for (const pageView of this._pages) {
          viewer.append(pageView.div);
        }
      } else {
        const parity = this._spreadMode - 1;
        let spread = null;
        for (let i = 0, ii = pages.length; i < ii; ++i) {
          if (spread === null) {
            spread = document.createElement("div");
            spread.className = "spread";
            viewer.append(spread);
          } else if (i % 2 === parity) {
            spread = spread.cloneNode(false);
            viewer.append(spread);
          }
          spread.append(pages[i].div);
        }
      }
      this.l10n.resume();
    }

    if (!pageNumber) {
      return;
    }
    // Non-numeric scale values can be sensitive to the scroll orientation.
    // Call this before re-scrolling to the current page, to ensure that any
    // changes in scale don't move the current page.
    if (this._currentScaleValue && isNaN(this._currentScaleValue)) {
      this.#setScale(this._currentScaleValue, { noScroll: true });
    }
    this._setCurrentPageNumber(pageNumber, /* resetCurrentPageView = */ true);
    this.update();
  }

  #getPageAdvance(currentPageNumber, previous = false) {
    switch (this._scrollMode) {
      case ScrollMode.WRAPPED: {
        const { views } = this._getVisiblePages(),
          pageLayout = new Map();

        // Determine the current (visible) page layout.
        for (const { id, y, percent, widthPercent } of views) {
          if (percent === 0 || widthPercent < 100) {
            continue;
          }
          pageLayout.getOrInsertComputed(y, makeArr).push(id);
        }
        // Find the row of the current page.
        for (const yArray of pageLayout.values()) {
          const currentIndex = yArray.indexOf(currentPageNumber);
          if (currentIndex === -1) {
            continue;
          }
          const numPages = yArray.length;
          if (numPages === 1) {
            break;
          }
          // Handle documents with varying page sizes.
          if (previous) {
            for (let i = currentIndex - 1, ii = 0; i >= ii; i--) {
              const currentId = yArray[i],
                expectedId = yArray[i + 1] - 1;
              if (currentId < expectedId) {
                return currentPageNumber - expectedId;
              }
            }
          } else {
            for (let i = currentIndex + 1; i < numPages; i++) {
              const currentId = yArray[i],
                expectedId = yArray[i - 1] + 1;
              if (currentId > expectedId) {
                return expectedId - currentPageNumber;
              }
            }
          }
          // The current row is "complete", advance to the previous/next one.
          if (previous) {
            const firstId = yArray[0];
            if (firstId < currentPageNumber) {
              return currentPageNumber - firstId + 1;
            }
          } else {
            const lastId = yArray[numPages - 1];
            if (lastId > currentPageNumber) {
              return lastId - currentPageNumber + 1;
            }
          }
          break;
        }
        break;
      }
      case ScrollMode.HORIZONTAL: {
        break;
      }
      case ScrollMode.PAGE:
      case ScrollMode.VERTICAL: {
        if (this._spreadMode === SpreadMode.NONE) {
          break; // Normal vertical scrolling.
        }
        const parity = this._spreadMode - 1;

        if (previous && currentPageNumber % 2 !== parity) {
          break; // Left-hand side page.
        } else if (!previous && currentPageNumber % 2 === parity) {
          break; // Right-hand side page.
        }
        const { views } = this._getVisiblePages(),
          expectedId = previous ? currentPageNumber - 1 : currentPageNumber + 1;

        for (const { id, percent, widthPercent } of views) {
          if (id !== expectedId) {
            continue;
          }
          if (percent > 0 && widthPercent === 100) {
            return 2;
          }
          break;
        }
        break;
      }
    }
    return 1;
  }

  /**
   * Go to the next page, taking scroll/spread-modes into account.
   * @returns {boolean} Whether navigation occurred.
   */
  nextPage() {
    const currentPageNumber = this._currentPageNumber,
      pagesCount = this.pagesCount;

    if (currentPageNumber >= pagesCount) {
      return false;
    }
    const advance =
      this.#getPageAdvance(currentPageNumber, /* previous = */ false) || 1;

    this.currentPageNumber = Math.min(currentPageNumber + advance, pagesCount);
    return true;
  }

  /**
   * Go to the previous page, taking scroll/spread-modes into account.
   * @returns {boolean} Whether navigation occurred.
   */
  previousPage() {
    const currentPageNumber = this._currentPageNumber;

    if (currentPageNumber <= 1) {
      return false;
    }
    const advance =
      this.#getPageAdvance(currentPageNumber, /* previous = */ true) || 1;

    this.currentPageNumber = Math.max(currentPageNumber - advance, 1);
    return true;
  }

  /**
   * @typedef {object} ChangeScaleOptions
   * @property {number} [drawingDelay]
   * @property {number} [scaleFactor]
   * @property {number} [steps]
   * @property {Array} [origin] x and y coordinates of the scale
   *                            transformation origin.
   * @property {Array<number>} [pan] - Horizontal and vertical gesture deltas.
   */

  /**
   * Changes the current zoom level by the specified amount.
   * @param {ChangeScaleOptions} [options]
   */
  updateScale({
    drawingDelay,
    scaleFactor = null,
    steps = null,
    origin,
    pan = null,
  }) {
    if (steps === null && scaleFactor === null) {
      throw new Error(
        "Invalid updateScale options: either `steps` or `scaleFactor` must be provided."
      );
    }
    if (!this.pdfDocument) {
      return;
    }
    let newScale = this._currentScale;
    if (scaleFactor > 0 && scaleFactor !== 1) {
      newScale = Math.round(newScale * scaleFactor * 100) / 100;
    } else if (steps) {
      const delta = steps > 0 ? DEFAULT_SCALE_DELTA : 1 / DEFAULT_SCALE_DELTA;
      const round = steps > 0 ? Math.ceil : Math.floor;
      steps = Math.abs(steps);
      do {
        newScale = round((newScale * delta).toFixed(2) * 10) / 10;
      } while (--steps > 0);
    }
    newScale = MathClamp(newScale, MIN_SCALE, MAX_SCALE);
    this.#setScale(newScale, { noScroll: false, drawingDelay, origin, pan });
  }

  /**
   * Increase the current zoom level one, or more, times.
   * @param {ChangeScaleOptions} [options]
   */
  increaseScale(options = {}) {
    this.updateScale({ ...options, steps: options.steps ?? 1 });
  }

  /**
   * Decrease the current zoom level one, or more, times.
   * @param {ChangeScaleOptions} [options]
   */
  decreaseScale(options = {}) {
    this.updateScale({ ...options, steps: -(options.steps ?? 1) });
  }

  #updateContainerHeightCss(height = this.container.clientHeight) {
    if (height !== this.#previousContainerHeight) {
      this.#previousContainerHeight = height;
      // [minerva] Changing an inherited custom property on <html> makes
      // WebKit recompute the style of the *whole document* (measured ~1.7s
      // with several cached viewers holding large text layers), so unless the
      // root value is needed, scope it to the viewer (like `--scale-factor`,
      // see #15929): `.pdfViewer .dummyPage` is its only reader here.
      (this.#enableRootContainerHeightCss
        ? docStyle
        : this.viewer.style
      ).setProperty("--viewer-container-height", `${height}px`);
    }
  }

  #resizeObserverCallback(entries) {
    for (const entry of entries) {
      if (entry.target === this.container) {
        // [minerva] Even scoped to the viewer, every write still invalidates
        // the viewer's whole subtree (all text-layer spans) on each resize of
        // every viewer on the page. Outside of the root mode, the value is
        // only read by `.dummyPage`, which only exists in presentation mode.
        if (
          this.#enableRootContainerHeightCss ||
          this.isInPresentationMode ||
          this.isChangingPresentationMode
        ) {
          this.#updateContainerHeightCss(
            Math.floor(entry.borderBoxSize[0].blockSize)
          );
        }
        this.#containerTopLeft = null;
        this.#onContainerResize(); // [minerva]
        break;
      }
    }
  }

  get containerTopLeft() {
    return (this.#containerTopLeft ||= [
      this.container.offsetTop,
      this.container.offsetLeft,
    ]);
  }

  #cleanupTimeouts() {
    if (this.#scaleTimeoutId !== null) {
      clearTimeout(this.#scaleTimeoutId);
      this.#scaleTimeoutId = null;
    }
    if (this.#scrollTimeoutId !== null) {
      clearTimeout(this.#scrollTimeoutId);
      this.#scrollTimeoutId = null;
    }
  }

  #cleanupSwitchAnnotationEditorMode() {
    this.#switchAnnotationEditorModeAC?.abort();
    this.#switchAnnotationEditorModeAC = null;

    if (this.#switchAnnotationEditorModeTimeoutId !== null) {
      clearTimeout(this.#switchAnnotationEditorModeTimeoutId);
      this.#switchAnnotationEditorModeTimeoutId = null;
    }
  }

  #preloadEditingData(mode) {
    switch (mode) {
      case AnnotationEditorType.STAMP:
        this.#mlManager?.loadModel("altText");
        break;
      case AnnotationEditorType.SIGNATURE:
        // Start to load the signature data.
        this.#signatureManager?.loadSignatures();
        break;
    }
  }

  get annotationEditorMode() {
    return this.#annotationEditorUIManager
      ? this.#annotationEditorMode
      : AnnotationEditorType.DISABLE;
  }

  /**
   * @typedef {object} AnnotationEditorModeOptions
   * @property {number} mode - The editor mode (none, FreeText, ink, ...).
   * @property {string|null} [editId] - ID of the existing annotation to edit.
   * @property {boolean} [isFromKeyboard] - True if the mode change is due to a
   *   keyboard action.
   * @property {boolean} [mustEnterInEditMode] - True if the editor must enter
   *   edit mode.
   * @property {boolean} [editComment] - True if the editor must enter
   *   comment edit mode.
   */

  /**
   * @param {AnnotationEditorModeOptions} options
   */
  set annotationEditorMode({
    mode,
    editId = null,
    isFromKeyboard = false,
    mustEnterInEditMode = false,
    editComment = false,
  }) {
    if (!this.#annotationEditorUIManager) {
      throw new Error(`The AnnotationEditor is not enabled.`);
    }
    if (this.#annotationEditorMode === mode) {
      return; // The AnnotationEditor mode didn't change.
    }
    if (!isValidAnnotationEditorMode(mode)) {
      throw new Error(`Invalid AnnotationEditor mode: ${mode}`);
    }
    if (!this.pdfDocument) {
      return;
    }
    this.#preloadEditingData(mode);

    const { eventBus, pdfDocument } = this;
    const updater = async () => {
      this.#cleanupSwitchAnnotationEditorMode();
      this.#annotationEditorMode = mode;
      await this.#annotationEditorUIManager.updateMode(
        mode,
        editId,
        /* isFromUser = */ true,
        isFromKeyboard,
        mustEnterInEditMode,
        editComment
      );
      if (
        mode !== this.#annotationEditorMode ||
        pdfDocument !== this.pdfDocument
      ) {
        // Since `updateMode` is async, the active mode could have changed.
        return;
      }
      eventBus.dispatch("annotationeditormodechanged", {
        source: this,
        mode,
      });
    };

    if (
      mode === AnnotationEditorType.NONE ||
      this.#annotationEditorMode === AnnotationEditorType.NONE
    ) {
      const isEditing = mode !== AnnotationEditorType.NONE;
      if (!isEditing) {
        this.pdfDocument.annotationStorage.resetModifiedIds();
      }
      // We need to cleanup whatever pages being rendered.
      this.cleanup();
      for (const pageView of this._pages) {
        pageView.toggleEditingMode(isEditing);
      }
      // We must call #switchToEditAnnotationMode unconditionally to ensure that
      // page is rendered if it's useful or not.
      const idsToRefresh = this.#switchToEditAnnotationMode();
      if (isEditing && idsToRefresh) {
        // We're editing so we must switch to editing mode when the rendering is
        // done.
        this.#cleanupSwitchAnnotationEditorMode();
        this.#switchAnnotationEditorModeAC = new AbortController();
        const signal = AbortSignal.any([
          this.#eventAC.signal,
          this.#switchAnnotationEditorModeAC.signal,
        ]);

        eventBus.on(
          "pagerendered",
          ({ pageNumber }) => {
            idsToRefresh.delete(pageNumber);
            if (idsToRefresh.size === 0) {
              this.#switchAnnotationEditorModeTimeoutId = setTimeout(
                updater,
                0
              );
            }
          },
          { signal, ...internalOpt }
        );
        return;
      }
    }
    updater();
  }

  refresh(noUpdate = false, updateArgs = Object.create(null)) {
    if (!this.pdfDocument) {
      return;
    }
    for (const pageView of this._pages) {
      pageView.update(updateArgs);
    }
    this.#cleanupTimeouts();

    if (!noUpdate) {
      this.update();
    }
  }

  /**
   * [minerva] Destroys every page view of the current document: zeroes its
   * canvas and detail canvas, resets its detail view and cleans up its
   * `pdfPage`. `_cancelRendering()` already cancels the rendering and the
   * layers (which also unregisters the text layers from `TextLayerBuilder`'s
   * static selection listener), but `_resetView()` only takes the pages out of
   * the DOM, so each canvas kept its backing store until garbage collection;
   * on repeated reloads those pile up against WebKit's canvas memory limit.
   */
  #releasePageViews() {
    for (const pageView of this._pages) {
      pageView.destroy();
    }
  }

  /**
   * [minerva] Releases the rendering resources of the pages that have been
   * rendered, as if they had been evicted from the page cache: their canvases
   * (detail canvases included) and their text, annotation and other layers.
   * For a viewer that is kept but not shown (e.g. a background tab), or under
   * memory pressure.
   *
   * Until the next `update()` (on scroll or zoom, or called when the viewer is
   * shown again) no new rendering starts, so the released pages stay released
   * even where the container keeps its layout while hidden, e.g. with
   * `visibility: hidden` or `content-visibility: hidden`, which still lets the
   * viewer see its pages as visible.
   * @param {object} [options]
   * @param {boolean} [options.keepVisible] - Keep the pages that are currently
   *   visible in the container. The default value is `false`.
   * @returns {number} The number of pages released.
   */
  releaseRenderingResources({ keepVisible = false } = {}) {
    if (this.#destroyed) {
      return 0;
    }
    const visible = keepVisible ? this._getVisiblePages() : null;
    const keepIds = visible?.ids ?? new Set();
    let cached = 0,
      kept = 0;
    for (const view of this.#buffer) {
      cached++;
      if (keepIds.has(view.id)) {
        kept++;
      }
    }
    // `resize` moves the views to keep to the end of the buffer and destroys
    // views from its start, so this destroys exactly the other ones...
    this.#buffer.resize(kept, keepIds);
    // ... then restore the size that `update()` uses.
    this.#buffer.resize(this.#getBufferSize(visible));
    this.#renderingReleased = true;
    return cached - kept;
  }

  /**
   * [minerva] Whether rendering is paused, for a viewer that nobody can see but
   * whose container keeps its layout (`visibility: hidden`,
   * `content-visibility: hidden`), so that its pages still count as visible.
   * While it is, no page starts rendering, whatever calls `update()`, and the
   * one being rendered stops at its next step. Everything already rendered is
   * kept (see `releaseRenderingResources()` to let go of it), and the viewer
   * otherwise works as usual. Setting it to `false` runs `update()`, which
   * carries on with the interrupted page and then with the others.
   * @type {boolean}
   */
  get renderingPaused() {
    return this.#renderingPaused;
  }

  set renderingPaused(paused) {
    if (this.#renderingPaused === paused) {
      return;
    }
    this.#renderingPaused = paused;
    if (this.#destroyed) {
      return;
    }
    if (paused) {
      this.renderingQueue.pause();
    } else {
      this.update();
    }
  }

  /**
   * [minerva] Renders the visible pages that have finished rendering again,
   * in place, at their current scale and rotation, as a zoom does: each keeps
   * showing its canvas until the new one has been drawn, and keeps its layers
   * as they are (their detail views render again too). For when the pixels of
   * a finished page may be gone, which pdf.js can't tell: GPU-backed canvases
   * (see `enableHWA`) can come back blank after the window was hidden, once
   * WebKit has let the system purge their backing stores, and nothing else
   * would ever render those pages again while they stay in the page cache.
   *
   * It ends with an `update()`, which renders them and anything else that is
   * still to render (lifting `releaseRenderingResources()`). During a scale
   * preview nothing is reset, as its commit renders the pages again anyway.
   * @returns {number} The number of pages to be rendered again.
   */
  redrawVisiblePages() {
    if (this.#destroyed || !this.pdfDocument) {
      return 0;
    }
    let count = 0;
    if (!this.#zoomPreview) {
      for (const { view } of this._getVisiblePages().views) {
        if (view.renderingState !== RenderingStates.FINISHED || !view.canvas) {
          continue;
        }
        // As `PDFPageView.update()` on a scale change, minus the hiding of
        // the kept layers: at an unchanged scale they need no relayout.
        view.reset({
          keepAnnotationLayer: true,
          keepAnnotationEditorLayer: true,
          keepXfaLayer: true,
          keepTextLayer: true,
          keepCanvasWrapper: true,
          keepAppLayer: true,
          hideKeptLayers: false,
        });
        count++;
      }
    }
    this.update();
    return count;
  }

  /**
   * [minerva] Destroys the viewer. It closes the current document as
   * `setDocument(null)` does (releasing all its pages), removes the viewer's
   * own listeners (container scroll and resize, `eventBus`, `document`) and
   * timeouts, and destroys the rendering queue and the localization service if
   * the viewer created them. A viewer that is thrown away without this (or
   * `setDocument(null)`) stays alive for good: its rendered text layers stay
   * registered with `TextLayerBuilder`'s static selection listener, and
   * through the DOM and its listeners they keep the page views, canvases and
   * viewer reachable. Afterwards `update()` and
   * `forceRendering()` do nothing, and the viewer must not be used again.
   * The `PDFDocumentProxy` is left to the caller, who should destroy it after
   * the viewer. Calling this more than once is harmless.
   */
  destroy() {
    if (this.#destroyed) {
      return;
    }
    this.setDocument(null);
    this.#destroyed = true;

    this.#cleanupTimeouts();
    this.#cleanupSwitchAnnotationEditorMode();
    this.#cancelResizeWork();
    this.#resizeObserver?.disconnect();
    this.#destroyAC.abort();

    if (this.#ownsL10n) {
      this.l10n.destroy();
    }
    if (this.defaultRenderingQueue) {
      this.renderingQueue?.destroy();
    }
  }

  /**
   * [minerva] The pages that `forceRendering()` renders around the visible
   * ones once those have rendered: the `prerenderPages` window, or else the
   * rendering queue's default of one page ahead; either way one more page ahead
   * in spread modes (its `preRenderExtra`).
   * @returns {PreRenderPages}
   */
  #getPreRenderWindow() {
    // As `preRenderExtra` in `forceRendering()`.
    const extra =
      this._spreadMode !== SpreadMode.NONE &&
      this._scrollMode !== ScrollMode.HORIZONTAL
        ? 1
        : 0;
    const { lead, trail } = this.#prerenderPages ?? { lead: 1, trail: 0 };
    return { lead: lead + extra, trail };
  }

  /**
   * [minerva] The size of the page cache for the visible pages `visible`.
   * Upstream's `max(DEFAULT_CACHE_SIZE, 2 * visiblePages + 1)`, with the
   * `pageCacheSize` option instead of `DEFAULT_CACHE_SIZE`, and never smaller
   * than the number of pages that the rendering queue renders for this
   * position (every page from the first to the last visible one, i.e. "holes"
   * included, plus `#getPreRenderWindow()`), plus one for a page whose render
   * starts before the next `update()`, e.g. when scrolling. In a smaller cache
   * each render would evict (destroy) a page the queue still wants, which it
   * would then render again, evicting another one, and so on forever.
   * `update()` applies it, and with `prerenderPages` `forceRendering()` grows
   * the cache to it for the pages visible when it picks a page to render (see
   * `#growBuffer()`).
   * @param {object} [visible] - As returned by `_getVisiblePages()`; without
   *   it, the size for a single visible page.
   * @returns {number}
   */
  #getBufferSize(visible = null) {
    const numVisible = visible?.views.length ?? 0;
    const span =
      numVisible > 0
        ? Math.max(numVisible, visible.last.id - visible.first.id + 1)
        : 1;
    const { lead, trail } = this.#getPreRenderWindow();
    return Math.max(
      this.#pageCacheSize,
      2 * numVisible + 1,
      span + lead + trail + 1
    );
  }

  /**
   * [minerva] The page IDs that `update()` moves to the end of the page cache,
   * i.e. the pages it evicts last. Upstream's visible pages, and with the
   * `prerenderPages` option every page the rendering queue renders for this
   * position. The cache evicts the least recently rendered pages first, which
   * after a change of scroll direction includes the far side of the window
   * that is now ahead: rendering the missing pages there would evict pages
   * that are still wanted, one after the other, each of them to be rendered
   * again. With the whole window kept, only pages outside it are evicted.
   * @param {object} visible - As returned by `_getVisiblePages()`.
   * @returns {Set<number>}
   */
  #getIdsToKeep(visible) {
    if (!this.#prerenderPages) {
      return visible.ids;
    }
    const { lead, trail } = this.#getPreRenderWindow();
    const scrollAhead = this.#getScrollAhead(visible);
    const ids = new Set();
    for (
      let id = Math.max(1, visible.first.id - (scrollAhead ? trail : lead)),
        ii = Math.min(
          this.pagesCount,
          visible.last.id + (scrollAhead ? lead : trail)
        );
      id <= ii;
      id++
    ) {
      ids.add(id);
    }
    return ids;
  }

  /**
   * [minerva] With the `prerenderPages` option, called by `forceRendering()`
   * each time it picks the next page to render: grows the page cache (never
   * shrinks it, that's for `update()`) to `#getBufferSize()` for the pages
   * visible now, moving the window to its most recently used end as `update()`
   * does. `update()` sized the cache for the pages visible then, but more of
   * them can have come into view since without an `update()`: when the
   * container grows (which neither scrolls nor zooms), or between a scroll and
   * the `update()` it schedules. The window around them can then outgrow the
   * cache, and rendering never settles (see `#getBufferSize()`), the visible
   * pages blanking and redrawing in turn.
   * @param {object} visible - As returned by `_getVisiblePages()`.
   */
  #growBuffer(visible) {
    if (visible.views.length === 0) {
      return;
    }
    const size = this.#getBufferSize(visible);
    if (size > this.#buffer.capacity) {
      this.#buffer.resize(size, this.#getIdsToKeep(visible));
    }
  }

  /**
   * [minerva] The space left around the page(s) by the named zoom values, see
   * the `fitPadding` option. Setting it applies the current zoom value again,
   * if it's a named one.
   * @type {"auto"|FitPadding|null}
   */
  get fitPadding() {
    return this.#fitPadding;
  }

  /**
   * @param {"auto"|FitPadding|null} value
   */
  set fitPadding(value) {
    const fitPadding = normalizeFitPadding(value);
    if (JSON.stringify(fitPadding) === JSON.stringify(this.#fitPadding)) {
      return;
    }
    this.#fitPadding = fitPadding;
    this.#fitPaddingCache = null;

    const scaleValue = this._currentScaleValue;
    if (this.pdfDocument && scaleValue && isNaN(scaleValue)) {
      this.#setScale(scaleValue, { noScroll: false });
    }
  }

  /**
   * [minerva] The scale that a named zoom value would set now, for the current
   * page and container (and the `fitPadding` option), without setting it.
   * @param {string} value - "page-actual", "page-width", "page-height",
   *   "page-fit" or "auto".
   * @returns {number|null} The scale, or `null` without a document, while the
   *   container isn't laid out, or for any other value.
   */
  getScaleForPreset(value) {
    const scale = this.#computePresetScale(value);
    return scale > 0 ? scale : null;
  }

  /**
   * [minerva] Limits a scale to the `minScale` and `maxScale` options. A named
   * limit (e.g. "page-width") is evaluated for the current page and the
   * container's size as of its last resize, so this never forces a layout; if
   * the limits cross, the smaller one wins. Every numeric zoom is limited this
   * way when it's set; this is for an embedder's own zoom gestures, so that
   * they stop where the viewer would.
   * @param {number} scale
   * @returns {number}
   */
  clampScale(scale) {
    let min = this.#resolveScaleLimit(this.minScale, MIN_SCALE);
    const max = this.#resolveScaleLimit(this.maxScale, MAX_SCALE);
    if (min !== null && max !== null) {
      min = Math.min(min, max);
    }
    return MathClamp(scale, min ?? 0, max ?? Infinity);
  }

  /**
   * [minerva] See `clampScale()`.
   * @param {number|string|null} limit - The `minScale` or `maxScale` option.
   * @param {number} fallback - For a named limit that can't be evaluated yet
   *   (no document, or no layout).
   * @returns {number|null}
   */
  #resolveScaleLimit(limit, fallback) {
    if (typeof limit === "string") {
      const scale =
        parseFloat(limit) > 0
          ? parseFloat(limit)
          : this.#computePresetScale(limit, this.#containerSize);
      return scale > 0 ? scale : fallback;
    }
    return limit > 0 ? limit : null;
  }

  /**
   * [minerva] The named `minScale` or `maxScale` (e.g. "page-width") that a
   * numeric `scale` reaches or passes, if any. `#setScale()` then sets that
   * named zoom value instead (at the same scale), so that the view stays
   * fitted: with `refitOnResize`, after a rotation, a scroll or spread mode
   * change, and for the next limit. Otherwise zooming out to a "page-width"
   * floor (even a no-op zoom out there) silently replaced "page-width" by the
   * number, and the page then kept that size in a wider container, below the
   * new floor.
   * @param {number} scale
   * @returns {string|null}
   */
  #getNamedScaleLimit(scale) {
    const clampedScale = this.clampScale(scale);
    for (const limit of [this.minScale, this.maxScale]) {
      if (typeof limit !== "string" || parseFloat(limit) > 0) {
        continue;
      }
      const limitScale = this.#computePresetScale(limit, this.#containerSize);
      // Within rounding of the limit: a gesture's target clamped by the
      // embedder (see `clampScale()`) is set again here.
      if (limitScale > 0 && Math.abs(clampedScale - limitScale) < 1e-9) {
        return limit;
      }
    }
    return null;
  }

  /**
   * [minerva] The scale for the named zoom value `value`, as `#setScale()`
   * computes it, without setting it.
   * @param {string} value
   * @param {object | null} [containerSize] - The `clientWidth` and
   *   `clientHeight` to use instead of the container's (reading those can
   *   force a layout).
   * @returns {number|null} The scale (zero or negative when the container is
   *   too small, or isn't laid out), or `null` without a current page or for a
   *   value that isn't a named zoom value.
   */
  #computePresetScale(value, containerSize = null) {
    if (parseFloat(value) > 0) {
      return null; // `#setScale()` would set it.
    }
    const options = { dryRun: true, containerSize, scale: null };
    this.#setScale(value, options);
    return options.scale;
  }

  /**
   * [minerva] The horizontal and vertical space that the named zoom values
   * leave around the page(s) (see the `fitPadding` option), given upstream's
   * for the same zoom value, which are kept in presentation mode and with
   * `removePageBorders`, and by "auto" with `ScrollMode.HORIZONTAL`.
   * @param {number} hPadding
   * @param {number} vPadding
   * @returns {Array<number>}
   */
  #getFitPadding(hPadding, vPadding) {
    const fitPadding = this.#fitPadding;
    if (!fitPadding || this.isInPresentationMode || this.removePageBorders) {
      return [hPadding, vPadding];
    }
    if (fitPadding !== "auto") {
      return [fitPadding.h, fitPadding.v];
    }
    if (this._scrollMode === ScrollMode.HORIZONTAL) {
      return [hPadding, vPadding];
    }
    // Measured once per layout: cleared on resize, on changes of the scroll or
    // spread mode, and with the document.
    this.#fitPaddingCache ??= this.#measureFitPadding();
    return [this.#fitPaddingCache ?? hPadding, vPadding];
  }

  /**
   * [minerva] For `fitPadding: "auto"`: the horizontal space that the layout
   * takes around the page(s) in a row, read from the computed style (so it
   * follows the embedder's CSS, and forced-colors mode): the page borders, the
   * margins of inline-level pages (spreads and wrapped scrolling; the margins
   * of a block-level page only centre it), the margins, borders and padding of
   * the elements between the pages and the container, and the container's
   * padding. Plus one pixel: the page sizes are rounded down with CSS
   * `round()`, but browsers without it use the exact size, and the container's
   * `clientWidth` is rounded.
   * @returns {number|null} `null` if the current page isn't in the container.
   */
  #measureFitPadding() {
    const div = this._pages[this._currentPageNumber - 1]?.div;
    if (!div || !this.container.contains(div)) {
      return null;
    }
    const sum = (style, props) =>
      props.reduce((total, prop) => total + (parseFloat(style[prop]) || 0), 0);
    const pageStyle = getComputedStyle(div);
    let padding = sum(pageStyle, ["borderLeftWidth", "borderRightWidth"]);
    if (pageStyle.display.startsWith("inline")) {
      padding += sum(pageStyle, ["marginLeft", "marginRight"]);
    }
    padding *= this.#pageWidthScaleFactor;

    const boxProps = [
      "marginLeft",
      "marginRight",
      "borderLeftWidth",
      "borderRightWidth",
      "paddingLeft",
      "paddingRight",
    ];
    let el = div.parentElement;
    while (el !== this.container) {
      padding += sum(getComputedStyle(el), boxProps);
      el = el.parentElement;
    }
    padding += sum(getComputedStyle(this.container), [
      "paddingLeft",
      "paddingRight",
    ]);
    return Math.ceil(padding) + 1;
  }

  /**
   * [minerva] Applies the scale and the scroll position that had to wait for
   * the container to be laid out (e.g. while it, or a parent, is
   * `display: none`, as in a hidden tab; see `#setScale()`,
   * `#scrollIntoView()` and `scrollPageIntoView()`), once it is: from
   * `update()`, and from the container's resize observer. Upstream fitted the
   * named zoom values to a 0x0 container (a negative scale), only logged an
   * error instead of scrolling, and recovered from neither once the container
   * was shown.
   * @returns {boolean} Whether a view is (still) pending.
   */
  #applyPendingView() {
    if (this.#applyingPendingView) {
      return true;
    }
    if (this.#pendingScaleValue === null && !this.#pendingScroll) {
      return false;
    }
    const { clientWidth, clientHeight } = this.container;
    if (!clientWidth || !clientHeight) {
      return true;
    }
    const scaleValue = this.#pendingScaleValue,
      scroll = this.#pendingScroll;
    this.#pendingScaleValue = null;
    this.#pendingScroll = null;
    // `update()` does nothing meanwhile, so that the pages aren't rendered at
    // the position before the scroll.
    this.#applyingPendingView = true;
    try {
      // Without a scroll of its own, the scale keeps the location, as it does
      // with layout (e.g. for a hidden tab whose view was laid out before).
      if (scaleValue !== null) {
        this.#setScale(scaleValue, { noScroll: !!scroll });
      }
      if (scroll?.params) {
        this.scrollPageIntoView(scroll.params);
      } else if (scroll) {
        const pageView = this._pages[scroll.pageNumber - 1];
        if (pageView) {
          this.#scrollIntoView(pageView, scroll.pageSpot, scroll.options);
        }
      }
    } finally {
      this.#applyingPendingView = false;
    }
    if (this.#pendingScaleValue !== null || this.#pendingScroll) {
      return true; // Still too small to fit anything.
    }
    this.update();
    return false;
  }

  /**
   * [minerva] While true, a `refitOnResize` refit follows every resize of the
   * container at once, in the resize observer's callback, instead of at most
   * every `REFIT_ON_RESIZE_INTERVAL`. The host sets it for the length of an
   * animated layout change (a docked panel gliding open beside the viewer),
   * where the throttle that keeps a sash drag cheap would show as the page
   * jumping in size a few times; the pages stay CSS-scaled until the resizing
   * stops either way.
   * @type {boolean}
   */
  get liveRefit() {
    return this.#liveRefit;
  }

  set liveRefit(value) {
    this.#liveRefit = !!value;
  }

  /**
   * [minerva] Called by the container's resize observer: records its size (see
   * `clampScale()`), then schedules applying a pending view (see
   * `#applyPendingView()`) or, with the `refitOnResize` option, fitting a named
   * zoom value to the new size.
   */
  #onContainerResize() {
    if (this.#destroyed) {
      return;
    }
    this.#fitPaddingCache = null;
    // Layout is up to date in a resize observer callback.
    const { clientWidth, clientHeight } = this.container;
    const previous = this.#containerSize;
    this.#containerSize = { clientWidth, clientHeight };
    if (!clientWidth || !clientHeight || !this.pdfDocument) {
      return;
    }
    if (this.#pendingScaleValue !== null || this.#pendingScroll) {
      this.#scheduleResizeWork(/* throttle = */ false);
      return;
    }
    const scaleValue = this._currentScaleValue;
    if (
      this.#refitOnResize &&
      scaleValue &&
      isNaN(scaleValue) &&
      (previous?.clientWidth !== clientWidth ||
        (this.#refitOnResize === "both" &&
          previous?.clientHeight !== clientHeight))
    ) {
      if (this.#liveRefit) {
        // [minerva] See `liveRefit`: fit now, in step with the container, so
        // the page never lags a frame behind it; drop any refit still queued.
        if (this.#resizeRafId !== null) {
          cancelAnimationFrame(this.#resizeRafId);
          this.#resizeRafId = null;
        }
        if (this.#resizeTimeoutId !== null) {
          clearTimeout(this.#resizeTimeoutId);
          this.#resizeTimeoutId = null;
        }
        this.#onResizeFrame();
        return;
      }
      this.#scheduleResizeWork(/* throttle = */ true);
    }
  }

  /**
   * [minerva] Runs `#onResizeFrame()` in the next animation frame, once for
   * all the resizes until then. With `throttle`, not before
   * `REFIT_ON_RESIZE_INTERVAL` has passed since the last refit: while the
   * container keeps being resized (a splitter being dragged), each refit lays
   * out every page again, so it mustn't happen on every frame. The last size
   * is always refitted.
   * @param {boolean} throttle
   */
  #scheduleResizeWork(throttle) {
    if (this.#resizeRafId !== null) {
      return;
    }
    const wait = throttle
      ? this.#lastRefitTime + REFIT_ON_RESIZE_INTERVAL - performance.now()
      : 0;
    if (wait > 0) {
      this.#resizeTimeoutId ??= setTimeout(() => {
        this.#resizeTimeoutId = null;
        this.#scheduleResizeWork(/* throttle = */ false);
      }, wait);
      return;
    }
    if (this.#resizeTimeoutId !== null) {
      clearTimeout(this.#resizeTimeoutId);
      this.#resizeTimeoutId = null;
    }
    this.#resizeRafId = requestAnimationFrame(() => {
      this.#resizeRafId = null;
      this.#onResizeFrame();
    });
  }

  /**
   * [minerva] See `#onContainerResize()`.
   */
  #onResizeFrame() {
    if (this.#destroyed || !this.pdfDocument) {
      return;
    }
    if (this.#pendingScaleValue !== null || this.#pendingScroll) {
      this.#applyPendingView();
      return;
    }
    // Not in the middle of a scale preview (see `previewScale()`): its commit
    // sets a new scale anyway, and `cancelScalePreview()` refits.
    if (this.#zoomPreview) {
      this.#zoomPreview.refit = true;
      return;
    }
    const scaleValue = this._currentScaleValue;
    if (
      !this.#refitOnResize ||
      !scaleValue ||
      !isNaN(scaleValue) ||
      this.isInPresentationMode ||
      this.isChangingPresentationMode
    ) {
      return;
    }
    const scale = this.#computePresetScale(scaleValue);
    if (!(scale > 0) || this.#isSameScale(scale)) {
      return;
    }
    this.#lastRefitTime = performance.now();
    // As the default viewer does on resize, keeping the location (see
    // `#setScaleUpdatePages()`), but the pages are only CSS-scaled until the
    // resizing has stopped (each refit postpones their redrawing again).
    this.#setScaleUpdatePages(scale, scaleValue, {
      noScroll: false,
      preset: true,
      drawingDelay: REFIT_ON_RESIZE_DRAWING_DELAY,
    });
  }

  /**
   * [minerva] Cancels the work scheduled by `#onContainerResize()`, and drops
   * any pending view and the measured fit padding (the document is closed).
   */
  #cancelResizeWork() {
    if (this.#resizeRafId !== null) {
      cancelAnimationFrame(this.#resizeRafId);
      this.#resizeRafId = null;
    }
    if (this.#resizeTimeoutId !== null) {
      clearTimeout(this.#resizeTimeoutId);
      this.#resizeTimeoutId = null;
    }
    this.#pendingScaleValue = null;
    this.#pendingScroll = null;
    this.#fitPaddingCache = null;
  }

  /**
   * @typedef {object} ScalePreviewOptions
   * @property {Array<number>} [origin] - The point to zoom around, in client
   *   coordinates (`[clientX, clientY]`, e.g. a pinch's midpoint or the mouse
   *   pointer): what is under it stays there. The default value is the centre
   *   of the container.
   */

  /**
   * [minerva] Shows the pages at `scale` without setting it: a CSS transform of
   * the `viewer` element, which the compositor applies to the pages as they're
   * rendered now, with no layout, no re-rendering and no layer updates, so that
   * it can follow every event of a pinch or of a wheel zoom. Each call scales
   * from the current scale (the latest call wins) around its `origin`, which
   * can move between calls (what is under the new origin stays in place).
   * `commitScale()` then sets the scale, keeping what the preview shows under
   * its origin in place, in the same task (so no frame shows the pages
   * unscaled in between); `cancelScalePreview()`, or any change of the scale,
   * rotation, scroll or spread mode, or document, removes the preview.
   *
   * In the vertical scroll mode without spreads, the preview only shows the
   * pages where they can be once the scale is set (see `#limitZoomPreview()`):
   * the document's ends don't come away from the container's, and pages
   * narrower than it are centred. What is under the origin moves, if need be.
   *
   * No new rendering starts while a preview is shown (the queue picks up again
   * once it's committed or cancelled): it'd be at the scale being replaced, and
   * thrown away. So pages that a preview scaled down brings into view stay
   * blank, unless they're already rendered (see the `prerenderPages` option).
   * A redraw postponed by a `drawingDelay` is postponed further.
   * @param {number} scale - The scale to show, limited by `clampScale()`.
   * @param {ScalePreviewOptions} [options]
   */
  previewScale(scale, { origin = null } = {}) {
    const baseScale = this._currentScale;
    if (
      this.#destroyed ||
      !this.pdfDocument ||
      !(scale > 0) ||
      !(baseScale > 0) ||
      this.isInPresentationMode ||
      this.isChangingPresentationMode
    ) {
      return;
    }
    const k = this.clampScale(scale) / baseScale;
    const { viewer } = this;
    let preview = this.#zoomPreview;
    if (!preview) {
      preview = this.#zoomPreview = {
        baseScale,
        k: 1,
        tx: 0,
        ty: 0,
        origin: null,
        refit: false,
        // Read before there's a transform, see `#limitZoomPreview()`.
        limits: this.#getZoomPreviewLimits(),
      };
      viewer.style.transformOrigin = "0 0";
      viewer.style.willChange = "transform";
    }
    const [x, y] = origin ?? this.#getContainerCentre();
    // The transform is `translate(tx, ty) scale(k)` around the viewer's
    // top-left corner, so a point at `p` from where the viewer is laid out is
    // shown at `p * k + t`. Where it's laid out is read each time rather than
    // once, which follows a scroll during the preview, and is cheap: only the
    // transform changed since the last layout, which needs no layout.
    const rect = viewer.getBoundingClientRect();
    const left = rect.left - preview.tx,
      top = rect.top - preview.ty;
    const px = x - left,
      py = y - top;
    // Keep what is under the origin in place: `p * k + t` is unchanged there.
    const dk = k / preview.k;
    preview.tx = px - dk * (px - preview.tx);
    preview.ty = py - dk * (py - preview.ty);
    // The client rect is scaled by the current transform, the layout isn't.
    this.#limitZoomPreview(preview, k, {
      left,
      top,
      width: rect.width / preview.k,
      height: rect.height / preview.k,
    });
    preview.k = k;
    preview.origin = [x, y];
    viewer.style.transform = `translate(${preview.tx}px, ${preview.ty}px) scale(${k})`;
  }

  /**
   * [minerva] What `#limitZoomPreview()` needs that a transform doesn't change,
   * read as a preview starts: the border-box width of the widest page (one
   * layout read, of a layout that's up to date), and the container's
   * direction. `null` (no limits) outside of the vertical scroll mode without
   * spreads, where a page is the only one in its row, centred in the viewer.
   * @returns {object | null}
   */
  #getZoomPreviewLimits() {
    if (
      this._scrollMode !== ScrollMode.VERTICAL ||
      this._spreadMode !== SpreadMode.NONE
    ) {
      return null;
    }
    let widest = null;
    for (const view of this._pages) {
      if (!widest || view.width > widest.width) {
        widest = view;
      }
    }
    const pageWidth = widest?.div.offsetWidth;
    return pageWidth > 0 ? { pageWidth, rtl: this._isContainerRtl } : null;
  }

  /**
   * [minerva] Moves a preview (`tx`, `ty` at the scale factor `k`, see
   * `previewScale()`) to where `commitScale()` can show it, given where the
   * viewer is laid out (`viewer`, client coordinates): with the pages as wide
   * as they're shown, centred if narrower than the container, else covering
   * it (the scroll position can't go past either side), and the viewer's top
   * no lower than with the container scrolled to the top, nor its bottom
   * higher than the container's (unless all of it fits: then at the top).
   * Without it, zooming out near either end of the document, or around an
   * origin off the pages' centre, previewed the pages where the commit
   * couldn't keep them (the scroll position is clamped, the pages are
   * centred), and they jumped there as the gesture ended. It's approximate by
   * as much as the page borders, the gaps between the pages and the viewer's
   * padding, which a preview scales and a commit doesn't.
   * @param {object} preview
   * @param {number} k
   * @param {object} viewer - `left`, `top`, `width`, `height`.
   */
  #limitZoomPreview(preview, k, viewer) {
    const { limits } = preview;
    if (!limits) {
      return;
    }
    const { container } = this;
    const rect = container.getBoundingClientRect();
    const left = rect.left + container.clientLeft,
      top = rect.top + container.clientTop;
    const { clientWidth: width, clientHeight: height } = container;

    const shownTop = viewer.top + preview.ty;
    const maxTop = viewer.top + container.scrollTop;
    const minTop = Math.min(maxTop, top + height - viewer.height * k);
    preview.ty += MathClamp(shownTop, minTop, maxTop) - shownTop;

    // Where the widest page is laid out in the viewer: centred, or else
    // overflowing it on the end side.
    const { pageWidth, rtl } = limits;
    let pageLeft = (viewer.width - pageWidth) / 2;
    if (pageLeft < 0) {
      pageLeft = rtl ? viewer.width - pageWidth : 0;
    }
    const shownLeft = viewer.left + preview.tx + pageLeft * k,
      shownWidth = pageWidth * k;
    const limitedLeft =
      shownWidth <= width
        ? left + (width - shownWidth) / 2
        : MathClamp(shownLeft, left + width - shownWidth, left);
    preview.tx += limitedLeft - shownLeft;
  }

  /**
   * @typedef {object} CommitScaleOptions
   * @property {Array<number>} [origin] - The point to zoom around, in client
   *   coordinates (`[clientX, clientY]`): what is under it (in the preview, if
   *   one is shown) stays there. The default value is the last `origin` given
   *   to `previewScale()` if a preview is shown, else none: then, as with the
   *   `currentScale` setter, the top-left corner of the view stays in place.
   * @property {number} [drawingDelay] - As for `updateScale()`: if 0 to 999,
   *   the pages are only CSS-scaled until that many milliseconds later (and,
   *   while a preview is shown, until it isn't). The default value is `-1`,
   *   i.e. the pages are redrawn at once.
   */

  /**
   * [minerva] Sets the scale, as the `currentScale` setter does (limited by
   * `clampScale()`), keeping what is under `origin` in place, and removes the
   * preview of `previewScale()`, if any, in the same task.
   *
   * It's made for the end of a zoom gesture: what is under `origin` is found
   * with a binary search among the pages, so it only reads the layout of a few
   * pages, however long the document, and once the pages are resized one
   * layout read and one scroll put it back under `origin`. Upstream's
   * `updateScale()` scrolled to the current location (`scrollIntoView()`
   * walks the `offsetParent`s, forcing the layout of the resized pages) and
   * then shifted that, as if the gaps between the pages were scaled too.
   * @param {number} [scale] - The default value is the previewed scale if a
   *   preview is shown, else the current scale.
   * @param {CommitScaleOptions} [options]
   */
  commitScale(scale = null, { origin = null, drawingDelay = -1 } = {}) {
    const preview = this.#zoomPreview;
    scale ??= preview ? preview.baseScale * preview.k : this._currentScale;
    if (this.#destroyed || !this.pdfDocument || !(scale > 0)) {
      this.cancelScalePreview();
      return;
    }
    origin ??= preview?.origin ?? null;
    // Read while the preview still shows what is under the origin.
    const anchor = origin ? this.#getZoomAnchor(origin) : null;
    // Unchanged, a named zoom value (e.g. "page-width") stays named, so that
    // `refitOnResize` keeps following it (and fits a resize during the
    // preview).
    const scaleValue = this._currentScaleValue;
    if (this.#isSameScale(scale) && scaleValue && isNaN(scaleValue)) {
      scale = scaleValue;
    }
    const previousScale = this._currentScale;
    this.#setScale(scale, { noScroll: false, drawingDelay, anchor });
    // `#setScale()` can leave the scale alone (no page, or no layout to fit
    // in), without removing the preview.
    this.#clearZoomPreview();
    // Only a scale change updates the view (and resumes rendering).
    if (this._currentScale === previousScale && this.defaultRenderingQueue) {
      this.update();
    }
  }

  /**
   * [minerva] Removes the preview of `previewScale()`, if any, without setting
   * the scale.
   */
  cancelScalePreview() {
    const preview = this.#zoomPreview;
    if (!preview) {
      return;
    }
    this.#clearZoomPreview();
    if (this.#destroyed || !this.pdfDocument) {
      return;
    }
    if (preview.refit) {
      this.#scheduleResizeWork(/* throttle = */ false);
    }
    // Rendering was paused, see `previewScale()`.
    if (this.defaultRenderingQueue) {
      this.update();
    }
  }

  /**
   * [minerva] Whether a preview of `previewScale()` is shown.
   * @type {boolean}
   */
  get isScalePreviewActive() {
    return !!this.#zoomPreview;
  }

  /**
   * [minerva] Removes the transform of `previewScale()`, if any.
   */
  #clearZoomPreview() {
    if (!this.#zoomPreview) {
      return;
    }
    this.#zoomPreview = null;
    const { style } = this.viewer;
    style.transform = "";
    style.transformOrigin = "";
    style.willChange = "";
  }

  /**
   * [minerva] The centre of the container, in client coordinates.
   * @returns {Array<number>}
   */
  #getContainerCentre() {
    const { left, top, width, height } = this.container.getBoundingClientRect();
    return [left + width / 2, top + height / 2];
  }

  /**
   * [minerva] What is under the client point `origin` (see `commitScale()`):
   * the page there, or else the nearest one, the point's position on it as
   * fractions of its content box (the page borders don't scale), and how far
   * outside of the content box it is, in client pixels (e.g. in the gap between
   * two pages, which doesn't scale either: then the nearest edge of the
   * nearest page stays in place). Read from client rects, so that a preview's
   * transform counts. The page is found with a binary search, as in
   * `getVisibleElements()`, and its neighbours: the point can be in the gap
   * before it, or, with several pages in a row (spreads, wrapped scrolling), on
   * another page of its row or of the row before.
   * @param {Array<number>} origin
   * @returns {object | null}
   */
  #getZoomAnchor([x, y]) {
    const views =
      this._scrollMode === ScrollMode.PAGE
        ? this.#scrollModePageState.pages
        : this._pages;
    const numViews = views.length;
    if (numViews === 0 || !Number.isFinite(x) || !Number.isFinite(y)) {
      return null;
    }
    const rects = new Map();
    const rectOf = view => {
      let rect = rects.get(view);
      if (!rect) {
        rect = view.div.getBoundingClientRect();
        rects.set(view, rect);
      }
      return rect;
    };
    const horizontal = this._scrollMode === ScrollMode.HORIZONTAL,
      rtl = horizontal && this._isContainerRtl;
    // The first page that ends after the point: rows of pages top to bottom,
    // or pages left to right (right to left in RTL).
    const index = Math.min(
      binarySearchFirstItem(views, view => {
        const rect = rectOf(view);
        if (!horizontal) {
          return rect.bottom > y;
        }
        return rtl ? rect.left < x : rect.right > x;
      }),
      numViews - 1
    );

    let anchorView = null,
      minDistance = Infinity;
    const consider = i => {
      const rect = rectOf(views[i]);
      const distance = Math.hypot(
        Math.max(rect.left - x, 0, x - rect.right),
        Math.max(rect.top - y, 0, y - rect.bottom)
      );
      if (distance < minDistance) {
        anchorView = views[i];
        minDistance = distance;
      }
      return rect;
    };
    if (horizontal) {
      for (let i = Math.max(index - 1, 0); i <= index; i++) {
        consider(i);
      }
    } else {
      const { top, bottom } = consider(index);
      // The rest of its row (the pages of a row are centred vertically)...
      for (let i = index + 1; i < numViews; i++) {
        if (rectOf(views[i]).top >= bottom) {
          break;
        }
        consider(i);
      }
      // ... and, before it, the rest of its row then the row before.
      let rowTop = top,
        rows = 0;
      for (let i = index - 1; i >= 0; i--) {
        if (rectOf(views[i]).bottom <= rowTop) {
          if (++rows > 1) {
            break;
          }
          rowTop = Infinity;
        }
        rowTop = Math.min(rowTop, consider(i).top);
      }
    }

    const { div } = anchorView;
    const rect = rectOf(anchorView);
    // A preview's scale: the client rect is transformed, the client sizes
    // aren't.
    const k = div.offsetWidth > 0 ? rect.width / div.offsetWidth : 1;
    const left = rect.left + div.clientLeft * k,
      top = rect.top + div.clientTop * k,
      width = div.clientWidth * k,
      height = div.clientHeight * k;
    const fx = width > 0 ? MathClamp((x - left) / width, 0, 1) : 0,
      fy = height > 0 ? MathClamp((y - top) / height, 0, 1) : 0;
    return {
      view: anchorView,
      x,
      y,
      fx,
      fy,
      dx: x - (left + fx * width),
      dy: y - (top + fy * height),
    };
  }

  /**
   * [minerva] Once the scale has changed, scrolls `anchor` (from
   * `#getZoomAnchor()`, before the change) back under the client point it was
   * read at, with one layout read (the resized pages need one anyway) and one
   * scroll.
   * @param {object | null} anchor
   * @returns {boolean} Whether it scrolled: not without an anchor, in
   *   presentation mode, or if its page isn't shown any more.
   */
  #scrollToZoomAnchor(anchor) {
    if (
      !anchor ||
      this.isInPresentationMode ||
      this.isChangingPresentationMode
    ) {
      return false;
    }
    const { div } = anchor.view;
    if (!div.isConnected || !this.viewer.contains(div)) {
      return false;
    }
    const rect = div.getBoundingClientRect();
    // As in `#getZoomAnchor()` (here only a transformed ancestor's scale).
    const k = div.offsetWidth > 0 ? rect.width / div.offsetWidth : 1;
    const x =
      rect.left +
      (div.clientLeft + anchor.fx * div.clientWidth) * k +
      anchor.dx;
    const y =
      rect.top + (div.clientTop + anchor.fy * div.clientHeight) * k + anchor.dy;
    const { container } = this;
    container.scrollLeft += (x - anchor.x) / k;
    container.scrollTop += (y - anchor.y) / k;
    return true;
  }

  /**
   * [minerva] The container's `scroll-padding-top`, in CSS pixels: the room
   * that scrolling to a page or a destination leaves above it (see
   * `scrollPageIntoView`). `auto`, the initial value, is none. Read when
   * scrolling there, never while scrolling.
   * @returns {number}
   */
  #getScrollPaddingTop() {
    const value = getComputedStyle(this.container).scrollPaddingTop;
    const padding = parseFloat(value) || 0;
    return value.endsWith("%")
      ? (padding * this.container.clientHeight) / 100
      : padding;
  }

  /**
   * [minerva] Scrolls an element of a page (e.g. a find match) into view
   * within the container (see the `findMatchScroll` option): vertically to the
   * spot given by `viewportFraction`, and horizontally, to its centre, only if
   * it isn't already within the container's width.
   * @param {HTMLElement} element
   * @param {object} [options] - `viewportFraction` and `behavior`, see
   *   `#scrollIntoView()`.
   */
  #scrollElementIntoView(element, options) {
    const div = element.closest(".page");
    const pageView =
      div && this._pages[(div.getAttribute("data-page-number") | 0) - 1];
    if (pageView?.div !== div) {
      return;
    }
    const elementRect = element.getBoundingClientRect(),
      pageRect = div.getBoundingClientRect();
    const pageSpot = { top: elementRect.top - pageRect.top - div.clientTop };
    const containerRect = this.container.getBoundingClientRect();
    if (
      elementRect.left < containerRect.left ||
      elementRect.right > containerRect.right
    ) {
      pageSpot.left = Math.max(
        0,
        elementRect.left -
          pageRect.left -
          div.clientLeft -
          (this.container.clientWidth - elementRect.width) / 2
      );
    }
    this.#scrollIntoView(pageView, pageSpot, options);
  }
}

export { PagesCountLimit, PDFPageViewBuffer, PDFViewer };
