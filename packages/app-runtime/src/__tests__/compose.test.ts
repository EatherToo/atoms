import { describe, expect, it } from "vitest";
import { parse } from "parse5";
import {
  AtomsHtmlError,
  composeExportHtml,
  composePreviewHtml,
  composePublishHtml,
  injectIntoHead,
} from "../compose.js";
import {
  CSP_EXPORT,
  CSP_PREVIEW,
  CSP_PUBLISH,
} from "../protocol.js";
import {
  LOCAL_SHIM_SOURCE,
  PREVIEW_BRIDGE_SOURCE,
  REMOTE_SHIM_SOURCE,
} from "../shim-text.generated.js";

const APP = [
  "<!doctype html>",
  '<html lang="zh">',
  "<head>",
  '<meta charset="utf-8">',
  "<title>测试应用</title>",
  "<style>.a{color:red}</style>",
  "</head>",
  "<body><h1>Hello</h1></body>",
  "</html>",
  "",
].join("\n");

function headElements(html: string): any[] {
  const document = parse(html) as any;
  const htmlNode = (document.childNodes as any[]).find((node: any) => node.tagName === "html");
  const head = (htmlNode?.childNodes as any[])?.find((node: any) => node.tagName === "head");
  return ((head?.childNodes ?? []) as any[]).filter((node: any) => node.tagName);
}

function attrs(node: any): Record<string, string> {
  return Object.fromEntries((node.attrs ?? []).map((item: any) => [item.name, item.value]));
}

function textOf(node: any): string {
  return ((node.childNodes ?? []) as any[])
    .map((child: any) => (child.nodeName === "#text" ? child.value : ""))
    .join("");
}

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

describe("injectIntoHead", () => {
  it("injects immediately after the start tag and before the end tag, preserving all bytes", () => {
    const html = '<!doctype html><html><head data-a="1"><title>x</title></head><body>y</body></html>';
    const out = injectIntoHead(html, { prepend: "PRE", append: "APP" });
    expect(out).toBe(
      '<!doctype html><html><head data-a="1">PRE<title>x</title>APP</head><body>y</body></html>',
    );
    expect(injectIntoHead(html)).toBe(html);
  });

  it("handles uppercase head tags and head-like text inside scripts", () => {
    const html =
      '<!DOCTYPE html><HTML><HEAD><TITLE>x</TITLE><SCRIPT>var s="<head>";</SCRIPT></HEAD><BODY>x</BODY></HTML>';
    const out = injectIntoHead(html, { prepend: "A", append: "B" });
    expect(out).toContain("<HEAD>A<TITLE>x</TITLE><SCRIPT>");
    expect(out.endsWith("</SCRIPT>B</HEAD><BODY>x</BODY></HTML>")).toBe(true);
    expect(out.match(/<HEAD>/g)).toHaveLength(1);
  });

  it("throws a coded error when there is no real head", () => {
    for (const html of [
      "<html><body>x</body></html>",
      "<div>x</div>",
      "",
      "<html><body><head>x</head></body></html>",
    ]) {
      expect(errorCode(() => injectIntoHead(html, { prepend: "x" }))).toBe("INVALID_HTML");
    }
    try {
      injectIntoHead("<div>x</div>");
      throw new Error("expected throw");
    } catch (error) {
      expect(error).toBeInstanceOf(AtomsHtmlError);
      expect((error as AtomsHtmlError).code).toBe("INVALID_HTML");
    }
  });
});

describe("composePreviewHtml", () => {
  it("puts the CSP meta first and the bridge script last in head", () => {
    const out = composePreviewHtml(APP);
    const elements = headElements(out);
    expect(elements[0].tagName).toBe("meta");
    expect(attrs(elements[0])).toEqual({
      "http-equiv": "Content-Security-Policy",
      content: CSP_PREVIEW,
    });
    expect(elements[1].tagName).toBe("meta");
    expect(attrs(elements[1])).toEqual({ charset: "utf-8" });
    const last = elements[elements.length - 1];
    expect(last.tagName).toBe("script");
    expect(attrs(last)).toEqual({ id: "atoms-bridge" });
    expect(textOf(last)).toBe(PREVIEW_BRIDGE_SOURCE);
    expect(out).toBe(
      APP.replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="${CSP_PREVIEW}">`).replace(
        "</head>",
        `<script id="atoms-bridge">${PREVIEW_BRIDGE_SOURCE}</script></head>`,
      ),
    );
    expect(out.slice(out.indexOf("<body>"))).toBe(APP.slice(APP.indexOf("<body>")));
  });

  it("keeps the bridge within its 6KB budget", () => {
    expect(new TextEncoder().encode(PREVIEW_BRIDGE_SOURCE).length).toBeLessThanOrEqual(6144);
  });

  it("throws INVALID_HTML for missing head", () => {
    expect(errorCode(() => composePreviewHtml("<html><body>x</body></html>"))).toBe("INVALID_HTML");
  });
});

describe("composePublishHtml", () => {
  it("inserts the self-connect CSP, slug meta and remote shim", () => {
    const out = composePublishHtml(APP, "my-app");
    const elements = headElements(out);
    expect(attrs(elements[0])).toEqual({
      "http-equiv": "Content-Security-Policy",
      content: CSP_PUBLISH,
    });
    const slugMeta = elements.find((node: any) => node.tagName === "meta" && attrs(node).name === "atoms-slug");
    expect(slugMeta).toBeTruthy();
    expect(attrs(slugMeta).content).toBe("my-app");
    const last = elements[elements.length - 1];
    expect(last.tagName).toBe("script");
    expect(attrs(last)).toEqual({ id: "atoms-runtime" });
    expect(textOf(last)).toBe(REMOTE_SHIM_SOURCE);
    expect(out).not.toContain("atoms-bridge");
  });

  it("escapes slug attributes", () => {
    const out = composePublishHtml(APP, 'a"b<c>&d');
    const slugMeta = headElements(out).find(
      (node: any) => node.tagName === "meta" && attrs(node).name === "atoms-slug",
    );
    expect(attrs(slugMeta).content).toBe('a"b<c>&d');
    expect(out).toContain('content="a&quot;b&lt;c&gt;&amp;d"');
  });

  it("keeps the remote shim within its 4KB budget", () => {
    expect(new TextEncoder().encode(REMOTE_SHIM_SOURCE).length).toBeLessThanOrEqual(4096);
  });

  it("rejects output over 64KB with HTML_TOO_LARGE", () => {
    const huge = `<html><head><title>x</title></head><body>${"x".repeat(66000)}</body></html>`;
    expect(errorCode(() => composePublishHtml(huge, "demo"))).toBe("HTML_TOO_LARGE");
    try {
      composePublishHtml(huge, "demo");
    } catch (error) {
      expect(error).toBeInstanceOf(AtomsHtmlError);
      expect((error as AtomsHtmlError).code).toBe("HTML_TOO_LARGE");
    }
    expect(composePublishHtml("<html><head></head><body>x</body></html>", "demo").length).toBeGreaterThan(0);
  });

  it("throws INVALID_HTML for missing head", () => {
    expect(errorCode(() => composePublishHtml("<p>x</p>", "demo"))).toBe("INVALID_HTML");
  });
});

describe("composeExportHtml", () => {
  it("inserts the export CSP and the local shim with the namespace baked in", () => {
    const out = composeExportHtml(APP, "p-abc123");
    const elements = headElements(out);
    expect(attrs(elements[0])).toEqual({
      "http-equiv": "Content-Security-Policy",
      content: CSP_EXPORT,
    });
    expect(
      elements.some((node: any) => node.tagName === "meta" && attrs(node).name === "atoms-slug"),
    ).toBe(false);
    const last = elements[elements.length - 1];
    expect(last.tagName).toBe("script");
    expect(attrs(last)).toEqual({ id: "atoms-runtime" });
    const script = textOf(last);
    expect(script).not.toContain("__ATOMS_NAMESPACE__");
    expect(script).toContain("p-abc123");
    expect(script.length).toBeGreaterThan(1000);
    expect(out).not.toContain("atoms-bridge");
  });

  it("escapes a hostile namespace in the script literal", () => {
    const namespace = 'x"</script><script>alert(1)</script>';
    const out = composeExportHtml(APP, namespace);
    const last = headElements(out)[headElements(out).length - 1];
    const script = textOf(last);
    expect(script).toContain("x\\\"\\u003c/script>\\u003cscript>alert(1)\\u003c/script>");
    expect(script).not.toContain("__ATOMS_NAMESPACE__");
    expect(out.match(/<\/script>/g)?.length).toBe(1);
  });

  it("throws INVALID_HTML for missing head", () => {
    expect(errorCode(() => composeExportHtml("<html><body>x</body></html>", "ns"))).toBe("INVALID_HTML");
  });

  it("uses the same engine source as LOCAL_SHIM_SOURCE", () => {
    expect(LOCAL_SHIM_SOURCE.length).toBeGreaterThan(1000);
    expect(LOCAL_SHIM_SOURCE).toContain("__ATOMS_NAMESPACE__");
  });
});
