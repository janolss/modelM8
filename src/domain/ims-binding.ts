import { symbols } from "../api/resources.js";
import { lightNormType } from "../util/model-type-sets.js";

// Publication only. Never infer type from a title or a missing symbol.
export async function verifyImsBinding(
  client: Parameters<typeof symbols.get>[0],
  repositoryId: string,
  symbolId: string,
  objectType: string,
) {
  if (repositoryId.toLowerCase() === "draft") throw new Error("Concrete repository required");
  const symbol = await symbols.get(client, repositoryId, symbolId, "SIMPLE");
  // 2c8 writes BUSINESS_OBJECT where a proposal writes businessObject.
  if (
    symbol.uuid?.toLowerCase() !== symbolId.toLowerCase() ||
    lightNormType(symbol.objectType) !== lightNormType(objectType)
  )
    throw new Error("Symbol identity or object type mismatch");
  return { repositoryId, symbolId, objectType };
}
