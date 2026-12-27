/**
 * @fileoverview Render Stack Exchange HTML fragments as Markdown in source order.
 * @module services/stackexchange/html-normalizer
 */
import { decodeHTMLStrict } from 'entities';
import { Tokenizer } from 'htmlparser2';

/** Resolve a successful API site parameter or host when no post link is available. */
export function siteOrigin(site: string): string {
  const name = site.trim().toLowerCase();
  if (/(?:^|\.)(?:stackoverflow|superuser|serverfault|askubuntu|stackapps)$/.test(name))
    return `https://${name}.com`;
  if (!name.includes('.') || name.endsWith('.meta')) return `https://${name}.stackexchange.com`;
  return `https://${name}`;
}

/** Decode complete character references once, including on plain-text metadata. */
export function decodeHtmlEntities(text: string): string {
  return decodeHTMLStrict(text).replaceAll('\u00a0', ' ');
}

type Tag = { name: string; attrs: Map<string, string>; end?: number; trailingSpace?: string };
type Token = string | Tag | { close: Tag };

/**
 * Pair the tags SE emits before rendering, so a malformed unclosed wrapper
 * can be ignored without discarding its text. No recursive DOM walk.
 */
function tokenize(html: string): Token[] {
  const tokens: Token[] = [];
  const open = new Map<string, Tag[]>();
  const itemBases: number[] = [];
  function closeTag(name: string) {
    const close = open.get(name)?.pop();
    if (!close) return;
    close.end = tokens.length;
    tokens.push({ close });
  }
  /** A sibling item or the end of its list can stand in for </li>. */
  function finishItem() {
    const base = itemBases.at(-1);
    if (base !== undefined && (open.get('li')?.length ?? 0) > base) closeTag('li');
  }
  let current: Tag;
  let attr: string;
  let value: string;
  const tokenizer = new Tokenizer(
    { decodeEntities: false },
    {
      ontext(start, end) {
        tokens.push(decodeHtmlEntities(html.slice(start, end)));
      },
      onopentagname(start, end) {
        current = { name: html.slice(start, end).toLowerCase(), attrs: new Map() };
      },
      onattribname(start, end) {
        attr = html.slice(start, end).toLowerCase();
        value = '';
      },
      onattribdata(start, end) {
        value += html.slice(start, end);
      },
      onattribend() {
        current.attrs.set(attr, decodeHtmlEntities(value));
      },
      onopentagend() {
        if (current.name === 'ul' || current.name === 'ol')
          itemBases.push(open.get('li')?.length ?? 0);
        if (current.name === 'li') finishItem();
        tokens.push(current);
        if (['br', 'hr', 'img'].includes(current.name)) return;
        let stack = open.get(current.name);
        if (!stack) {
          stack = [];
          open.set(current.name, stack);
        }
        stack.push(current);
      },
      onselfclosingtag() {
        tokens.push(current);
      },
      onclosetag(start, end) {
        const name = html.slice(start, end).toLowerCase();
        if (name === 'ul' || name === 'ol') {
          finishItem();
          itemBases.pop();
        }
        closeTag(name);
      },
      onend() {},
      oncomment() {},
      onprocessinginstruction() {},
      ondeclaration() {},
      oncdata() {},
      onattribentity() {},
      ontextentity() {},
    },
  );
  tokenizer.write(html);
  tokenizer.end();
  return tokens;
}

function renderCode(tag: Tag, text: string): string {
  let width = tag.name === 'pre' ? 3 : 1;
  for (const run of text.matchAll(/`+/g)) width = Math.max(width, run[0].length + 1);
  const fence = '`'.repeat(width);
  if (tag.name === 'pre') {
    const language =
      /(?:^|\s)lang(?:uage)?-([^\s`]+)/.exec(tag.attrs.get('class') ?? '')?.[1] ?? '';
    return `${fence}${language}\n${text}${text.endsWith('\n') ? '' : '\n'}${fence}`;
  }
  const pad =
    text.startsWith('`') ||
    text.endsWith('`') ||
    (text.startsWith(' ') && text.endsWith(' ') && text.trim())
      ? ' '
      : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

function resolveTarget(target: string, origin?: string): string {
  if (!origin || /^[a-z][a-z\d+.-]*:/i.test(target)) return target;
  return URL.parse(target, origin)?.href ?? target;
}

function destination(url: string, cell: boolean): string {
  const target = /[\s()<>\\]/.test(url) ? `<${url.replace(/[\\<>]/g, '\\$&')}>` : url;
  return cell ? target.replaceAll('|', '\\|') : target;
}

function prose(text: string, cell: boolean): string {
  const literal = cell
    ? text.replaceAll('\\', '\\\\').replaceAll('|', '\\|').replace(/\s+/g, ' ')
    : text;
  return literal.replace(/<(?=(?:\/?[a-z]|[!?])[^<>]*>)/gi, '\\<');
}

const marks = new Map([
  ['b', '**'],
  ['strong', '**'],
  ['i', '_'],
  ['em', '_'],
  ['s', '~~'],
  ['del', '~~'],
  ['strike', '~~'],
]);

/** Convert a post or comment. Only relative destinations use the supplied site. */
export function normalizeHtml(html: string, siteUrl?: string): string {
  if (!html) return '';
  const origin = siteUrl && URL.parse(siteUrl)?.origin;
  const tokens = tokenize(html);
  const out: string[] = [];
  const prefixes: string[] = [];
  const lists: { next?: number }[] = [];
  let pending = 0;
  let sharedDepth = 0;
  let joinedMark = false;
  let firstMarker: { depth: number; text: string } | undefined;
  let cell = false;
  let firstRow = false;
  let columns = 0;
  let header = false;
  let tableWidth = 0;
  let headerEnd: { index: number; width: number; prefix: string } | undefined;

  /** Delay breaks until there is text. A blank line between siblings
   * belongs only to the containers that enclose both of them. */
  function separate(count: number) {
    sharedDepth = Math.min(sharedDepth, prefixes.length);
    if (!firstMarker) pending = Math.max(pending, count);
  }
  function write(text: string) {
    if (!text) return;
    if (pending || !out.length) {
      if (out.length)
        out.push(pending === 2 ? `\n${prefixes.slice(0, sharedDepth).join('')}\n` : '\n');
      out.push(
        firstMarker
          ? prefixes.slice(0, firstMarker.depth).join('') + firstMarker.text
          : prefixes.join(''),
      );
      sharedDepth = prefixes.length;
      firstMarker = undefined;
      pending = 0;
    }
    if (text.includes('\n') && prefixes.length) {
      const prefix = prefixes.join('');
      out.push(text.replaceAll('\n', () => `\n${prefix}`));
    } else out.push(text);
  }

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (typeof token === 'string') {
      if ((pending || (columns && !cell)) && !token.trim()) continue;
      const next = tokens[i + 1];
      let text = pending ? token.trimStart() : token;
      if (
        next &&
        typeof next !== 'string' &&
        'close' in next &&
        ['p', 'li', 'blockquote'].includes(next.close.name)
      )
        text = text.trimEnd();
      write(prose(text.replace(/\n{3,}/g, '\n\n'), cell));
      continue;
    }
    if (!token) continue;
    const closing = 'close' in token;
    const tag = closing ? token.close : token;
    const { name, attrs, end } = tag;
    const mark = marks.get(name);
    if (mark) {
      if (end === undefined) continue;
      if (closing) {
        const next = tokens[i + 1];
        // A closing delimiter touching an identical opener becomes one literal run.
        joinedMark =
          !!next &&
          typeof next !== 'string' &&
          'name' in next &&
          next.end !== undefined &&
          marks.get(next.name) === mark;
        if (!joinedMark) write(mark);
        if (tag.trailingSpace) write(tag.trailingSpace);
      } else {
        const first = tokens[i + 1];
        if (typeof first === 'string') {
          const trimmed = first.trimStart();
          write(first.slice(0, first.length - trimmed.length));
          tokens[i + 1] = trimmed;
        }
        const last = tokens[end - 1];
        if (typeof last === 'string') {
          const trimmed = last.trimEnd();
          tokens[end - 1] = trimmed;
          tag.trailingSpace = last.slice(trimmed.length);
        }
        if (!joinedMark) write(mark);
        joinedMark = false;
      }
      continue;
    }
    switch (name) {
      case 'pre':
      case 'code':
      case 'kbd': {
        if (end === undefined || closing) break;
        let text = '';
        let cursor = i + 1;
        for (; cursor < end; cursor++) {
          const part = tokens[cursor];
          if (typeof part === 'string') text += part;
          else if (part && 'name' in part && part.name === 'br') text += '\n';
          else if (name === 'kbd') break;
        }
        // Rich key labels need the normal inline renderer, including links and images.
        if (cursor < end) break;
        i = end;
        if (name === 'kbd' && !text) break;
        if (name === 'pre') separate(2);
        else if (!pending && out.at(-1)?.endsWith('`')) write(' ');
        const code = renderCode(tag, text);
        write(cell ? code.replaceAll('|', '\\|') : code);
        if (name === 'pre') separate(2);
        break;
      }
      case 'a': {
        const href = attrs.get('href');
        if (end === undefined || href === undefined) break;
        if (closing) write(`](${destination(resolveTarget(href, origin), cell)})`);
        else {
          write('[');
          if (end === i + 1) write(prose(resolveTarget(href, origin), cell));
        }
        break;
      }
      case 'img': {
        const src = attrs.get('src');
        if (src && !closing)
          write(
            `![${prose(attrs.get('alt') ?? '', cell)}](${destination(resolveTarget(src, origin), cell)})`,
          );
        break;
      }
      case 'sup':
      case 'sub':
        if (!closing) write(name === 'sup' ? '^' : '_');
        break;
      case 'p':
        separate(2);
        break;
      case 'hr':
        separate(2);
        write('---');
        separate(2);
        break;
      case 'br':
        write(cell ? ' ' : '\n');
        break;
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        separate(2);
        if (!closing) write(`${'#'.repeat(Number(name[1]))} `);
        break;
      case 'blockquote':
        if (end === undefined) break;
        if (closing) prefixes.pop();
        else {
          prefixes.push('> ');
          if (firstMarker) firstMarker.text += '> ';
        }
        separate(2);
        break;
      case 'ol':
      case 'ul': {
        if (end === undefined) break;
        if (closing) lists.pop();
        // Without a blank line Markdown treats parent prose as a continuation of the child.
        separate(closing || !lists.length ? 2 : 1);
        if (!closing) {
          const start = attrs.get('start')?.trim() ?? '';
          const next =
            /^[+-]?\d+$/.test(start) && Number.isSafeInteger(Number(start)) ? Number(start) : 1;
          lists.push(name === 'ol' ? { next } : {});
        }
        break;
      }
      case 'li': {
        const list = lists.at(-1);
        if (!list || end === undefined) break;
        if (closing) {
          prefixes.pop();
          firstMarker = undefined;
          pending = 1;
        } else {
          separate(1);
          const marker = list.next === undefined ? '- ' : `${list.next++}. `;
          if (firstMarker) firstMarker.text += marker;
          else firstMarker = { depth: prefixes.length, text: marker };
          prefixes.push(' '.repeat(marker.length));
        }
        separate(1);
        break;
      }
      case 'table':
        // Markdown readers discard cells beyond the width of the first row.
        if (closing && headerEnd) {
          out[headerEnd.index] =
            `${'  |'.repeat(tableWidth - headerEnd.width)}\n${headerEnd.prefix}|${' --- |'.repeat(tableWidth)}`;
        }
        tableWidth = 0;
        headerEnd = undefined;
        firstRow = true;
        columns = 0;
        separate(2);
        break;
      case 'tr':
        if (!closing) {
          columns = 0;
          header = false;
        } else {
          tableWidth = Math.max(columns, tableWidth);
          if (firstRow && header) {
            headerEnd = { index: out.length, width: columns, prefix: prefixes.join('') };
            out.push('');
          }
          firstRow = false;
          separate(1);
        }
        break;
      case 'td':
      case 'th':
        cell = !closing;
        if (closing) write(' |');
        else {
          if (name === 'th') header = true;
          write(columns++ === 0 ? '| ' : ' ');
        }
        break;
    }
  }
  return out.join('').trim();
}
