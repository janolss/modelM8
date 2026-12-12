/**
 * A small XML reader for the export files of 2c8: elements, attributes, text and the
 * five standard and numeric entities. It does not read doctypes or external entities, so
 * nothing in a file is ever fetched or expanded.
 */
export type XmlNode = {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
};

const NAMED: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const MAX_DEPTH = 64;

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith("#x")) return String.fromCodePoint(Number.parseInt(body.slice(2), 16));
    if (body.startsWith("#")) return String.fromCodePoint(Number.parseInt(body.slice(1), 10));
    return NAMED[body] ?? whole;
  });
}

const local = (name: string) => name.slice(name.indexOf(":") + 1);

function attributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of source.matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    const name = match[1] ?? "";
    if (name === "xmlns" || name.startsWith("xmlns:")) continue;
    attrs[local(name)] = decodeEntities(match[2] ?? match[3] ?? "");
  }
  return attrs;
}

export function parseXml(xml: string): XmlNode {
  const root: XmlNode = { name: "", attrs: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];
  const source = xml.replace(/^﻿/, "");
  let at = 0;
  while (at < source.length) {
    const open = source.indexOf("<", at);
    const top = stack[stack.length - 1] as XmlNode;
    if (open < 0) {
      top.text += decodeEntities(source.slice(at));
      break;
    }
    if (open > at) top.text += decodeEntities(source.slice(at, open));
    if (source.startsWith("<!--", open)) {
      const close = source.indexOf("-->", open);
      if (close < 0) throw new Error("the XML is damaged");
      at = close + 3;
    } else if (source.startsWith("<![CDATA[", open)) {
      const close = source.indexOf("]]>", open);
      if (close < 0) throw new Error("the XML is damaged");
      top.text += source.slice(open + 9, close);
      at = close + 3;
    } else if (source.startsWith("<?", open)) {
      const close = source.indexOf("?>", open);
      if (close < 0) throw new Error("the XML is damaged");
      at = close + 2;
    } else if (source.startsWith("<!", open)) {
      throw new Error("the XML has a doctype, which is not read");
    } else {
      const close = source.indexOf(">", open);
      if (close < 0) throw new Error("the XML is damaged");
      const tag = source.slice(open + 1, close);
      at = close + 1;
      if (tag.startsWith("/")) {
        if (stack.length < 2 || local(tag.slice(1).trim()) !== top.name) {
          throw new Error("the XML is damaged");
        }
        stack.pop();
      } else {
        const selfClosing = tag.endsWith("/");
        const body = selfClosing ? tag.slice(0, -1) : tag;
        const nameEnd = body.search(/\s/);
        const name = local(nameEnd < 0 ? body : body.slice(0, nameEnd));
        const node: XmlNode = {
          name,
          attrs: nameEnd < 0 ? {} : attributes(body.slice(nameEnd)),
          children: [],
          text: "",
        };
        top.children.push(node);
        if (!selfClosing) {
          if (stack.length >= MAX_DEPTH) throw new Error("the XML is nested too deeply");
          stack.push(node);
        }
      }
    }
  }
  if (stack.length !== 1) throw new Error("the XML is damaged");
  const first = root.children[0];
  if (!first) throw new Error("the XML has no element");
  return first;
}

/** The child elements with this name. */
export function elements(node: XmlNode, name: string): XmlNode[] {
  return node.children.filter((child) => child.name === name);
}

/** The first element on the way down the names, such as `language-data`, `title`. */
export function descend(node: XmlNode, ...names: string[]): XmlNode | undefined {
  let current: XmlNode | undefined = node;
  for (const name of names) current = current?.children.find((child) => child.name === name);
  return current;
}
