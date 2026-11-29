import type { Diagnostic, KanonConfig } from "@kanon/core";

export interface ScanSummary {
  root: string;
  primitivesCount: number;
  tokensCount: number;
  diagnostics: Diagnostic[];
}

export function createEmptyScanSummary(config: KanonConfig): ScanSummary {
  return {
    root: config.root,
    primitivesCount: 0,
    tokensCount: 0,
    diagnostics: [],
  };
}
