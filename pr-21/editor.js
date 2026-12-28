// SPDX-License-Identifier: MIT

// The SFZ text of the player. A transparent <textarea> takes the changes, over a
// <pre> which shows the same text with colors.

export function dedent(text) {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\t/g, '  ').split('\n');
  while (lines.length && !lines[0].trim())
    lines.shift();

  while (lines.length && !lines.at(-1).trim())
    lines.pop();

  const indents = lines.filter((line) => line.trim()).map((line) => line.search(/\S/));
  const indent = Math.min(...indents, Infinity);
  return lines.map((line) => line.slice(indent)).join('\n');
}

export function highlight(text) {
  const pattern = /(?<comment>\/\/.*|\/\*[^]*?\*\/)|(?<header><\w+>)|(?<directive>#(?:define|include)\b)|(?<opcode>[\w$]+(?==))/g;
  const nodes = [];
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    const span = document.createElement('span');
    span.className = Object.keys(match.groups).find((name) => match.groups[name]);
    span.textContent = match[0];
    nodes.push(text.slice(end, match.index), span);
    end = match.index + match[0].length;
  }
  nodes.push(text.slice(end));
  return nodes;
}

export class Editor {
  /**
   * @param {HTMLElement} element has the <textarea> and the <pre>
   * @param {string} text
   * @param {() => void} changed called when the user changes the text
   */
  constructor(element, text, changed) {
    this.area = element.querySelector('textarea');
    this.colors = element.querySelector('pre');
    this.area.value = text;
    this.showColors();
    this.area.addEventListener('input', () => {
      this.showColors();
      changed();
    });
    this.area.addEventListener('scroll', () => { this.colors.scrollLeft = this.area.scrollLeft; });
    // Give the computer keys back to the keyboard
    this.area.addEventListener('keydown', (event) => {
      if (event.key === 'Escape')
        this.area.blur();
    });
  }

  get text() {
    return this.area.value;
  }

  set text(value) {
    this.area.value = value;
    this.showColors();
  }

  showColors() {
    // A last empty line only shows with something after it
    this.colors.replaceChildren(...highlight(this.text), '\n');
  }
}
