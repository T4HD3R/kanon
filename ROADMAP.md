# Kanon Roadmap

> Deterministic Design Compiler, Surface Physics Engine, Anti-Slop AST Gate, and Zero-Friction Agent Harness.

**Kanon** is distributed as the standalone **`kanon-ui`** MIT CLI & `stdio` MCP package (exposing both `kanon` and `kanon-ui` binaries) backed by modular **`@kanon-ui/*`** workspace packages:

- **`@kanon-ui/core`**: Zod v4 contracts & JSON Schema Draft 2020-12 generators for `.kanon/config.json`, `.kanon/canon.json`, `.kanon/lock.json`, `CheckReport`, and `AutopsyReport`.
- **`@kanon-ui/compiler`**: Perceptual OKLCH color-curve compiler + 18-step WCAG 2.x luminance contrast solver, 4 MIT Flagship Canons (`linear-precision`, `macos-vibrancy`, `ios-tactile`, `swiss-editorial`), zero-dependency RSC-safe TSX Surface AppShells + formatting-invariant `oxc-parser` AST structural lock hash, `<350-token` `blueprint.md` generator, and offline local Canon manifest resolver.
- **`@kanon-ui/scanner`**: 22 deterministic rules (11 engineering integrity rules + 11 Surface Topology & Anti-Slop aesthetic physics rules), `<80ms` file-hash incremental AST cache, and zero-config `kanon autopsy` 0–100 Design Fidelity scorecard (`--json`, `--markdown`, XSS-safe `--svg`).
- **`@kanon-ui/mcp`**: Zero-SDK newline-delimited JSON-RPC 2.0 `stdio` MCP Server (`kanon_architect`, `kanon_inspect`, `kanon_check`, `kanon_autopsy`, `kanon_verify`).
- **`@kanon-ui/verifier`**: Optional headless Chromium (`playwright-core` + `sharp`) runtime verifier running 5 zero-baseline DOM geometry, hit-target, occlusion, WCAG contrast, and workspace density oracles + labeled WebP Contact Sheets.

## Milestones

### M1 — `@kanon-ui/core` v2 Contracts & Backward Compatibility (Completed)

- Modular Zod v4 schemas for multi-surface `SurfaceArchetype` (`desktop-app`, `dense-workspace`, `mobile-app`, `editorial-web`) and reserved `TargetRuntime` IR (`dom-tailwind-v4` | `rn-nativewind`).
- Full backward compatibility with v0.1 `.kanon/config.json`, `.kanon/baseline.json`, `CheckReport` (`schemaVersion: 1`), and SARIF 2.1.0.

### M2 — `@kanon-ui/compiler` Perceptual OKLCH Math, Flagship Canons & Locked AppShells (Completed)

- Exact Oklab/OKLCH <-> Linear sRGB conversion, 14-step gamut chroma clamp, and 16-step binary-search WCAG contrast solver across arbitrary brand hues.
- Four built-in MIT Flagship Canons (`linear-precision`, `macos-vibrancy`, `ios-tactile`, `swiss-editorial`) + Brownfield design-system preservation guard (`isBrownfieldDesignSystem`).
- Zero-runtime-dependency TSX Surface AppShell emission (`DesktopWindowShell`, `DenseWorkspaceShell`, `MobileTabSheetShell`, `SwissEditorialShell`) protected by `.kanon/lock.json` AST structural hash + `kanon unlock` escape hatch.
- Offline `.kanon/canon.json` lock and local JSON manifest resolution inside workspace boundaries.

### M3 — `@kanon-ui/scanner` v2 Anti-Slop AST Rules, `<80ms` Incremental Cache & `kanon autopsy` (Completed)

- 11 new Surface Topology & Anti-Slop rules: `kanon/shell-tamper`, `kanon/surface-topology-mismatch`, `kanon/primitive-api-mismatch`, `kanon/nested-card-entropy`, `kanon/slop-cliche`, `kanon/typographic-entropy`, `kanon/missing-tabular-nums`, `kanon/optical-radius-mismatch`, `kanon/dark-mode-asymmetry`, `kanon/dark-shadow-elevation`, and `kanon/facade-control`.
- Hardened `kanon/shadow-ui` v2 (dead shadow CSS class detection, raw fixed modal overlay detection, Radix `asChild` & Base UI `render={<.../>}` exemptions).
- `<80ms` `(mtimeMs, size, sha256)` delta file-scan cache (`scanRepositoryIncremental`) and zero-config 5-pillar exponential `kanon autopsy` scorecard + SVG generator.

### M4 — Zero-Dependency `stdio` MCP Server & 1-Command `kanon equip` Harness (Completed)

- Zero-SDK `node:readline` JSON-RPC 2.0 `stdio` MCP Server bundled into `kanon-ui` with zero new runtime dependencies.
- `kanon equip` / `kanon unequip`, `kanon architect`, `kanon canon`, `kanon unlock`, `kanon autopsy`, `kanon hook` (0-byte silent pass, `<250-token` `stderr` fix block + exit `2` on regression), `kanon mcp`, and `kanon verify`.

### M5 — `@kanon-ui/verifier` Live DOM Geometry Oracles & WebP Contact Sheets (Completed)

- Multi-theme (`light`, `dark`) × multi-viewport (`1440×900`, `1024×720`, `390×844`, `360×800`) DOM geometry, hit-target, z-index occlusion, alpha-composited WCAG contrast, and `<18%` empty-Hero workspace density verification + `sharp` WebP Contact Sheet compositing.

### Next Horizon (`v2.1+`) — React Native / NativeWind Emitter, `kanon extract` & Registry Cloud

- **`rn-nativewind` Emitter**: Compile `CanonManifest` & `MobileTabSheetShell` to Expo / React Native + NativeWind v4 primitives.
- **`kanon extract <url>`**: Reverse-compile live production interfaces into signed `.kanon/canon.json` manifests.
- **Extended Canon Packs**: Additional community and vertical-domain Canons once core zero-FP benchmarks and real-world Agent before/after proofs are established.
