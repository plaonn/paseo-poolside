// Minimal DOM that runs the frame script and takes the panel's postMessage.
import { runInNewContext } from "node:vm";
import { dashboard } from "../client/dashboard";

export type Node = {
  tag: string;
  className: string;
  textContent: string;
  style: Record<string, string>;
  attrs: Record<string, string>;
  children: Node[];
  append: (...nodes: Node[]) => void;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | undefined;
  replaceChildren: () => void;
  classList: { add: (...c: string[]) => void };
  dataset: Record<string, string>;
  childElementCount: number;
};
function make(tag: string): Node {
  const node: Node = {
    tag,
    className: "",
    textContent: "",
    style: {},
    attrs: {},
    children: [],
    dataset: {},
    get childElementCount() {
      return this.children.length;
    },
    append(...nodes) {
      this.children.push(...nodes);
    },
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
    getAttribute(k) {
      return this.attrs[k];
    },
    replaceChildren() {
      this.children = [];
    },
    classList: {
      add(...cs) {
        node.className = [node.className, ...cs].filter(Boolean).join(" ");
      },
    },
  };
  return node;
}
const all = (root: Node): Node[] => [
  root,
  ...root.children.flatMap((c) => all(c)),
];
export const byClass = (root: Node, cls: string) =>
  all(root).filter((n) => n.className.split(/\s+/).includes(cls));

export function runScript(lang: string, fixedNow: number) {
  const script = dashboard.split("<script>")[1].split("</script>")[0];
  const meta = make("div");
  const app = make("div");
  const actions = make("div");
  let onMessage!: (ev: { data: unknown }) => void;
  class FixedDate extends Date {
    static now() {
      return fixedNow;
    }
  }
  const context = {
    navigator: { language: lang },
    document: {
      documentElement: { lang: "", style: { setProperty() {} } },
      title: "",
      body: {},
      createElement: make,
      createElementNS: (_ns: string, tag: string) => make(tag),
      getElementById: (id: string) => (id === "meta" ? meta : app),
      querySelector: (sel: string) => (sel === ".actions" ? actions : null),
      querySelectorAll: () => [],
      addEventListener() {},
    },
    window: {
      addEventListener(ev: string, fn: typeof onMessage) {
        if (ev === "message") onMessage = fn;
      },
      parent: { postMessage() {} },
    },
    Date: FixedDate,
    Math,
    Number,
    String,
    Array,
    Set,
    Map,
    Object,
    parseFloat,
    encodeURIComponent,
    getComputedStyle: () => ({ color: "#eceef2" }),
  };
  runInNewContext(script, context);
  return {
    app,
    send: (data: unknown) => onMessage({ data }),
  };
}
