#!/usr/bin/env node
import { packageTarget } from "./package-runtime.mjs";

await packageTarget("linux-x64");
