import { describe, expect, it } from "vitest";
import { readPublishKeyFromUrl, stripPublishKeyFromUrl } from "./publish-key-link";

describe("readPublishKeyFromUrl", () => {
  it("reads publishKey from the query string", () => {
    expect(readPublishKeyFromUrl("https://studio.example/?publishKey=secret-key")).toBe("secret-key");
    expect(readPublishKeyFromUrl("https://studio.example/?publish_key=secret-key&from=share")).toBe("secret-key");
  });

  it("reads publishKey from the URL fragment", () => {
    expect(readPublishKeyFromUrl("https://studio.example/#publishKey=secret-key")).toBe("secret-key");
  });

  it("returns undefined for missing or empty keys", () => {
    expect(readPublishKeyFromUrl("https://studio.example/")).toBeUndefined();
    expect(readPublishKeyFromUrl("https://studio.example/?publishKey=")).toBeUndefined();
    expect(readPublishKeyFromUrl("not a url")).toBeUndefined();
  });
});

describe("stripPublishKeyFromUrl", () => {
  it("removes the key but keeps other params and the fragment", () => {
    expect(stripPublishKeyFromUrl("https://studio.example/?publishKey=secret&modal=publish#section")).toBe(
      "https://studio.example/?modal=publish#section",
    );
    expect(stripPublishKeyFromUrl("https://studio.example/#publishKey=secret")).toBe(
      "https://studio.example/",
    );
  });
});
