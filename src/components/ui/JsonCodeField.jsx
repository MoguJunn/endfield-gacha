import { useEffect, useRef } from 'react';
import { Compartment, EditorState, Transaction } from '@codemirror/state';
import { EditorView, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { json } from '@codemirror/lang-json';
import { HighlightStyle, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { autocompletion, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { tags } from '@lezer/highlight';

const highlighting = HighlightStyle.define([
  { tag: tags.propertyName, color: 'var(--jr-key)' },
  { tag: tags.string, color: 'var(--jr-string)' },
  { tag: [tags.number, tags.bool, tags.null], color: 'var(--jr-literal)' },
]);

export default function JsonCodeField({ value, onChange, label, disabled, complete }) {
  const host = useRef(null);
  const editor = useRef(null);
  const config = useRef(new Compartment());
  const callbacks = useRef({ onChange, complete });
  useEffect(() => { callbacks.current = { onChange, complete }; }, [onChange, complete]);

  useEffect(() => {
    const view = new EditorView({ parent: host.current, state: EditorState.create({ extensions: [
      json(), lineNumbers(), history(), highlightActiveLine(), indentOnInput(), closeBrackets(),
      syntaxHighlighting(highlighting), EditorView.lineWrapping,
      keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap]),
      autocompletion({ override: [context => callbacks.current.complete?.(context) ?? null] }),
      EditorView.updateListener.of(update => {
        if (update.docChanged && update.transactions.some(transaction => transaction.annotation(Transaction.userEvent))) {
          callbacks.current.onChange(update.state.doc.toString());
        }
      }),
      config.current.of([]),
    ] }) });
    editor.current = view;
    return () => { editor.current = null; view.destroy(); };
  }, []);

  useEffect(() => {
    editor.current.dispatch({ effects: config.current.reconfigure([
      EditorState.readOnly.of(Boolean(disabled)), EditorView.editable.of(!disabled),
      EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'false', autocorrect: 'off' }),
    ]) });
  }, [disabled, label]);

  useEffect(() => {
    const view = editor.current;
    const current = view.state.doc.toString();
    // CodeMirror uses LF internally, including for text pasted from Windows.
    const next = value.replace(/\r\n?/g, '\n');
    if (current !== next) view.dispatch({ changes: { from: 0, to: current.length, insert: next }, annotations: Transaction.addToHistory.of(false) });
  }, [value]);

  return <div ref={host} className="jr-code-field" />;
}
