import {
  EditorState,
  EditorView,
  HighlightStyle,
  bracketMatching,
  css,
  defaultKeymap,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSelectionMatches,
  history,
  historyKeymap,
  html,
  indentOnInput,
  indentWithTab,
  javascript,
  json,
  keymap,
  lineNumbers,
  markdown,
  python,
  redo,
  search,
  searchKeymap,
  syntaxHighlighting,
  tags,
  undo,
} from './codemirror-bundle.mjs';

const obsidianHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], color: '#c4b5fd' },
  { tag: [tags.string, tags.special(tags.string)], color: '#86efac' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: '#facc15' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: '#6e778a', fontStyle: 'italic' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: '#93c5fd' },
  { tag: [tags.typeName, tags.className, tags.definition(tags.typeName)], color: '#a5f3fc' },
  { tag: [tags.propertyName, tags.attributeName], color: '#cbd5e1' },
  { tag: [tags.tagName, tags.angleBracket], color: '#f9a8d4' },
  { tag: [tags.operator, tags.punctuation], color: '#94a3b8' },
]);

/**
 * @param {string} languageId
 */
function resolveLanguageExtension(languageId) {
  switch (languageId) {
    case 'javascript':
    case 'typescript':
      return javascript({ typescript: languageId === 'typescript', jsx: true });
    case 'json':
      return json();
    case 'python':
      return python();
    case 'markdown':
      return markdown();
    case 'css':
      return css();
    case 'html':
      return html();
    default:
      return [];
  }
}

/**
 * Mounts and manages CodeMirror 6 inside a ShadowRoot so style-mod uses
 * CSSStyleSheet / adoptedStyleSheets without injecting inline <style> tags (strict CSP safe).
 */
export class CodeMirrorStage {
  /**
   * @param {{
   *   mountEl: HTMLElement,
   *   onChange: (docText: string, selection: { startOffset: number, endOffset: number }) => void,
   *   onSelectionChange: (selection: { startOffset: number, endOffset: number }) => void,
   *   onSaveRequested: () => void,
   *   onQuickEditRequested: () => void,
   * }} options
   */
  constructor(options) {
    this.mountEl = options.mountEl;
    this.onChange = options.onChange;
    this.onSelectionChange = options.onSelectionChange;
    this.onSaveRequested = options.onSaveRequested;
    this.onQuickEditRequested = options.onQuickEditRequested;

    this.shadow = this.mountEl.attachShadow({ mode: 'open' });
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = './editor/codemirror-obsidian.css';
    this.shadow.appendChild(link);

    this.container = document.createElement('div');
    this.container.className = 'cm-host-root';
    this.shadow.appendChild(this.container);

    /** @type {EditorView | null} */
    this.view = null;
    this.suppressUpdate = false;
    this.currentPath = null;
  }

  /**
   * Loads a document tab into CodeMirror 6 (preserving or resetting state cleanly per path).
   * @param {{
   *   path: string,
   *   content: string,
   *   languageId: string,
   *   selection?: { startOffset: number, endOffset: number },
   * }} tab
   */
  setDocument(tab) {
    const start = Math.max(0, Math.min(tab.selection?.startOffset ?? 0, tab.content.length));
    const end = Math.max(start, Math.min(tab.selection?.endOffset ?? start, tab.content.length));

    if (this.view && this.currentPath === tab.path) {
      const currentText = this.view.state.doc.toString();
      if (currentText !== tab.content) {
        this.suppressUpdate = true;
        this.view.dispatch({
          changes: { from: 0, to: currentText.length, insert: tab.content },
          selection: { anchor: start, head: end },
        });
        this.suppressUpdate = false;
      } else {
        const sel = this.view.state.selection.main;
        if (sel.from !== start || sel.to !== end) {
          this.suppressUpdate = true;
          this.view.dispatch({
            selection: { anchor: start, head: end },
            scrollIntoView: true,
          });
          this.suppressUpdate = false;
        }
      }
      return;
    }

    if (this.view) {
      this.view.destroy();
      this.view = null;
    }

    this.currentPath = tab.path;
    const state = EditorState.create({
      doc: tab.content,
      selection: { anchor: start, head: end },
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        highlightSelectionMatches(),
        search(),
        syntaxHighlighting(obsidianHighlightStyle),
        resolveLanguageExtension(tab.languageId),
        keymap.of([
          {
            key: 'Mod-s',
            preventDefault: true,
            run: () => {
              this.onSaveRequested();
              return true;
            },
          },
          {
            key: 'Mod-i',
            preventDefault: true,
            run: () => {
              this.onQuickEditRequested();
              return true;
            },
          },
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (this.suppressUpdate) return;
          const mainSel = update.state.selection.main;
          const selObj = { startOffset: mainSel.from, endOffset: mainSel.to };
          if (update.docChanged) {
            this.onChange(update.state.doc.toString(), selObj);
          } else if (update.selectionSet) {
            this.onSelectionChange(selObj);
          }
        }),
      ],
    });

    this.view = new EditorView({
      state,
      parent: this.container,
      root: this.shadow,
    });
  }

  clear() {
    if (this.view) {
      this.view.destroy();
      this.view = null;
    }
    this.currentPath = null;
  }

  undo() {
    if (this.view) {
      undo(this.view);
      this.view.focus();
    }
  }

  redo() {
    if (this.view) {
      redo(this.view);
      this.view.focus();
    }
  }

  focus() {
    this.view?.focus();
  }
}
