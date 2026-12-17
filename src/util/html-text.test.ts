import { describe, expect, it } from "vitest";
import { htmlText } from "./html-text.js";

describe("htmlText", () => {
  it("drops script, style, head and comments together with their content", () => {
    expect(
      htmlText(
        "<head><title>x</title></head><header><p>Top</p></header><style>.a{}</style><p>One</p>" +
          "<!-- hidden --><script type='text/javascript'>run()</script ><p>Two</p>",
      ),
    ).toBe("Top\nOne\nTwo");
  });

  it("drops an unclosed comment or script to the end", () => {
    expect(htmlText("<p>Kept</p><!-- open")).toBe("Kept");
    expect(htmlText("<p>Kept</p><script>never closed")).toBe("Kept");
  });
});
