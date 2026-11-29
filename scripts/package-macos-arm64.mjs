#!/usr/bin/env node
import { packageTarget } from "./package-runtime.mjs";

await packageTarget("macos-arm64");
