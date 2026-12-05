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

// [minerva] A local file (not in upstream pdf.js): the text decorations of the
// `textDecorator` option of `TextLayerBuilder`, which `TextHighlighter` keeps
// through find highlighting.

/**
 * A range of a text item's string that is rendered in a span of its own, nested
 * in the item's span (as find highlights are).
 * @typedef {object} TextDecoration
 * @property {number} begin - The index of the range's first character.
 * @property {number} end - The index after the range's last character.
 * @property {string} [className] - Classes for the span, besides `appended`
 *   (which keeps it in the item's text flow, see text_layer_builder.css).
 * @property {{[key: string]: string}} [attrs] - Attributes for the span.
 */

/**
 * The decorations of a text item that `textDecorator` returned, checked: in
 * the string, non-empty, in order and not overlapping.
 * @param {Array<TextDecoration>|null|undefined} decorations
 * @param {number} length - The length of the item's string.
 * @returns {Array<TextDecoration>|null}
 */
function validateTextDecorations(decorations, length) {
  if (!Array.isArray(decorations) || decorations.length === 0) {
    return null;
  }
  const valid = decorations
    .filter(
      d =>
        Number.isInteger(d?.begin) &&
        Number.isInteger(d.end) &&
        d.begin >= 0 &&
        d.begin < d.end &&
        d.end <= length
    )
    .sort((a, b) => a.begin - b.begin);
  let end = 0;
  const result = [];
  for (const decoration of valid) {
    if (decoration.begin >= end) {
      result.push(decoration);
      end = decoration.end;
    }
  }
  return result.length > 0 ? result : null;
}

/**
 * Appends `str.substring(from, to)` to `div`, as text nodes, and as a span for
 * each decoration that lies within it. A decoration that only partly does
 * (e.g. one cut by a find highlight) is appended as plain text.
 * @param {HTMLElement} div
 * @param {string} str
 * @param {number} from
 * @param {number|undefined} to - The end of the text, `undefined` for the end
 *   of the string.
 * @param {Array<TextDecoration>} decorations - As `validateTextDecorations()`
 *   returns them.
 */
function appendDecoratedText(div, str, from, to, decorations) {
  to ??= str.length;
  let pos = from;
  for (const { begin, end, className, attrs } of decorations) {
    if (begin >= to) {
      break;
    }
    if (begin < pos || end > to) {
      continue;
    }
    if (begin > pos) {
      div.append(str.substring(pos, begin));
    }
    const span = document.createElement("span");
    span.className = className ? `${className} appended` : "appended";
    if (attrs) {
      for (const name in attrs) {
        span.setAttribute(name, attrs[name]);
      }
    }
    span.textContent = str.substring(begin, end);
    div.append(span);
    pos = end;
  }
  if (pos < to) {
    div.append(str.substring(pos, to));
  }
}

export { appendDecoratedText, validateTextDecorations };
