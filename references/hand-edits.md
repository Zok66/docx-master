# 手改保护：已交付文档（live document）的增量编辑

一旦 .docx 交到用户手里，它就**不再是构建产物**：用户在 Word / WPS 里会改字、加批注、调格式。
从那一刻起——**磁盘上的当前文件才是唯一事实来源（the file on disk is the source of truth）**；
JSON 配置、旧 source、模板都只是构建期的输入。

本页定义整套保护机制：如何检测手改、写文件时如何不覆盖、手改之后怎么继续改。

## 1. 核心规则

| 规则 | 含义 |
|---|---|
| **改动前先验手改** | 任何要碰"已交付 / 用户可能动过"的文档之前，先跑 `check_updates.js`。有手改（或没有基线无法判定）时，**读当前 docx**，在它基础上增量修改 |
| **默认不覆盖** | `apply` 的 `output` 已存在时：**保留原文件不动**，在旁边写下一个空闲版本 `name.v2.docx`；并在报告里打印原文件与新手改差异。要替换原文件只能 `--overwrite`（或配置 `overwrite: true`），且会先自动备份 |
| **只有用户明确要求才重新生成** | 「重新生成 / 从头重做 / 覆盖掉」是用户的显式指令，才可传 `--overwrite`。否则一律按"基于最新版本改动"处理 |
| **手改不能无声丢失** | `apply` 在覆盖或新版本写出前，都会把当前文件与上次基线做段落级 diff 并打进终端：改了几段、改了哪段、旧文本→新文本 |

## 2. 检测手改：`check_updates.js`

```bash
node scripts/check_updates.js <file.docx> [--vs <other.docx>] [--json] [--quiet]
node scripts/check_updates.js <file.docx> --accept-baseline
```

**基线从哪来**：每次 `apply` 成功写出一个 docx，都会把该文件的 `{sha256, savedAt, 段落文本快照}` 记到
`~/.docx-master/baselines/<sha1(绝对路径)>.json`（可用环境变量 `DOCX_MASTER_STATE_DIR` 改状态目录）。

**判定的三种结果**（退出码见下）：

| 状态 | 判定 | 退出码 |
|---|---|---|
| `UNCHANGED` | sha256 与基线一致 | 0 |
| `RE-SAVED` | 字节变了但段落文本完全一致（Word/WPS 重存或纯格式改动，没有文字手改） | 0 |
| `MODIFIED` | 段落文本与基线不同：逐段列出 `~ #旧→#新 "旧文本" → "新文本"`、`+ #N`、`- #N` | 1 |
| `NO BASELINE` | 没有该文件的写入记录，无法判定是否手改（保守按"已手改"对待） | 3 |
| 出错 | 参数错、文件不可读 | 2 |

输出同时给出 **Word/WPS 占用状态**（同目录 `~$…` 锁文件，或 Windows 共享冲突 `EBUSY`）：`lock: LOCKED — …`。
写文件前先关掉打开该文档的 Word/WPS。

段落快照覆盖**全部正文段落**（含数据表格单元格、sdt 里的段落），按文档顺序 1-based 编号。
表格之后的编号会比 `overview` 的顶层 `#NNN` 大（因为单元格段落也计入），按文本匹配即可。

- `--vs <other.docx>`：不依赖基线，直接把当前文件与另一份 docx 做段落 diff（退出码 0/1）。
- `--accept-baseline`：把当前文件此刻的状态登记为新基线 —— 在确认 / 合并完手改之后用。
- `--json`：机器可读输出（状态、计数、逐段 items）。

## 3. `apply` 的覆盖守卫

`output` 已存在且**未传 `--overwrite`**（配置 `overwrite` 非 `true`）时：

```
[overwrite-guard] Output already exists — keeping it untouched; writing a new version instead: …\name.v2.docx
[overwrite-guard] Existing file was edited outside docx-master (1 modified, 0 added, 0 removed paragraphs):
  ~ #186 → #186: "…" → "…"
[overwrite-guard] Those edits are NOT included in the new version. Build on them by pointing `source` at the existing file …
```

- 报错报告里的 `Output:` 与实际写出路径一致（`name.v2.docx`）；跑完后还会打印 `Kept existing file untouched:` 与 `New version written:` 两行。
- 原文件**字节不动**；基线只跟新文件走。
- 没有基线（老文件 / 别处拷来的文件）同样按"可能被手改"处理并提示。
- 若原文件只是被重存（文本一致），提示 `only re-saved`，不再列出 diff。

**`--overwrite`（等价 `overwrite: true`）—— 仅在用户明确要求重新生成时使用**：

1. 先检测占用；被 Word/WPS 打开则报错退出，不写。
2. 自动备份为 `name.bak-YYYYMMDD-HHmmss.docx` 并打印备份路径。
3. 若检测到相对基线的文字手改，打印手改摘要（5 条以内），再覆盖。

`--dry-run` 永远不写文件；若 `output` 已存在会提示真实运行会写到哪个 vN 文件。

## 4. 手改之后怎么继续改（推荐流程）

检测到 `MODIFIED` 后，**不要让旧配置重生成**，二选一：

**A. 在当前 docx 上做增量编辑（首选）**

```json
{
  "source": "<当前已手改的.docx>",
  "output": "<新路径.docx>",
  "edits": [
    { "op": "replace", "at": { "type": "paragraph", "index": 186 }, "with": [ … ] }
  ]
}
```

- 先用 `overview` / `find_text` 在当前 docx 上定位要改的段落（手改后段落号可能移位，不要照抄旧配置里的 `#NNNN`）。
- 只写要改的那几段：手改过的其余内容原样保留，因为它们是 `source` 的一部分。
- 输出写新路径（`name.v3.docx` 之类）；若仍写到原路径，守卫会自动版本化。
- 少量字面替换可用 `replace_text.js <当前.docx> --pattern … --replacement … --out <新路径>`。

**B. 把用户手改合并回配置，再重建（仅当手改本来就该进模板/配置）**

1. `check_updates --json` 拿到逐段 items（或人工对照 overview）。
2. 把改动落回 JSON 配置 / 源文档（例如把用户改的用词修进生成配置）。
3. 写到一个**新路径**生成，再用 `verify.js <new.docx> --diff <旧.docx>` 核对差异只有预期项。
4. 只有用户说"直接覆盖 / 重新生成"时才 `--overwrite`。

## 5. 其他写工具

- `replace_text.js` / `set_script.js` / `merge_runs.js` 默认输出 `<name>_replaced.docx` 等新文件，**不覆盖输入**；给 `--out` 时仍请指向新路径，不要指回已在用户手里的文件。
- 其他工具写入的文件不会更新基线；之后 `check_updates` 会把它们对基线报 `MODIFIED` —— 这是预期信号：以当前文件为准。
- `pipeline`：apply 步骤同样受守卫约束。该步的 `output` 已存在时默认写 `name.v2.docx` 而 `step.out` 仍指旧文件；**重建**要在该步配置里写 `"overwrite": true`，或改输出新路径。

## 6. 一句话速记

> **先 `check_updates`，有手改就读当前 docx 增量改，输出写新路径；默认永不覆盖，`--overwrite` 仅在用户明确要求重新生成时用，且先备份。**
