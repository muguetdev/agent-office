import DOMPurify from 'dompurify';
import { h } from './dom';
import { L } from '../i18n';

// Mermaid diagrams in the bookshelf's docs: a ```mermaid block becomes the diagram it draws. Mermaid is
// big, so it's only fetched the first time a doc has one. A doc is anyone's on the floor to write, so
// Mermaid runs strict (no HTML labels, no click handlers, no scripts) and what it draws is sanitized as
// SVG before it touches the page; a diagram it can't draw keeps its source, with a note over it.

type Mermaid = typeof import('mermaid').default;

let loading: Promise<Mermaid> | undefined;
let id = 0;
const purify = DOMPurify(window);

function load(): Promise<Mermaid> {
  loading ??= import('mermaid').then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'default',
      htmlLabels: false,
      flowchart: { htmlLabels: false },
      maxTextSize: 100_000,
      maxEdges: 500,
      suppressErrorRendering: true,
    });
    return mermaid;
  });
  // A failed fetch can be tried again with the next doc.
  loading.catch(() => (loading = undefined));
  return loading;
}

/** Draws every ```mermaid block under `root` in place. Docs without one never load Mermaid. */
export async function renderMermaid(root: HTMLElement): Promise<void> {
  const blocks = [...root.querySelectorAll<HTMLElement>('pre > code.language-mermaid')];
  if (!blocks.length) return;
  let mermaid: Mermaid;
  try {
    mermaid = await load();
  } catch {
    return; // Mermaid couldn't load: the source stays, readable as code.
  }
  for (const code of blocks) {
    const pre = code.parentElement;
    if (!pre?.isConnected) continue;
    try {
      const { svg } = await mermaid.render(`md-mermaid-${++id}`, code.textContent ?? '');
      const clean = purify.sanitize(svg, {
        RETURN_DOM_FRAGMENT: true,
        USE_PROFILES: { svg: true, svgFilters: true },
        FORBID_TAGS: ['script', 'foreignObject', 'a'],
      });
      pre.replaceWith(h('figure.mermaid-diagram', { role: 'img', 'aria-label': L.markdown.diagram }, clean));
    } catch {
      pre.classList.add('mermaid-error');
      pre.before(h('p.mermaid-error-note', {}, L.markdown.diagramFailed));
    }
  }
}
