import { describe, expect, it } from "vitest";
import { isUiMatrixXml, matrixUuidOf, toUiMatrixXml } from "./matrix-storage.js";

// As POST …/matrices stored it on MT 2026.1-u4.
const API = `<?xml version='1.0'?><matrix><field-value name="uuid" value="m-1"/><field-value name="xList" value="x-1"/><field-value name="yList" value="y-1"/><field-value name="yQueryGrouping" value="NONE"/><field-value name="xQueryGrouping" value="MODEL"/><field-value name="hideEmpty" value="true"/><title value="Ansvar &amp; roller" language="sv"/><title value="Roles" language="en"/><xColors><color>#FABB00</color></xColors><relation type="RELATIONS" default-icon="false" edgeType="RACI_RESPONSIBLE" icon="U" icon-sv_SE="U" icon-en_GB="R"/><relation type="CUSTOM_RELATIONS" default-icon="true" relativeList="r-1" icon="" icon-sv_SE=""/></matrix>`;

describe("matrix storage", () => {
  it("rewrites the API's form in the form the UI writes", () => {
    expect(toUiMatrixXml(API)).toBe(
      '<?xml version="1.0" encoding="UTF-8"?><entity><annotated>' +
        '<field-value name="uuid" value="m-1"/><field-value name="xList" value="x-1"/><field-value name="yList" value="y-1"/>' +
        '<field-value name="yQueryGrouping"/><field-value name="xQueryGrouping" value="MODEL"/><field-value name="hideEmpty" value="true"/>' +
        '</annotated><custom><titles><title value="Ansvar &amp; roller" language="sv"/><title value="Roles" language="en"/></titles>' +
        '<relations><relation type="RELATIONS" default-icon="false" edgeType="RACI_RESPONSIBLE" icon="U" icon-sv_SE="U" icon-en_GB="R"/>' +
        '<relation type="CUSTOM_RELATIONS" default-icon="true" relativeList="r-1" icon="" icon-sv_SE=""/></relations>' +
        "<xColors><color>#FABB00</color></xColors><yColors/></custom></entity>",
    );
  });

  it("leaves the UI's form as it is and reads the UUID from both", () => {
    const ui = toUiMatrixXml(API);
    expect(isUiMatrixXml(API)).toBe(false);
    expect(isUiMatrixXml(ui)).toBe(true);
    expect(toUiMatrixXml(ui)).toBe(ui);
    expect(matrixUuidOf(API)).toBe("m-1");
    expect(matrixUuidOf(ui)).toBe("m-1");
  });

  it("refuses XML that is not a matrix", () => {
    expect(() => toUiMatrixXml("<query/>")).toThrow(/not matrix XML/);
  });
});
