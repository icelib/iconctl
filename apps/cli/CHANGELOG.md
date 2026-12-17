# iconctl

## 1.1.1

### Patch Changes

- Updated dependencies:
  - @iconctl/core@1.2.0

## 1.1.0

### Minor Changes

- Figma 同步直接返回分区集合、命名策略和有效映射，新增历史快照归属核对与可选的过期映射清理。CLI JSON 提供分区摘要和实际删除的映射文件。

### Patch Changes

- Updated dependencies:
  - @iconctl/core@1.1.0

## 1.0.0

### Major Changes

- Figma 来源使用 regions 替换 colorRegions。每个区域可独立配置配色、命名、过滤与尺寸校验，并与合并产物一同生成独立 Iconify JSON。请将 monochrome 和 original 分别迁移为 color: "currentColor" 和 color: false，为每区指定 output.dir 和 output.prefix，并将映射字段 colorMode 改为 regionId。

### Patch Changes

- Updated dependencies:
  - @iconctl/core@1.0.0

## 0.5.0

### Minor Changes

- 支持在同一 Figma 来源中按分区选择跟随 currentColor 或保留原色，预检会显示配色归属并报告遗漏和冲突。

### Patch Changes

- Updated dependencies:
  - @iconctl/core@0.5.0

## 0.4.3

### Patch Changes

- 更新文件监听、图标处理和命令行依赖，保留现有配置、类型导出及 CommonJS 和 ESM 调用方式。

- Updated dependencies:
  - @iconctl/core@0.4.3

## 0.4.2

### Patch Changes

- Updated dependencies:
  - @iconctl/core@0.4.2

## 0.4.1

### Patch Changes

- Fix conditional declaration exports so CommonJS consumers resolve .d.cts files and ESM consumers resolve .d.mts files, including nightly package validation.

- Updated dependencies:
  - @iconctl/core@0.4.1

## 0.4.0

### Minor Changes

- 增加服务端同步进度、结构化安全错误、只读凭据诊断与请求超时取消配置，补充仅依赖 core 的部署指南与打包回归。

- 增加 Figma 重复名称策略与持久名称映射、轻量命名入口及命名预检，保留严格默认行为并提供分组诊断。

### Patch Changes

- Updated dependencies:
  - @iconctl/core@0.4.0

## 0.3.0

### Minor Changes

- Add standalone local Iconify JSON to SVG sprite rendering and transactional output APIs, with the sprite CLI command.

- Generate standalone icon name types from local Iconify collections through the types CLI and public rendering and transactional writer APIs.

- Add local SVG watch with serial sync, recoverable configuration reload, path isolation and structured CLI events.

- Add read-only remote Iconify cache diagnostics with exact URL lookup, strict missing/corrupt checks and shared sync validation.

- Import local Iconify JSON collections with alias transforms, name selection and prefixes; watch JSON source files with output isolation.

- Add offline Iconify JSON comparison and safe standalone HTML reports

- Add standalone Iconify JSON checks with aggregated diagnostics, rendered alias geometry, original SVG names, and stable stateful regex validation.

- Add configuration-free local Iconify JSON previews with protected transactional HTML output.

- Add safe scriptable initialization with explicit source options, zero-write dry runs, atomic no-overwrite config creation, and cancellation exit status 130.

- Add deterministic SVG sprite output with isolated local references and transactional watch support; include resolvable aliases in generated icon name types, and preserve custom JSON package metadata with clean:false.

### Patch Changes

- Support HTTPS Iconify JSON sources with strict validation, conditional caching, and clear watch behavior.

- Validate output collisions, target types and symlink destinations during dry-run output checks.

- Fix native workspace CLI imports and report the package version from CLI metadata.

- Include ordered alias paths in local Iconify diagnostics.

- Support offline syncs from validated remote Iconify caches.

- Add deterministic Markdown output to the offline `iconctl diff` report for code review and terminal workflows.

- Reject ambiguous same-source Figma icon names and revalidate completion caches after validation rules change.

- Preserve the winning icon source and Figma node coordinates in processing and validation diagnostics, including renamed and replaced icons.

  Revalidate linked inputs after replacement watchers become ready, and retain rejected links and their path aliases so removal or repair resumes syncing safely.

  Coalesce repeated link-removal notifications across path aliases without losing separate source edits or link recreation.

- Ignore replayed watch notifications without a new input version while preserving configuration saves, atomic replacements, and symbolic-link recovery.

- Report malformed icons consistently across local, MasterGo and iconfont sources; refresh failed Figma imports after a file revision changes; and preserve sync integrity and cancellation while cleaning managed SVGs and reporting output recovery failures.

- Bound remote Iconify collections and caches, preserve cancellation during body reads, and diagnose oversized or changing cache entries.

- Validate all managed output artifacts before reusing completed remote syncs, and preserve manually edited or unowned retired SVG files.

- Keep watch responsive when a directory becomes a file during startup, ship the fixed traversal stack, and make CommonJS consumers share the ESM implementation.

- Allow init to create remote Iconify sources and reject ambiguous input flags.

- Reject malformed UTF-8 in local Iconify JSON inputs instead of silently replacing bytes.

- Reconcile missed local watch notifications, revalidate raced source graphs, and preserve configuration edits made during loading.

- Emit structured JSON fatal diagnostics once while preserving successful CLI reports and original rejected errors.

- Reload each watch configuration in an isolated worker so JavaScript and JSON helper modules refresh without changing native ESM semantics; preserve cancellation drain and structured error reporting.

- Updated dependencies:
  - @iconctl/core@0.3.0

## 0.2.0

### Minor Changes

- Protect sync outputs from incomplete Figma imports, report partial results explicitly, and support AbortSignal cancellation with staged output commits.

### Patch Changes

- Updated dependencies:
  - @iconctl/core@0.2.0

## 0.1.0

### Minor Changes

- Add Figma OAuth login and automatic token renewal for local CLI and GitHub Actions

### Patch Changes

- Updated dependencies:
  - @iconctl/core@0.1.0

## 0.0.1

### Patch Changes

- Reject Figma Community URLs with a duplicate-to-design-file hint, and create parent directories when writing Iconify JSON.

- Name local SVG files with the same kebab-case and draft-skip rules as Figma, and throw IconctlError when the directory is missing.

- Write a dated CHANGELOG.md from the icon diff when output.changelog is set.

- Allow jsonPackage to set package name and skip wiping sibling files.

- Updated dependencies:
  - @iconctl/core@0.0.1
