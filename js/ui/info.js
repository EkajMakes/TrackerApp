/**
 * ui/info.js — the daily quote, and the to-dos that are not on the standing list.
 *
 * Adding and editing happen in the bottom sheet, not inline: this tab repaints
 * on a timer, and a form drawn here would lose what was being typed.
 */

import { clear, el, empty } from './dom.js';

function quotePiece(quote, actions) {
  const figure = el('figure', 'quote');
  // Long ones step down a size so the piece still fits above the fold.
  if (quote.text.length > 130) figure.classList.add('is-long');
  figure.append(el('blockquote', 'quote-text', quote.text));
  const foot = el('figcaption', 'quote-by');
  foot.append(el('span', null, quote.by));
  const another = el('button', 'quote-next', 'Another');
  another.type = 'button';
  another.addEventListener('click', () => actions.anotherQuote());
  foot.append(another);
  figure.append(foot);
  return figure;
}

function todoRow(todo, actions) {
  const row = el('button', 'todo');
  row.type = 'button';
  const main = el('div', 'tile-main');
  main.append(el('div', 'todo-label', todo.label));
  if (todo.note) main.append(el('div', 'tile-meta', todo.note));
  row.append(main, el('div', 'todo-pts', todo.awarded === undefined ? `+${todo.points}` : `+${todo.awarded} · ${todo.dateLabel}`));
  row.addEventListener('click', () => actions.editTodo(todo));
  return row;
}

export function renderInfo(root, view, actions) {
  clear(root);
  const { info } = view;

  root.append(info.quote ? quotePiece(info.quote, actions) : empty('quotes.json could not be loaded.'));

  root.append(el('h2', 'sec', 'Your to-dos'));
  if (info.active.length) {
    for (const todo of info.active) root.append(todoRow(todo, actions));
  } else {
    root.append(empty('Work that isn’t on the standing list goes here. It shows up on Today.'));
  }
  if (info.active.length >= info.limits.maxActive) {
    root.append(el('p', 'prose',
      `That’s ${info.limits.maxActive}, the most you can have open at once. Finish one, or tap one to change it.`));
  } else {
    const add = el('button', 'btn btn-ghost', 'Add a to-do');
    add.type = 'button';
    add.addEventListener('click', () => actions.editTodo(null));
    root.append(add);
  }

  if (info.done.length) {
    root.append(el('h2', 'sec', 'Done'));
    const list = el('div', 'todo-done');
    for (const todo of info.done) list.append(todoRow(todo, actions));
    root.append(list);
  }
}
