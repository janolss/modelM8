import { config as loadDotenv } from "dotenv";

export type EnvironmentLoadResult =
  | { mode: "development"; error?: NodeJS.ErrnoException }
  // Production skips .env loading entirely.
  | { mode: "production" };

export function loadRuntimeEnvironment(): EnvironmentLoadResult {
  const mode = process.env.MODELM8_ENV?.trim().toLowerCase() || "development";
  if (mode === "production") {
    return { mode };
  }
  if (mode !== "development") {
    throw new Error("Invalid MODELM8_ENV; expected development or production");
  }

  const result = loadDotenv({ quiet: true, debug: false });
  return {
    mode,
    error: result.error as NodeJS.ErrnoException | undefined,
  };
}
