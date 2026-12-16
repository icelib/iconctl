---
"@iconctl/core": major
"iconctl": major
---

Figma 来源使用 regions 替换 colorRegions。每个区域可独立配置配色、命名、过滤与尺寸校验，并与合并产物一同生成独立 Iconify JSON。请将 monochrome 和 original 分别迁移为 color: "currentColor" 和 color: false，为每区指定 output.dir 和 output.prefix，并将映射字段 colorMode 改为 regionId。
