import type { Element, ElementContent, Properties, Root as HastRoot } from "hast";
import rehypeStringify from "rehype-stringify";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { parseTree, type AnyNode } from "./tree.js";

export type Embed = { kind: "image"; src: string };

export type RenderOptions = {
  /**
   * The URL a `[[target]]` leads to, or null when it leads nowhere a reader
   * may go. A null link is written as plain text, so the page does not
   * reveal that the target exists.
   */
  resolveLink?: (target: string) => string | null;
  /** What `![[target]]` shows, or null to show nothing. */
  resolveEmbed?: (target: string) => Embed | null;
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
    .use(() => (tree: HastRoot) => dropUnsafeUrls(tree))
    .use(rehypeStringify);
  const hast = processor.runSync(parseTree(source) as never);
  return processor.stringify(hast as never);
}

function handlers(options: RenderOptions): Record<string, Handler> {
  return {
    wikilink: (_state, node) => {
      const path = text(node.path);
      const heading = text(node.heading);
      const alias = text(node.alias);
      if (node.embedded === true) return embed(path, alias, options);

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

function embed(path: string, alias: string, options: RenderOptions): ElementContent | undefined {
  const resolved = path ? (options.resolveEmbed?.(path) ?? null) : null;
  if (resolved === null) return undefined;
  // `![[image.png|300]]` and `![[image.png|300x200]]` give a size, anything else a description.
  const size = /^(\d+)(?:x(\d+))?$/.exec(alias);
  const properties: Properties = { src: resolved.src, alt: size ? "" : alias, loading: "lazy" };
  if (size) {
    properties.width = Number(size[1]);
    if (size[2]) properties.height = Number(size[2]);
  }
  return element("img", properties, []);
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
