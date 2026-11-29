#!/usr/bin/env node
import process from "node:process";
import { createProgram } from "./index.js";

await createProgram().parseAsync(process.argv);
