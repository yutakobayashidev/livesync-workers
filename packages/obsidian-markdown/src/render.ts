import type { Element, ElementContent, Properties, Root as HastRoot } from "hast";
import rehypeStringify from "rehype-stringify";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { parseTree, type AnyNode } from "./tree.js";

export type Embed =
  | { kind: "image"; src: string }
  /** Another note, shown inside this one. */
  | {
      kind: "note";
      /** Names the note, so a note that embeds itself is shown once. */
      id: string;
      href: string;
      title: string;
      /** The embedded note's Markdown. */
      source: string;
    };

/** How many notes deep an embed may sit inside other embeds. */
const MAX_EMBED_DEPTH = 3;

export type RenderOptions = {
  /** The embed id of the note being rendered, so that it is not shown inside itself. */
  id?: string;
  /**
   * The URL a `[[target]]` leads to, or null when it leads nowhere a reader
   * may go. A null link is written as plain text, so the page does not
   * reveal that the target exists.
   */
  resolveLink?: (target: string) => string | null;
  /**
   * What `![[target]]` or a local `![](target)` shows, or null to show
   * nothing. `within` is the id of the embedded note the embed is written
   * in, or null when it is written in the note being rendered.
   */
  resolveEmbed?: (target: string, within: string | null) => Embed | null;
  /** The URL a `#tag` leads to, or null for a tag that is only a label. */
  resolveTag?: (tag: string) => string | null;
};

type State = { all(node: unknown): ElementContent[] };
type Handler = (state: State, node: AnyNode) => ElementContent | ElementContent[] | undefined;

/**
 * Render a note's Markdown to an HTML fragment.
 *
 * Raw HTML in the note is dropped and URLs are limited to safe schemes, so
 * nothing a note contains can run a script on the page (ADR 0006).
 */
export function renderHtml(source: string, options: RenderOptions = {}): string {
  const processor = unified()
    .use(remarkRehype, { handlers: handlers(options) as never })
    .use(() => (tree: HastRoot) => {
      dropUnsafeUrls(tree);
      liftBlockEmbeds(tree);
    })
    .use(rehypeStringify);
  const hast = processor.runSync(parseTree(source) as never);
  return processor.stringify(hast as never);
}

function handlers(options: RenderOptions): Record<string, Handler> {
  // Ids of the embedded notes being rendered, outermost first.
  const stack: string[] = [];
  const resolveEmbed = (target: string) => (target ? (options.resolveEmbed?.(target, stack.at(-1) ?? null) ?? null) : null);

  const embedNote = (state: State, note: Extract<Embed, { kind: "note" }>, heading: string): ElementContent => {
    const title = element("p", { className: ["embed-title"] }, [
      element("a", { href: heading && !heading.startsWith("^") ? `${note.href}#${encodeURIComponent(heading)}` : note.href }, [
        { type: "text", value: note.title },
      ]),
    ]);
    const body = note.id === options.id || stack.includes(note.id) || stack.length >= MAX_EMBED_DEPTH ? null : section(parseTree(note.source), heading);
    let children: ElementContent[] = [];
    if (body) {
      stack.push(note.id);
      try {
        children = state.all({ type: "root", children: body });
      } finally {
        stack.pop();
      }
    }
    return element("div", { className: ["embed"], dataEmbed: "note" }, [title, ...children]);
  };

  return {
    wikilink: (state, node) => {
      const path = text(node.path);
      const heading = text(node.heading);
      const alias = text(node.alias);
      if (node.embedded === true) {
        const resolved = resolveEmbed(path);
        if (resolved === null) return undefined;
        return resolved.kind === "note" ? embedNote(state, resolved, heading) : image(resolved.src, alias);
      }

      const label = alias || text(node.value) || path;
      // A link to a heading of this same note: headings carry no ids yet.
      if (!path) return { type: "text", value: label };
      const href = options.resolveLink?.(path) ?? null;
      if (href === null) return element("span", { className: ["wikilink-unresolved"] }, [{ type: "text", value: label }]);
      const target = heading ? `${href}#${encodeURIComponent(heading)}` : href;
      return element("a", { className: ["wikilink"], href: target }, [{ type: "text", value: label }]);
    },
    tag: (_state, node) => {
      const tag = text(node.value);
      const label: ElementContent = { type: "text", value: `#${tag}` };
      const href = options.resolveTag?.(tag) ?? null;
      return href === null
        ? element("span", { className: ["tag"] }, [label])
        : element("a", { className: ["tag"], href }, [label]);
    },
    image: (_state, node) => {
      const url = text(node.url);
      const alt = text(node.alt);
      // An image from elsewhere is shown as written; one from the vault goes through the resolver.
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url) || url.startsWith("//")) return element("img", { src: url, alt, loading: "lazy" }, []);
      const resolved = resolveEmbed(localTarget(url));
      return resolved?.kind === "image" ? image(resolved.src, alt) : undefined;
    },
    highlight: (state, node) => element("mark", {}, state.all(node)),
    // Comments are the author's private notes to themselves.
    comment: () => undefined,
    footnote: (state, node) => element("span", { className: ["inline-footnote"] }, state.all(node)),
    callout: (state, node) =>
      element(
        "blockquote",
        { className: ["callout"], dataCallout: text(node.calloutType) || "note" },
        state.all(node),
      ),
    calloutTitle: (state, node) => element("p", { className: ["callout-title"] }, state.all(node)),
  };
}

function image(src: string, alias: string): ElementContent {
  // `![[image.png|300]]` and `![[image.png|300x200]]` give a size, anything else a description.
  const size = /^(\d+)(?:x(\d+))?$/.exec(alias);
  const properties: Properties = { src, alt: size ? "" : alias, loading: "lazy" };
  if (size) {
    properties.width = Number(size[1]);
    if (size[2]) properties.height = Number(size[2]);
  }
  return element("img", properties, []);
}

/** The vault path a Markdown image URL names: without query or fragment, percent-decoded. */
export function localTarget(url: string): string {
  const path = url.replace(/[?#].*$/, "");
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/**
 * The part of a note an embed shows: all of it, or with `heading` the
 * section under that heading. Null when the note has no such heading, and
 * for a block reference (`^id`), which is not supported.
 */
function section(tree: { children: unknown[] }, heading: string): AnyNode[] | null {
  const nodes = (tree.children as AnyNode[]).filter((node) => node.type !== "yaml");
  if (!heading) return nodes;
  if (heading.startsWith("^")) return null;
  const wanted = heading.trim().toLowerCase();
  const start = nodes.findIndex((node) => node.type === "heading" && plainText(node).trim().toLowerCase() === wanted);
  if (start < 0) return null;
  const depth = Number(nodes[start]!.depth);
  const rest = nodes.slice(start + 1);
  const end = rest.findIndex((node) => node.type === "heading" && Number(node.depth) <= depth);
  return [nodes[start]!, ...(end < 0 ? rest : rest.slice(0, end))];
}

function plainText(node: AnyNode): string {
  return typeof node.value === "string" ? node.value : (node.children ?? []).map(plainText).join("");
}

/**
 * An embedded note is written inside a paragraph but is a block. Where a
 * paragraph holds nothing else, replace the paragraph with it.
 */
function liftBlockEmbeds(node: HastRoot | ElementContent): void {
  if (!("children" in node)) return;
  const children = node.children as ElementContent[];
  for (let i = 0; i < children.length; i++) {
    const child = children[i]!;
    if (child.type === "element" && child.tagName === "p" && child.children.length > 0) {
      const solid = child.children.filter((inner) => !(inner.type === "text" && inner.value.trim() === ""));
      if (solid.length > 0 && solid.every(isNoteEmbed)) {
        children.splice(i, 1, ...solid);
        i += solid.length - 1;
      }
    }
  }
  for (const child of children) liftBlockEmbeds(child);
}

function isNoteEmbed(node: ElementContent): boolean {
  return node.type === "element" && node.tagName === "div" && node.properties.dataEmbed === "note";
}

function element(tagName: string, properties: Properties, children: ElementContent[]): Element {
  return { type: "element", tagName, properties, children };
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Whether a URL can be followed without running code: http(s), mailto, or relative to the site. */
export function isSafeUrl(url: string): boolean {
  const trimmed = url.trim();
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  if (!scheme) return !trimmed.startsWith("//");
  return ["http", "https", "mailto"].includes((scheme[1] ?? "").toLowerCase());
}

function dropUnsafeUrls(node: HastRoot | ElementContent): void {
  if (node.type === "element") {
    for (const name of ["href", "src"] as const) {
      const value = node.properties[name];
      if (typeof value === "string" && !isSafeUrl(value)) delete node.properties[name];
    }
  }
  if ("children" in node) for (const child of node.children) dropUnsafeUrls(child as ElementContent);
}
